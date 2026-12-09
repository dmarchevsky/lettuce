/**
 * Reading a conversation's history in pages small enough to be answered (LET-29).
 *
 * The app-server answers `conversation_messages_list` by writing the whole page back in one reply,
 * and past roughly 3.2 MB of inline picture data in that page it never answers at all — permanently
 * (`docs/upstream-notes.md#inline-picture-read-hang`). So when a page goes unanswered the BFF cannot
 * give up: it re-reads the same window in smaller pages and stitches them into the one answer the
 * browser asked for. That is what lets a conversation carrying years of photos open again, including
 * one poisoned before this existed.
 *
 * The loop is deliberately dumb: it starts small, halves on a page that does not answer, and stops
 * when the window is filled, when upstream says there is no more, or when a single message on its own
 * refuses to come (which no page size can fix, and which is why writes are bounded too).
 */

/** Messages asked for per page to start with. Small because one photo can be a megabyte. */
export const RESCUE_PAGE_LIMIT = 5;
/** How many pages one window may cost. A guard against a conversation that fails forever. */
export const RESCUE_MAX_PAGES = 200;
/**
 * How much reply the rescue is allowed to assemble. The whole reason it exists is that one reply
 * this size cannot be written, and a stitched answer is still one reply: a conversation with more
 * than this in the window is answered in pages *to the browser* too, by `has_more` and the cursor,
 * rather than assembled into a frame no phone can take (or no home server hold in memory).
 */
export const RESCUE_MAX_BYTES = 4_000_000;

/** Thrown by a fetcher that has been cancelled. Unlike a failed page it is never a reason to retry. */
export class HistoryAbortedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "HistoryAbortedError";
  }
}

export interface HistoryPageWire {
  messages?: unknown[];
  has_more?: boolean;
  next_before?: string | null;
}

/** One page, oldest end marked by `before`. Same shape the web uses (`web/src/lib/history.ts`). */
export type HistoryPageFetcher = (query: {
  limit: number;
  before?: string;
}) => Promise<HistoryPageWire>;

export interface StitchedHistory {
  /** Newest-first, as upstream answers: the window asked for, plus at most one page's overshoot. */
  messages: unknown[];
  has_more: boolean;
  next_before: string | null;
  /** Pages it took, so a log line can say how expensive this conversation turned out to be. */
  pages: number;
  /** The smallest page size that got an answer, i.e. how dense this conversation is. */
  finalLimit: number;
  /** Rough size of the assembled reply, which is what `RESCUE_MAX_BYTES` holds down. */
  bytes: number;
  /** The window stopped early because it reached the reply bound, not because it ran out. */
  capped: boolean;
}

/** Thrown when even one message on its own would not come back: nothing can be served. */
export class HistoryUnreadableError extends Error {
  constructor(readonly conversationId: string) {
    super(`not one message of conversation ${conversationId} would come back`);
    this.name = "HistoryUnreadableError";
  }
}

/**
 * Read `want` messages older than `before`, however many pages that takes.
 *
 * Overshoot is left in on purpose: a page boundary belongs to upstream's cursor, and cutting a page
 * in half would drop the messages past the cut while `next_before` pointed older than all of them.
 */
export async function stitchHistoryPages(
  conversationId: string,
  fetchPage: HistoryPageFetcher,
  want: number,
  before?: string | null,
): Promise<StitchedHistory> {
  let limit = Math.max(1, Math.min(RESCUE_PAGE_LIMIT, want));
  let cursor = typeof before === "string" && before ? before : undefined;
  const messages: unknown[] = [];
  let hasMore = false;
  let nextBefore: string | null = null;
  let pages = 0;
  let bytes = 0;
  let capped = false;

  while (messages.length < want && pages < RESCUE_MAX_PAGES) {
    pages += 1;
    try {
      const page = await fetchPage({ limit, ...(cursor ? { before: cursor } : {}) });
      const batch = Array.isArray(page?.messages) ? page.messages : [];
      messages.push(...batch);
      bytes += JSON.stringify(batch).length;
      hasMore = page?.has_more === true;
      nextBefore = typeof page?.next_before === "string" ? page.next_before : null;
      if (batch.length === 0 || !hasMore) break;
      if (bytes >= RESCUE_MAX_BYTES) {
        // Enough for one screen, and the reply itself has to stay deliverable.
        capped = true;
        break;
      }
      if (nextBefore === null) {
        // No cursor and more to come is upstream telling us it is done paging.
        hasMore = false;
        break;
      }
      cursor = nextBefore;
    } catch (cause) {
      if (cause instanceof HistoryAbortedError) throw cause;
      if (limit > 1) {
        // A page this size is too big for one reply. Halve it and try the same place again.
        limit = Math.max(1, Math.floor(limit / 2));
        pages -= 1;
        continue;
      }
      if (messages.length === 0) throw new HistoryUnreadableError(conversationId);
      // Part of the window is better than none of it, and `has_more` stays true so
      // the browser can try the older end again later.
      hasMore = true;
      break;
    }
  }

  return {
    messages,
    has_more: hasMore,
    next_before: nextBefore,
    pages,
    finalLimit: limit,
    bytes,
    capped,
  };
}
