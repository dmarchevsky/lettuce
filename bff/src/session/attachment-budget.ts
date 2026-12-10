/**
 * The bound on what one message may carry as inline pictures (LET-29).
 *
 * A history reply that has to carry more than about 3.2 MB of attached picture base64 is never sent
 * at all — the app-server takes the request and goes silent for that conversation, permanently
 * (`docs/upstream-notes.md#inline-picture-read-hang`). So a message that big is not a slow message:
 * it is a conversation the user can never open again, and it is reachable with four photos at the
 * composer's own ceiling. This module is the boundary that makes that unreachable through the BFF,
 * whatever client is on the other side of the socket; `web/src/lib/attachments.ts` keeps the web app
 * well under it so nobody meets the refusal in normal use.
 *
 * The bound is counted on base64 characters, which is what the reply is made of, and it is per
 * message: paging cannot rescue a single message over the cliff (a `limit: 1` read of one hangs too),
 * so this is the only place that can stop it.
 */

/** Base64 characters of picture data one message may carry. Measured cliff is ~3.2 MB. */
export const MAX_INLINE_PICTURE_BASE64 = 2_500_000;

function pictureDataLength(part: unknown): number {
  if (!part || typeof part !== "object") return 0;
  const candidate = part as {
    type?: unknown;
    source?: { type?: unknown; data?: unknown };
  };
  if (candidate.type !== "image") return 0;
  const source = candidate.source;
  if (!source || source.type !== "base64" || typeof source.data !== "string") return 0;
  return source.data.length;
}

function contentPictureBytes(content: unknown): number {
  if (!Array.isArray(content)) return 0;
  let total = 0;
  for (const part of content) total += pictureDataLength(part);
  return total;
}

/**
 * The heaviest picture payload in one `input` frame, in base64 characters. A frame can carry
 * several messages, and each is answered as its own turn, so the bound is per message — a frame of
 * three small-picture messages is fine, one message with four big ones is not.
 */
export function heaviestInlinePictures(command: Record<string, unknown>): number {
  const payload = command.payload;
  if (!payload || typeof payload !== "object") return 0;
  const body = payload as { messages?: unknown; content?: unknown };
  let worst = 0;
  if (Array.isArray(body.messages)) {
    for (const message of body.messages) {
      const content = (message as { content?: unknown })?.content;
      worst = Math.max(worst, contentPictureBytes(content));
    }
  }
  return Math.max(worst, contentPictureBytes(body.content));
}

/**
 * Why this `input` cannot be forwarded, or null to let it through. The wording is for the person who
 * just pressed send: it says what to do, not what protocol limit was hit.
 */
export function oversizedInlinePictures(command: Record<string, unknown>): string | null {
  const bytes = heaviestInlinePictures(command);
  if (bytes <= MAX_INLINE_PICTURE_BASE64) return null;
  const megabytes = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `Those pictures are ${megabytes(bytes)} together, and a conversation that large stops opening — send fewer at a time (the limit is ${megabytes(MAX_INLINE_PICTURE_BASE64)}).`;
}
