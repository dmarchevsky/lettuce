/**
 * The preview a drawn picture travels as.
 *
 * A picture `generate_image` draws is two different things wearing one set of
 * bytes: the pixels a model needs in order to look at its own drawing and
 * decide what to draw next, and the file a person opens to keep. They were the
 * same bytes, so every full-resolution PNG landed in the conversation history
 * and rode every later `conversation_messages_list` replay — one conversation
 * reached 55 MB of transcript and stopped opening at all (LET-29).
 *
 * So the file keeps the original bytes and the conversation gets this: a JPEG
 * small enough that twenty of them are a megabyte rather than fifty-five.
 *
 * **This is the one place the BFF rasterises.** `images/face.ts` and
 * `agents/avatar-library.ts` are right that the client does the resizing there,
 * because in both of those the bytes belong to whoever is about to look at them.
 * Here they do not: a picture is stored the moment the tool answers, before any
 * browser has been asked, so there is no client downstream that could shrink it
 * in time. `sharp` is declared in `bff/package.json` for this module and nothing
 * else — it arrives in the image through `@letta-ai/letta-code` either way.
 */

import sharp from "sharp";

/** Longest edge of a preview: legible to a vision model, ~1/20th of the PNG's base64. */
export const PREVIEW_MAX_EDGE = 512;
/** Stop the ladder here. 20 previews at this bound ≈ 1.3 MB of transcript. */
export const PREVIEW_MAX_BYTES = 48 * 1024;
/** At or under this size a picture already travels fine; re-encoding only loses pixels. */
export const PASS_THROUGH_MAX_BYTES = 128 * 1024;

/** Quality ladder for the full-size attempt. */
const QUALITY_LADDER = [70, 60, 50, 40];
/** A picture that survives the whole ladder is a picture with real detail: shrink it too. */
const SCALES_AFTER_LADDER = [0.75, 0.6];
const SCALED_QUALITY = [60, 45];

export interface ImagePreview {
  /** Base64 of the encoded preview — the bytes that go into the conversation. */
  b64: string;
  mediaType: "image/jpeg";
  width: number;
  height: number;
  /** Encoded bytes, so a caller can compare against `PREVIEW_MAX_BYTES` without decoding. */
  bytes: number;
}

/** Whether a picture is big enough that a preview is worth the pixels it costs. */
export function previewIsNeeded(rawBytes: number): boolean {
  return rawBytes > PASS_THROUGH_MAX_BYTES;
}

/** The base64 length `rawBytes` arrives at — what a wire frame is actually measured in. */
export function base64Length(rawBytes: number): number {
  return Math.ceil(rawBytes / 3) * 4;
}

/** The same question as `previewIsNeeded`, asked of a base64 payload instead of raw bytes. */
export function base64NeedsPreview(data: string): boolean {
  return data.length > base64Length(PASS_THROUGH_MAX_BYTES);
}

/**
 * Shrink a picture to `PREVIEW_MAX_EDGE` / `PREVIEW_MAX_BYTES`, or say it cannot be done.
 *
 * `null` is an answer the caller has to be able to act on: a picture sharp cannot
 * decode is either passed through whole (today's bug) or dropped, and which of
 * those is right depends on whether a human or a model is about to be
 * disappointed. A preview that cannot reach the byte bound after the ladder and
 * both scales is a bug, not a possibility worth guessing about, so it is `null`
 * too rather than "here is something slightly too big".
 *
 * Alpha is flattened onto white because JPEG has no transparency and black is
 * what sharp would otherwise choose; EXIF orientation is applied so a preview is
 * the picture, not the picture turned sideways.
 */
export async function makePreview(bytes: Buffer): Promise<ImagePreview | null> {
  try {
    for (const scale of [1, ...SCALES_AFTER_LADDER]) {
      const edge = Math.max(1, Math.round(PREVIEW_MAX_EDGE * scale));
      const qualities = scale === 1 ? QUALITY_LADDER : SCALED_QUALITY;
      for (const quality of qualities) {
        const { data, info } = await sharp(bytes, { failOn: "none" })
          .rotate()
          .resize(edge, edge, { fit: "inside", withoutEnlargement: true })
          .flatten({ background: "#ffffff" })
          .jpeg({ quality })
          .toBuffer({ resolveWithObject: true });
        if (data.length <= PREVIEW_MAX_BYTES) {
          return {
            b64: data.toString("base64"),
            mediaType: "image/jpeg",
            width: info.width,
            height: info.height,
            bytes: data.length,
          };
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}
