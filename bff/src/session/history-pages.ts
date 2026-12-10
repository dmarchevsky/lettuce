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
 *
 * Measured on the stored JSON, which over-counts: the reply goes through the preview normalisation
 * afterwards and reaches the browser smaller. Deliberately conservative — the bound is what the
 * wire cannot carry, and reading what the wire carries is the thing being bounded.
 */
export const RESCUE_MAX_BYTES = 2_000_000;

/** The reply is cut at the message that crosses `RESCUE_MAX_BYTES`; its id is the next cursor. */
function messageId(message: unknown): string | null {
  const id = (message as { id?: unknown } | undefined)?.id;
  return typeof id === "string" && id ? id : null;
}

/**
 * The rescue's own clock ran out on a page. This is the one failure that says something about the
 * size of what was asked for: everything else (a socket down, a connection mid-retry) says something
 * about the connection, and must never be reported to a person as "your conversation is unreadable".
 */
export class HistoryPageTimeoutError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "HistoryPageTimeoutError";
  }
}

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
  constructor(
    readonly conversationId: string,
    /** Whether the failures were timeouts (size) rather than a connection that could not be asked. */
    readonly sizeSuspected: boolean,
  ) {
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
  /** Stop reading past this moment: a rescue that outlives the browser's own clock reads for nobody. */
  deadlineAt?: number,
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
    if (deadlineAt !== undefined && Date.now() > deadlineAt) {
      // Part of a window, and no claim that there is nothing older.
      hasMore = true;
      break;
    }
    pages += 1;
    try {
      const page = await fetchPage({ limit, ...(cursor ? { before: cursor } : {}) });
      const batch = Array.isArray(page?.messages) ? page.messages : [];
      hasMore = page?.has_more === true;
      const pageCursor = typeof page?.next_before === "string" ? page.next_before : null;
      // Keep only what still fits. Never cut the first page to nothing: a single oversized message
      // is the case no page size can fix, and half a message helps nobody.
      const kept: unknown[] = [];
      for (const one of batch) {
        const size = JSON.stringify(one).length + 2;
        if (bytes > 0 && bytes + size > RESCUE_MAX_BYTES) {
          capped = true;
          break;
        }
        bytes += size;
        kept.push(one);
      }
      messages.push(...kept);
      if (capped) {
        // The cursor is the oldest message actually served, never upstream's cursor for the page we
        // trimmed: pointing below messages nobody received makes them unreachable forever, and the
        // browser would go on offering "Load older" past them.
        const dropped = batch.length - kept.length;
        hasMore = dropped > 0 || page?.has_more === true;
        // Scan back for a message that carries an id: a cut with no cursor to hand back reads to the
        // browser as an end of transcript, and older messages would be gone with no wall saying so.
        for (let i = messages.length - 1; nextBefore === null && i >= 0; i -= 1) {
          nextBefore = messageId(messages[i]);
        }
        break;
      }
      nextBefore = pageCursor;
      if (batch.length === 0 || !hasMore) break;
      if (nextBefore === null) {
        // Upstream answering "more to come" with no cursor means it is done paging. Asking again
        // from nowhere would just re-read the newest page forever.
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
      if (messages.length === 0) {
        throw new HistoryUnreadableError(conversationId, cause instanceof HistoryPageTimeoutError);
      }
      // Part of the window is better than none of it, and `has_more` stays true so
      // the browser can try the older end again later.
      hasMore = true;
      break;
    }
  }

  return {
    messages,
    // "More to come" with no cursor is read by the browser as a complete transcript, so it is never
    // returned: either there is a place to continue from, or this is the end of what we can give.
    has_more: hasMore && nextBefore !== null,
    next_before: nextBefore,
    pages,
    finalLimit: limit,
    bytes,
    capped,
  };
}
