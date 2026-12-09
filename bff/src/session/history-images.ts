/**
 * What a browser is handed when a conversation's history is bigger than a phone.
 *
 * Before LET-29 a drawn picture went into the conversation whole, so a
 * conversation could carry 55 MB of base64 PNGs and a cold open meant tens of
 * megabytes arriving in one WebSocket frame — through a tunnel, to a phone,
 * inside a 30 s timeout. New conversations are bounded at the source (see
 * `images/preview.ts`), but the stored ones are what they are, and rewriting
 * someone's only record of a conversation to fix a display problem is not a
 * trade worth making.
 *
 * So the bound is applied on the way out instead: this module takes a
 * `conversation_messages_list_response` and returns the same messages with any
 * oversized inline picture replaced by a preview of itself. Nothing here
 * writes to disk, nothing here changes what the model is given, and a page with
 * nothing oversized in it comes back as the very object it arrived as.
 *
 * The second consequence is the reason this is worth doing per response at all:
 * a frame that arrives is a frame that has to fit. A browser that is sent 55 MB
 * has nowhere good to put it; a browser that is sent 2 MB shows the transcript.
 */

import { createHash } from "node:crypto";
import { base64NeedsPreview, makePreview } from "../images/preview.ts";

/** What the preview cache may hold in total. A hot conversation reloads; previews are cheap to keep. */
export const PREVIEW_CACHE_MAX_BYTES = 32 * 1024 * 1024;

/** A response we were asked to normalise is an object; a malformed one is forwarded as it came. */
const MAX_DEPTH = 8;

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
  /** Base64 characters of inline picture data as they arrived, and as they go out. */
  imagesIn: number;
  imagesOut: number;
}

const NOTHING: HistoryNormalisation = {
  replaced: 0,
  dropped: 0,
  imagesIn: 0,
  imagesOut: 0,
};

/** The shared cache. A second one would be a second set of work nobody asked for. */
export const historyPreviews = new HistoryPreviewCache();

interface Base64ImagePart {
  type: "image";
  source: { type: "base64"; media_type?: unknown; data: string };
}

/** The one image shape the transcript can render: `{type:"image",source:{type:"base64",data}}`. */
function imagePartOf(value: unknown): Base64ImagePart | null {
  if (!value || typeof value !== "object") return null;
  const part = value as Record<string, unknown>;
  if (part.type !== "image") return null;
  const source = part.source;
  if (!source || typeof source !== "object") return null;
  const record = source as Record<string, unknown>;
  if (record.type !== "base64" || typeof record.data !== "string") return null;
  return part as unknown as Base64ImagePart;
}

interface Walk {
  cache: HistoryPreviewCache;
  report: HistoryNormalisation;
}

/** A preview part in the shape it replaces, so the transcript's reader still recognises it. */
function asPreviewPart(part: Base64ImagePart, preview: string): Record<string, unknown> {
  const source = part.source;
  return {
    ...(part as unknown as Record<string, unknown>),
    source: { ...source, media_type: "image/jpeg", data: preview },
  };
}

/**
 * Copy-on-write walk: arrays and objects come back as themselves unless something
 * inside them changed, so an ordinary page costs one pass and no allocation.
 *
 * Dropping a part is only ever done to an array element — a picture that cannot
 * be previewed is removed from the content array it came in, which is exactly
 * how the transcript already treats a part shape it does not recognise.
 */
async function walk(value: unknown, depth: number, state: Walk): Promise<unknown> {
  if (depth > MAX_DEPTH) return value;

  if (Array.isArray(value)) {
    let changed = false;
    const out: unknown[] = [];
    for (const item of value) {
      const part = imagePartOf(item);
      if (part) {
        const data = part.source.data;
        if (!base64NeedsPreview(data)) {
          state.report.imagesIn += data.length;
          state.report.imagesOut += data.length;
          out.push(item);
          continue;
        }
        state.report.imagesIn += data.length;
        const preview = await state.cache.previewFor(data);
        if (preview === null) {
          changed = true;
          state.report.dropped += 1;
          continue;
        }
        changed = true;
        state.report.replaced += 1;
        state.report.imagesOut += preview.length;
        out.push(asPreviewPart(part, preview));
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
 * Returns the frame itself when nothing in it was oversized — the common case,
 * and the proof that an ordinary conversation pays nothing here.
 */
export async function normaliseHistoryResponse<T extends Record<string, unknown>>(
  frame: T,
  cache: HistoryPreviewCache = historyPreviews,
): Promise<{ frame: T; report: HistoryNormalisation }> {
  if (!Array.isArray(frame.messages)) return { frame, report: NOTHING };
  const state: Walk = {
    cache,
    report: { replaced: 0, dropped: 0, imagesIn: 0, imagesOut: 0 },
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
    ` — ${mebibytes(report.imagesIn)} of inline images became ${mebibytes(report.imagesOut)}`
  );
}

function mebibytes(chars: number): string {
  const bytes = (chars * 3) / 4;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}
