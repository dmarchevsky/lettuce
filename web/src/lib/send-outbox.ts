/**
 * The hold for a user message whose delivery is unknown, so a reload cannot erase it.
 *
 * A user message is put on screen before the app-server has said anything (the ordinary path produces no
 * frame at all), and until LET-42 that echo was the only copy of the text: when the socket dropped before
 * an answer the row went on looking delivered, a refresh took the echo away, and the operator retyped what
 * they had already sent. `web/src/lib/delivery.ts` can mark a row `unsent` or `uncertain`, but a mark on a
 * row that a reload deletes is not much of an answer.
 *
 * So the unknown outcomes are written to `sessionStorage`, one key per conversation. Not `localStorage`:
 * a reload must restore the hold, while a browser opened tomorrow must not resurrect a day-old message,
 * and a second tab of the same conversation must not resend something it never wrote. Nothing here is
 * durable on the server's side, because the frame that never arrived left no trace to reconcile against
 * — the BFF cannot tell a lost send from a conversation that never had one.
 *
 * The hold is a note, not a queue: nothing resends on its own. The row it restores carries the same
 * `Send again` the live row does, and a person presses it.
 */
import type { TranscriptEntry } from "./messages.ts";

/** One message waiting for a verdict that has not arrived. */
export interface HeldSend {
  /** The `client_message_id` it went out under — and the store's `otid` if it did land. */
  id: string;
  /** What to put back on screen. The text only: images ride the wire, not this record. */
  text: string;
  /** `Date.now()` when it went out, for the prune below. */
  at: number;
  /** Kept so the restored row says what the live one said. */
  delivery: NonNullable<TranscriptEntry["delivery"]>;
}

/** Past this a hold is worse than the message it is standing in for, so it goes. */
export const OUTBOX_TTL_MS = 24 * 60 * 60 * 1000;
/** A conversation's hold is a note, not a history; a longer one is a bug somewhere else. */
export const OUTBOX_MAX_ENTRIES = 20;

const PREFIX = "lettuce.unconfirmed.";

/** The slice of `Storage` this needs, so a test never has to fake a browser. */
export interface OutboxStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SendOutbox {
  /** Remember one message whose outcome is unknown, keyed by the id it went out under. */
  hold(entry: HeldSend): void;
  /** Forget one — it was answered, or is being sent again and will report for itself. */
  forget(clientMessageId: string): void;
  /** What this conversation is holding now, oldest first, after the prune. */
  list(now?: number): HeldSend[];
  /**
   * Drop what the loaded history proves arrived, and hand back what is left to restore.
   *
   * The whole point of the reconcile: `unsent` and `uncertain` are honest because they are unsure, and a
   * hold that outlives the message's actual arrival is a lie in the other direction.
   */
  reconcile(delivered: ReadonlySet<string>, now?: number): HeldSend[];
}

export function outboxKey(agentId: string, conversationId: string): string {
  return `${PREFIX}${agentId}.${conversationId}`;
}

/**
 * The real `sessionStorage`, wrapped so that its absence is not a crash.
 *
 * `sessionStorage` throws on access in a few real situations (some privacy modes, a sandboxed iframe), and
 * a hold that survives a reload is not worth taking the composer down for. Every method here is a no-op
 * in that case, which is the behaviour before this file existed.
 */
export const browserSessionStorage: OutboxStorage = {
  getItem(key) {
    try {
      return globalThis.sessionStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  },
  setItem(key, value) {
    try {
      globalThis.sessionStorage?.setItem(key, value);
    } catch {
      /* the hold is lost; the row on screen still says what it says */
    }
  },
  removeItem(key) {
    try {
      globalThis.sessionStorage?.removeItem(key);
    } catch {
      /* as above */
    }
  },
};

/**
 * Every `otid` a loaded history carries on a user record.
 *
 * This is the discriminating shape from the plan (probe P1): a web send comes back from the store with
 * `otid: web-<ts>-<rand>` and no `client_message_id` field at all, so this is the only field that can
 * prove a held message arrived.
 */
/**
 * The send worth holding, or null when it is not.
 *
 * A hold can only put back what it can carry: the text. A send whose wire payload is content parts
 * (attachments) or that carries a response format would come back as different bytes under the
 * `client_message_id` it already went out under, which is worse than not surviving the reload at all.
 * An empty text is nothing to hold, and a refusal is nobody's hold: the fix there is the person's own
 * edit, and putting the rejected message back would only invite the same refusal again.
 */
export function holdableSend(
  send: { id: string; text: string; raw: unknown; responseFormat?: unknown },
  at: number,
  delivery: "unsent" | "uncertain" | "refused",
): HeldSend | null {
  if (delivery === "refused") return null;
  if (typeof send.raw !== "string" || send.responseFormat || send.text === "") return null;
  return { id: send.id, text: send.text, at, delivery };
}

export function deliveredOtids(records: readonly unknown[]): Set<string> {
  const otids = new Set<string>();
  for (const record of records) {
    if (!record || typeof record !== "object") continue;
    const message = record as { role?: unknown; otid?: unknown };
    if (message.role !== "user") continue;
    if (typeof message.otid === "string" && message.otid !== "") otids.add(message.otid);
  }
  return otids;
}

/**
 * A hold for one conversation.
 *
 * A storage that throws (private mode, a full quota) degrades to holding nothing: an unconfirmed message
 * that survives a reload is worth having, and not worth breaking the composer over.
 */
export function createSendOutbox(
  storage: OutboxStorage,
  agentId: string,
  conversationId: string,
): SendOutbox {
  const key = outboxKey(agentId, conversationId);
  const read = (): HeldSend[] => {
    let raw: string | null = null;
    try {
      raw = storage.getItem(key);
    } catch {
      return [];
    }
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(isHeldSend);
    } catch {
      // A hold written by an older build, or anything unreadable, is no evidence at all.
      return [];
    }
  };
  const write = (entries: HeldSend[]): void => {
    try {
      if (entries.length === 0) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify(entries));
    } catch {
      // The message is still on screen with its note; the reload-survival is what we lose.
    }
  };

  return {
    hold(entry) {
      const held = read().filter((e) => e.id !== entry.id);
      held.push(entry);
      // Oldest first, and the newest `OUTBOX_MAX_ENTRIES` kept.
      write(held.sort((a, b) => a.at - b.at).slice(-OUTBOX_MAX_ENTRIES));
    },
    forget(clientMessageId) {
      const held = read();
      const left = held.filter((e) => e.id !== clientMessageId);
      if (left.length !== held.length) write(left);
    },
    list(now = Date.now()) {
      const held = read();
      const fresh = held.filter((e) => now - e.at <= OUTBOX_TTL_MS);
      // Pruning on the read is what keeps a hold from quietly outliving its own ttl in storage.
      if (fresh.length !== held.length) write(fresh);
      return fresh;
    },
    reconcile(delivered, now = Date.now()) {
      const held = read();
      const kept = held.filter(
        (e) => now - e.at <= OUTBOX_TTL_MS && !delivered.has(e.id) && e.delivery !== "refused",
      );
      if (kept.length !== held.length) write(kept);
      return kept;
    },
  };
}

function isHeldSend(value: unknown): value is HeldSend {
  if (!value || typeof value !== "object") return false;
  const e = value as { id?: unknown; text?: unknown; at?: unknown; delivery?: unknown };
  return (
    typeof e.id === "string" &&
    typeof e.text === "string" &&
    typeof e.at === "number" &&
    (e.delivery === "unsent" || e.delivery === "uncertain")
  );
}
