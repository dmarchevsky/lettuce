/**
 * Image attachments for the composer.
 *
 * The app-server takes base64 image content parts inside an ordinary `input`
 * message — the same shape its own Telegram channel sends
 * (`letta-code/src/channels/xml.ts` `formatChannelNotification`) — and
 * normalizes every part before the model call
 * (`letta-code/src/utils/message-image-normalization.ts`): jpeg/png/gif/webp
 * only, downscaled to ≤2000×2000 and kept ≤5 MiB, HEIC converted. A part that
 * fails normalization throws and the whole turn fails.
 *
 * So we do the shrinking ourselves, before the frame is ever built. The hops
 * that would otherwise choke on a phone-camera original are the two WebSockets
 * (browser→BFF and BFF→app-server), each with Bun's 16 MiB default `maxPayloadLength`,
 * and the store, where the normalized base64 rides in every later
 * `conversation_messages_list` replay. The client-side caps here are the
 * mitigation for all three.
 */

/** Images per message. Enforced by the composer tray. */
export const MAX_IMAGES_PER_MESSAGE = 4;

/**
 * Files per message, and the two size bounds a file pick is measured against.
 *
 * `MAX_FILE_BYTES` is deliberately the same number as `MAX_UPLOAD_BYTES` in
 * `bff/src/files/upload.ts` — the route is the enforcement point of record and
 * the composer only refuses early, so that the limit a phone sees is the limit
 * that exists. A `run` step in the flow's verify block greps both files for the
 * literal, and the unit tests below pin the client's figure, so neither side
 * drifts alone.
 *
 * The per-message total is what keeps one message's own attachments inside what
 * a single worker launch can carry upstream (10 paths, 32 MiB total —
 * `letta-code/src/tools/impl/agent-files.ts`), so the user never learns the
 * limit from a worker's refusal.
 */
export const MAX_FILES_PER_MESSAGE = 4;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILE_BYTES_PER_MESSAGE = 25 * 1024 * 1024;

/** Raw file size accepted before decoding anything. */
const MAX_RAW_BYTES = 8 * 1024 * 1024;
/** Decoded pixel budget — a 6000×5000 phone panorama is ~30M px. */
const MAX_PIXELS = 25_000_000;
/** Longest output edge. Upstream caps at 2000; we leave room for model cost. */
const MAX_EDGE = 1600;
/** Smallest edge the size ladder may shrink to before giving up on the target. */
const MIN_EDGE = 640;
/**
 * Encode target, per image. Four images is the most a message takes, and this keeps the whole
 * message well inside the bound the BFF refuses past (`MAX_INLINE_PICTURE_BASE64` there): past it,
 * a conversation's history stops loading *forever*, so this is not a bandwidth preference — see
 * docs/upstream-notes.md#inline-picture-read-hang.
 */
const TARGET_BYTES = 350 * 1024;
/** Upstream's own per-part bound; anything past this never reaches the model. */
const HARD_MAX_BYTES = 5 * 1024 * 1024;
/** Quality ladder walked until the encode fits TARGET_BYTES. */
const QUALITY_STEPS = [0.82, 0.7, 0.55, 0.4];

/**
 * What a `File` may claim to be. HEIC/HEIF are accepted because iPhone cameras
 * produce them and Safari can decode them (we re-encode to jpeg; upstream
 * would convert them anyway, but only after the browser has resized them).
 * A browser that cannot decode a HEIC — most desktop Chrome — gets a clear
 * error, not a silent drop.
 */
const ACCEPTED_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/heic",
  "image/heif",
]);

/** One image, normalized and ready to ride in a message or preview in the DOM. */
export interface PreparedImage {
  name: string;
  /** Output media type, e.g. `image/jpeg`. */
  mediaType: string;
  base64: string;
  /** `data:` URL for `<img src>` — the same bytes, no object-URL lifecycle. */
  previewUrl: string;
}

/** An image the user offered but cannot be sent. Message is user-facing. */
export class AttachmentError extends Error {}

export function isAcceptedImageType(type: string): boolean {
  return ACCEPTED_TYPES.has(type.toLowerCase());
}

/**
 * Encode output type. webp keeps png/gif/webp alpha and compresses far better
 * than re-encoded png; jpeg for sources that never had alpha (and for HEIC,
 * which nothing here can encode natively).
 */
export function outputTypeFor(sourceType: string): string {
  const type = sourceType.toLowerCase();
  return type === "image/png" || type === "image/gif" || type === "image/webp"
    ? "image/webp"
    : "image/jpeg";
}

/** Downscale so the longest edge is ≤ MAX_EDGE; never enlarges. */
export function scaledSize(width: number, height: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= MAX_EDGE || longest <= 0) return { width, height };
  const scale = MAX_EDGE / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** The content part the protocol wants for one prepared image. */
export function imageContentPart(image: PreparedImage): {
  type: "image";
  source: { type: "base64"; media_type: string; data: string };
} {
  return {
    type: "image",
    source: { type: "base64", media_type: image.mediaType, data: image.base64 },
  };
}

/** The content part carrying the typed text. */
export function textContentPart(text: string): { type: "text"; text: string } {
  return { type: "text", text };
}

/**
 * The `messages[0].content` for a send: text part first (dropped when empty,
 * so an image-only message sends a bare image array), then one part per image.
 */
export function buildMessageContent(
  text: string,
  images: readonly PreparedImage[],
  files: readonly PreparedFile[] = [],
): unknown[] {
  const trimmed = text.trim();
  const block = files.length > 0 ? attachmentsBlock(files) : "";
  const body = trimmed ? trimmed + (block ? `\n\n${block}` : "") : block;
  return [...(body ? [textContentPart(body)] : []), ...images.map(imageContentPart)];
}

/**
 * The canvas seam. `decode` turns a File into a bitmap; `encode` rasterizes it
 * at the given size and quality. Injected so the rules in `prepareImage` are
 * unit-testable without a real canvas or a real image file.
 */
export interface ImageCodec {
  decode: (file: File) => Promise<ImageBitmap>;
  encode: (
    bitmap: ImageBitmap,
    width: number,
    height: number,
    mimeType: string,
    quality: number,
  ) => Promise<Blob>;
}

function bytesToBase64(bytes: Uint8Array): string {
  // Chunked so the argument spread cannot blow the call stack on a 5 MB image.
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

const browserCodec: ImageCodec = {
  decode: (file) => createImageBitmap(file),
  encode: async (bitmap, width, height, mimeType, quality) => {
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d canvas context");
      ctx.drawImage(bitmap, 0, 0, width, height);
      return canvas.convertToBlob({ type: mimeType, quality });
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d canvas context");
    ctx.drawImage(bitmap, 0, 0, width, height);
    return new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("canvas.toBlob failed"))),
        mimeType,
        quality,
      );
    });
  },
};

function prepared(name: string, mediaType: string, base64: string): PreparedImage {
  return { name, mediaType, base64, previewUrl: `data:${mediaType};base64,${base64}` };
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

/**
 * Decode, downscale and re-encode one file into a message-safe image.
 *
 * Pass-through rule (deliberate): a supported image already under TARGET_BYTES
 * and MAX_EDGE is sent byte-for-byte unchanged. That is what keeps an animated
 * GIF animated — anything re-encoded here flattens to its first frame, and a
 * small gif is already inside every budget, so we accept the still-frame
 * trade-off only when a re-encode was needed anyway.
 */
export async function prepareImage(
  file: File,
  codec: ImageCodec = browserCodec,
): Promise<PreparedImage> {
  const type = (file.type || "").toLowerCase();
  if (!isAcceptedImageType(type)) {
    throw new AttachmentError(
      `"${file.name}" is not an image — send JPEG, PNG, GIF, WebP or HEIC.`,
    );
  }
  if (file.size > MAX_RAW_BYTES) {
    throw new AttachmentError(
      `"${file.name}" is ${megabytes(file.size)} — the limit is ${megabytes(MAX_RAW_BYTES)}.`,
    );
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await codec.decode(file);
  } catch {
    if (type === "image/heic" || type === "image/heif") {
      throw new AttachmentError(
        `This browser cannot read "${file.name}" as HEIC — export it as JPEG first.`,
      );
    }
    throw new AttachmentError(`Could not read "${file.name}" as an image.`);
  }

  try {
    const sourcePixels = bitmap.width * bitmap.height;
    if (sourcePixels > MAX_PIXELS) {
      throw new AttachmentError(
        `"${file.name}" is ${bitmap.width}×${bitmap.height} pixels — too large to read.`,
      );
    }

    const alreadySupported =
      type === "image/jpeg" ||
      type === "image/png" ||
      type === "image/gif" ||
      type === "image/webp";
    if (
      alreadySupported &&
      file.size <= TARGET_BYTES &&
      Math.max(bitmap.width, bitmap.height) <= MAX_EDGE
    ) {
      return prepared(file.name, type, bytesToBase64(new Uint8Array(await file.arrayBuffer())));
    }

    const { width, height } = scaledSize(bitmap.width, bitmap.height);
    const outType = outputTypeFor(type);
    let blob: Blob | null = null;
    for (const quality of QUALITY_STEPS) {
      blob = await codec.encode(bitmap, width, height, outType, quality);
      if (blob.size <= TARGET_BYTES) break;
    }
    // Quality alone did not reach the target, so detail is what is costing it: keep shrinking the
    // whole image, proportionally, until it fits. Shrinking the long edge alone is the trap — for a
    // panorama it moves the short edge *out*, so the "smaller" attempt comes back bigger.
    const sourceLong = Math.max(width, height);
    let longEdge = sourceLong;
    while (blob && blob.size > TARGET_BYTES && longEdge > MIN_EDGE) {
      longEdge = Math.max(MIN_EDGE, Math.floor(longEdge / 2));
      const factor = Math.min(1, longEdge / sourceLong);
      const next = {
        width: Math.max(1, Math.round(width * factor)),
        height: Math.max(1, Math.round(height * factor)),
      };
      for (const quality of QUALITY_STEPS) {
        blob = await codec.encode(bitmap, next.width, next.height, outType, quality);
        if (blob.size <= TARGET_BYTES) break;
      }
    }
    if (!blob) throw new AttachmentError(`Could not encode "${file.name}".`);
    // The ladder bottomed out above target but upstream can still take it.
    if (blob.size > HARD_MAX_BYTES) {
      throw new AttachmentError(
        `"${file.name}" cannot be shrunk below ${megabytes(HARD_MAX_BYTES)} — too large to send.`,
      );
    }
    return prepared(file.name, outType, bytesToBase64(new Uint8Array(await blob.arrayBuffer())));
  } finally {
    bitmap.close?.();
  }
}

export interface PreparedBatch {
  images: PreparedImage[];
  /** One user-facing line per rejected file, in input order. */
  errors: string[];
}

/**
 * Prepare every file, collecting rejections instead of failing the batch —
 * picking six photos and having the third be a PDF must not lose the other
 * five. The per-message count cap is the tray's job, not this function's.
 */
export async function prepareImages(
  files: readonly File[],
  codec: ImageCodec = browserCodec,
): Promise<PreparedBatch> {
  const images: PreparedImage[] = [];
  const errors: string[] = [];
  for (const file of files) {
    try {
      images.push(await prepareImage(file, codec));
    } catch (cause) {
      errors.push(cause instanceof Error ? cause.message : String(cause));
    }
  }
  return { images, errors };
}

// ── files: the non-image half of the tray ────────────────────────────────────

/**
 * A file that has been written into the agent's workspace and is waiting in the
 * tray. `path` is the absolute workspace path the upload answered with, which is
 * also what the agent hands to a worker as a `file_paths` entry.
 */
export interface PreparedFile {
  name: string;
  /** Absolute in the container, e.g. `/work/my-agent/attachments/…-report.csv`. */
  path: string;
  bytes: number;
  /**
   * True when this copy came from an image pick. The picture still rides inline —
   * the model sees it without opening anything — and this row is the same file on
   * disk for a worker to open, so the tray folds it into the thumbnail instead of
   * showing the one pick twice.
   */
  image?: boolean;
}

export interface FileSelection {
  /** The picks that fit, in input order. */
  files: File[];
  /** One user-facing line per rejection or overflow, in input order. */
  errors: string[];
}

/** Anything the image pipeline cannot take goes to the file branch. */
export function isImageFile(file: File): boolean {
  return isAcceptedImageType(file.type || "");
}

/**
 * Apply the count and size caps to a pick, against what the tray already holds.
 *
 * The client knows every size, so this is where an over-limit pick dies — before
 * a single byte of it goes over the wire. Like `prepareImages`, one bad file does
 * not lose the batch: what fits is kept and each refusal gets its own line.
 */
export function selectFiles(
  picked: readonly File[],
  already: readonly PreparedFile[] = [],
  inFlight: { count: number; bytes: number } = { count: 0, bytes: 0 },
): FileSelection {
  const errors: string[] = [];
  const files: File[] = [];
  // An upload still running is a file the message will carry, so it counts: two
  // picks in a row must not stage eight files or past the total.
  const room = MAX_FILES_PER_MESSAGE - already.length - inFlight.count;
  let total =
    already.reduce((sum, file) => sum + file.bytes, 0) +
    (Number.isFinite(inFlight.bytes) ? inFlight.bytes : 0);

  for (const file of picked) {
    if (file.size > MAX_FILE_BYTES) {
      errors.push(
        `"${file.name}" is ${megabytes(file.size)} — the limit is ${megabytes(MAX_FILE_BYTES)}.`,
      );
      continue;
    }
    if (room <= 0 || files.length >= room) {
      errors.push(
        `Only ${Math.max(0, room - files.length)} more file${room - files.length === 1 ? "" : "s"} fit — the limit is ${MAX_FILES_PER_MESSAGE} per message.`,
      );
      continue;
    }
    if (total + file.size > MAX_FILE_BYTES_PER_MESSAGE) {
      errors.push(
        `"${file.name}" would pass ${megabytes(MAX_FILE_BYTES_PER_MESSAGE)} of files in one message.`,
      );
      continue;
    }
    total += file.size;
    files.push(file);
  }

  if (errors.length === 0 && room < picked.length && picked.length > 0) {
    errors.push(
      `The limit is ${MAX_FILES_PER_MESSAGE} files and ${megabytes(MAX_FILE_BYTES_PER_MESSAGE)} per message.`,
    );
  }
  return { files, errors };
}

/**
 * The workspace path one attachment lands at: `<agent cwd>/attachments/<stamp>-<name>`.
 *
 * A visible directory rather than a dot-folder, because nothing here ever deletes
 * the file afterwards — Files is where a user finds and removes their own uploads,
 * and an invisible folder is a leak nobody can clean. The stamp keeps two picks of
 * the same name from overwriting each other.
 */
export function workspaceAttachmentPath(cwd: string, name: string, stamp: string): string {
  return `${cwd.replace(/\/$/, "")}/attachments/${stamp}-${plainFileName(name)}`;
}

/**
 * A name a workspace file may hold: the BFF's upload route refuses separators and
 * control characters outright, so the composer says the same thing first, keeps the
 * tail (where the extension lives) when a browser hands over a long path, and never
 * leaves an empty name.
 */
export function plainFileName(name: string): string {
  const base = (name.split(/[\\/]/).pop() || "file").trim() || "file";
  // Angle brackets go too: a name holding the block's tag would put a second open
  // tag inside it, and the reader could not tell where the block begins.
  const clean = base
    // biome-ignore lint/suspicious/noControlCharactersInRegex: a control character in a filename truncates the path at the syscall
    .replace(/[\u0000-\u001f\u007f]/g, "-")
    .replace(/[<>]/g, "-")
    .replace(/^\.+/, "-");
  if (clean.length <= 80) return clean || "file";
  const dot = clean.lastIndexOf(".");
  const ext = dot > 0 ? clean.slice(dot) : "";
  return `${clean.slice(0, Math.max(1, 80 - ext.length))}${ext}`;
}

/** `2026-12-09-143022`, for prefixing an attachment's name. */
export function attachmentStamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

const ATTACHMENTS_OPEN = "<lettuce-attachments>";
const ATTACHMENTS_CLOSE = "</lettuce-attachments>";

/**
 * The machine block a file-bearing message carries.
 *
 * It exists so the agent learns the paths and what to do with them with nothing
 * to install and nothing to teach: upstream's own tool description already says to
 * use `file_paths`, and this names the paths it would pass. The transcript lifts it
 * out of the text and renders pills, so a user never reads it.
 */
export function attachmentsBlock(files: readonly PreparedFile[]): string {
  if (files.length === 0) return "";
  const rows = files.map((file) => JSON.stringify(file)).join("\n");
  return (
    `${ATTACHMENTS_OPEN}\n${rows}\n` +
    `${ATTACHMENTS_CLOSE}\n` +
    "These files are on disk in your workspace. To hand one to a worker, pass its path in `file_paths` " +
    "on Handoff, Agent or SendAgentMessage."
  );
}

export interface SplitAttachments {
  text: string;
  files: PreparedFile[];
}

/**
 * Take the block back out of a message's text: the transcript shows pills, and
 * Copy and Edit must hand back what the person typed, not a path list.
 *
 * Tolerant by design — a message whose block cannot be parsed keeps its text whole
 * and claims no files, because losing what someone wrote is worse than showing a
 * path list we could not read.
 */
export function splitAttachments(text: string): SplitAttachments {
  if (!text.includes(ATTACHMENTS_OPEN)) return { text, files: [] };
  // The block is the last thing appended, so the *last* occurrence is ours. Scanning
  // from the front would find a person's own message that quotes the tag and cut
  // their prose in half.
  const start = text.lastIndexOf(ATTACHMENTS_OPEN);
  const end = text.indexOf(ATTACHMENTS_CLOSE, start);
  if (end < 0) return { text, files: [] };
  const body = text.slice(start + ATTACHMENTS_OPEN.length, end).trim();
  const files: PreparedFile[] = [];
  // One JSON object per line, which is also what a half-arrived frame looks like:
  // a line that does not parse is dropped, and the text only goes if at least one
  // file came out of it.
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    let item: unknown;
    try {
      item = JSON.parse(line);
    } catch {
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.path !== "string" || !record.path) continue;
    files.push({
      name: typeof record.name === "string" && record.name ? record.name : record.path,
      path: record.path,
      bytes: typeof record.bytes === "number" ? record.bytes : 0,
      ...(record.image === true ? { image: true } : {}),
    });
  }
  if (files.length === 0) return { text, files: [] };
  // The trailing "what to do with them" sentence belongs to the block, so it goes
  // with it; everything before the open tag is what the person typed.
  const stripped = text.slice(0, start).replace(/\s+$/, "");
  return { text: stripped, files };
}

/** Bytes as a person reads them: `82 KB`, `4 MB`. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024) return "1 KB";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}
