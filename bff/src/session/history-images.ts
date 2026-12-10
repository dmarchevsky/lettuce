/**
 * What a browser is handed when a conversation's history is bigger than a phone.
 *
 * Before LET-29 a drawn picture went into the conversation whole, so a
 * conversation could carry 55 MB of base64 PNGs and a cold open meant tens of
 * megabytes arriving in one WebSocket frame — through a tunnel, to a phone,
 * inside a 30 s timeout. New conversations are bounded at the source (see
 * `images/preview.ts`), but the stored ones are what they are, and rewriting
 * someone's only record of a conversation to fix a display problem is not a trade
 * worth making.
 *
 * So the bound is applied on the way out instead: this module takes a
 * `conversation_messages_list_response` and returns the same messages with any
 * oversized inline picture replaced by a preview of itself. Nothing here writes to
 * disk, nothing here changes what the model is given, and a page with nothing
 * oversized in it comes back as the very object it arrived as.
 *
 * Which pictures qualify is the delicate half, and the answer is the tool's own
 * words: a row whose text names the file a picture was saved to (`generated/x-1.png`)
 * is a row the image tool wrote, so its inline picture is a duplicate of a file
 * that is still on disk and is safe to shrink for the browser. A picture in any
 * other row is a photograph someone attached — already sized down by the client,
 * with no file behind it to fall back to — and is left exactly as it is.
 */

import { createHash } from "node:crypto";
import { base64NeedsPreview, makePreview } from "../images/preview.ts";

/** What the preview cache may hold in total. A hot conversation reloads; previews are cheap to keep. */
export const PREVIEW_CACHE_MAX_BYTES = 32 * 1024 * 1024;

/** A response we were asked to normalise is an object; a malformed one is forwarded as it came. */
const MAX_DEPTH = 8;

/**
 * One of the `Saved to generated/x-1.png` paths the image tool names, on its own
 * so a row can be recognised by what it says. Same grammar as
 * `web/src/lib/generated-images.ts` — the two copies are the contract named in
 * that file's comment, and `images.test.ts` pins the sentence that produces it.
 */
const GENERATED_PATH =
  /(?:^|[^\w./-])(?:[\w.-]+\/)*generated\/[A-Za-z0-9][A-Za-z0-9._-]*-\d+\.(?:png|jpe?g|webp|gif)(?![\w-])/;

interface CacheEntry {
  /** The preview's base64, or null when the picture is known to be undecodable. */
  preview: string | null;
  bytes: number;
}

/**
 * Previews of pictures already stored in histories, kept while they stay hot.
 *
 * A big conversation reloads every time it is opened, and the same forty pictures
 * would otherwise be re-encoded on every cold start; ~50 ms each is seconds of
 * waiting for a result that cannot change. A picture that decodes to nothing is
 * remembered as nothing for the same reason — retrying it is not going to end
 * differently.
 *
 * Least-recently-used by insertion order, byte-capped: the frame cache is the
 * difference between a 2 s first load and a 40 ms one, not a corpus.
 */
export class HistoryPreviewCache {
  private readonly entries = new Map<string, CacheEntry>();
  private used = 0;

  constructor(private readonly maxBytes: number = PREVIEW_CACHE_MAX_BYTES) {}

  /** The preview of one base64 picture, building it once. `null` means it cannot be had. */
  async previewFor(base64: string): Promise<string | null> {
    const key = createHash("sha1").update(base64).digest("hex");
    const hit = this.entries.get(key);
    if (hit) {
      // Recency by re-insertion: the entry a browser just asked for is the one
      // the next reload will ask for too.
      this.entries.delete(key);
      this.entries.set(key, hit);
      return hit.preview;
    }
    const preview = await makePreview(Buffer.from(base64, "base64"));
    this.entries.set(key, {
      preview: preview ? preview.b64 : null,
      bytes: preview ? preview.bytes : 0,
    });
    this.used += preview?.bytes ?? 0;
    while (this.used > this.maxBytes && this.entries.size > 1) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      const evicted = this.entries.get(oldest.value);
      this.used -= evicted?.bytes ?? 0;
      this.entries.delete(oldest.value);
    }
    return preview?.b64 ?? null;
  }

  get bytes(): number {
    return this.used;
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
    this.used = 0;
  }
}

/** What one response went through, in the words a log line needs. */
export interface HistoryNormalisation {
  /** Oversized pictures replaced by a preview of themselves. */
  replaced: number;
  /** Oversized pictures that could not be decoded and were left out. */
  dropped: number;
  /** Oversized pictures left whole because their row names no file — an attachment. */
  untouched: number;
  /** Base64 characters of inline picture data as they arrived, and as they go out. */
  imagesIn: number;
  imagesOut: number;
}

const NOTHING: HistoryNormalisation = {
  replaced: 0,
  dropped: 0,
  untouched: 0,
  imagesIn: 0,
  imagesOut: 0,
};

/** The shared cache. A second one would be a second set of work nobody asked for. */
export const historyPreviews = new HistoryPreviewCache();

interface Picture {
  part: Record<string, unknown>;
  data: string;
  /** Where the base64 sat, so the preview goes back into the same field it came from. */
  shape: "source" | "flat";
}

/**
 * A picture the transcript can render, in either shape one turns up in.
 *
 * `{type:"image",source:{type:"base64",media_type,data}}` is what a history
 * response carries: upstream keeps pictures flat in its store and projects them
 * into this shape on the way out (`local-message-projection.ts`,
 * `userContentToStoredContent`). `{type:"image",mimeType,data}` is that store
 * shape — the bytes in a conversation's `messages.jsonl`, which is what the
 * offline phase of `scripts/image-budget-probe.ts` reads — and it is handled so a
 * measurement of the file and a reply over the socket cannot disagree.
 */
function pictureOf(value: unknown): Picture | null {
  if (!value || typeof value !== "object") return null;
  const part = value as Record<string, unknown>;
  if (part.type !== "image") return null;
  const source = part.source;
  if (source && typeof source === "object") {
    const record = source as Record<string, unknown>;
    if (record.type === "base64" && typeof record.data === "string") {
      return { part, data: record.data, shape: "source" };
    }
    return null;
  }
  return typeof part.data === "string" ? { part, data: part.data, shape: "flat" } : null;
}

/** A preview in the shape it replaces, so the transcript's reader still recognises it. */
function asPreview(picture: Picture, preview: string): Record<string, unknown> {
  if (picture.shape === "source") {
    const source = picture.part.source as Record<string, unknown>;
    return { ...picture.part, source: { ...source, media_type: "image/jpeg", data: preview } };
  }
  return { ...picture.part, mimeType: "image/jpeg", data: preview };
}

/** Does this row say which file its pictures were saved to? Then the images tool wrote it. */
function rowNamesItsFiles(value: unknown, depth = 0): boolean {
  if (depth > 3 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => rowNamesItsFiles(item, depth + 1));
  const record = value as Record<string, unknown>;
  if (typeof record.text === "string" && GENERATED_PATH.test(record.text)) return true;
  return Object.values(record).some((entry) => rowNamesItsFiles(entry, depth + 1));
}

interface Walk {
  cache: HistoryPreviewCache;
  report: HistoryNormalisation;
}

/**
 * Copy-on-write walk: arrays and objects come back as themselves unless something
 * inside them changed, so an ordinary page costs one pass and no allocation.
 *
 * Dropping a part is only ever done to an array element — a picture that cannot
 * be previewed is removed from the content array it came in, which is exactly how
 * the transcript already treats a part shape it does not recognise.
 */
async function walk(value: unknown, depth: number, state: Walk): Promise<unknown> {
  if (depth > MAX_DEPTH) return value;

  if (Array.isArray(value)) {
    // Decided once per row, because it is a statement about the row: the image
    // tool says which files it wrote, and that sentence is the only thing that
    // tells its pictures from a photograph the person attached.
    const drawnHere = rowNamesItsFiles(value);
    let changed = false;
    const out: unknown[] = [];
    for (const item of value) {
      const picture = pictureOf(item);
      if (picture) {
        state.report.imagesIn += picture.data.length;
        if (!base64NeedsPreview(picture.data)) {
          state.report.imagesOut += picture.data.length;
          out.push(item);
          continue;
        }
        if (!drawnHere) {
          state.report.untouched += 1;
          state.report.imagesOut += picture.data.length;
          out.push(item);
          continue;
        }
        const preview = await state.cache.previewFor(picture.data);
        if (preview === null) {
          changed = true;
          state.report.dropped += 1;
          continue;
        }
        changed = true;
        state.report.replaced += 1;
        state.report.imagesOut += preview.length;
        out.push(asPreview(picture, preview));
        continue;
      }
      const walked = await walk(item, depth + 1, state);
      if (walked !== item) changed = true;
      out.push(walked);
    }
    return changed ? out : value;
  }

  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      const walked = await walk(entry, depth + 1, state);
      if (walked !== entry) changed = true;
      out[key] = walked;
    }
    return changed ? out : value;
  }

  return value;
}

/**
 * Bound what one history response hands to a browser.
 *
 * Returns the frame itself when nothing in it was oversized — the common case, and
 * the proof that an ordinary conversation pays nothing here.
 */
export async function normaliseHistoryResponse<T extends Record<string, unknown>>(
  frame: T,
  cache: HistoryPreviewCache = historyPreviews,
): Promise<{ frame: T; report: HistoryNormalisation }> {
  if (!Array.isArray(frame.messages)) return { frame, report: NOTHING };
  const state: Walk = {
    cache,
    report: { replaced: 0, dropped: 0, untouched: 0, imagesIn: 0, imagesOut: 0 },
  };
  const messages = await walk(frame.messages, 0, state);
  // Unchanged is reported as unchanged, and still measured: a log line that says
  // "nothing was oversized" is worth having even when the answer is that the page
  // was ordinary. Only the no-messages case is a true zero.
  if (messages === frame.messages) return { frame, report: state.report };
  return { frame: { ...frame, messages } as T, report: state.report };
}

/** One log line for a normalisation that did something, in bytes a person can read. */
export function describeNormalisation(report: HistoryNormalisation): string {
  return (
    `${report.replaced} oversized inline picture(s) previewed` +
    (report.dropped ? `, ${report.dropped} undecodable dropped` : "") +
    (report.untouched ? `, ${report.untouched} attachment(s) left as they are` : "") +
    ` — ${mebibytes(report.imagesIn)} of inline images became ${mebibytes(report.imagesOut)}`
  );
}

function mebibytes(chars: number): string {
  const bytes = (chars * 3) / 4;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}
