import { describe, expect, test } from "bun:test";
import {
  createSendOutbox,
  deliveredOtids,
  type HeldSend,
  holdableSend,
  OUTBOX_MAX_ENTRIES,
  OUTBOX_TTL_MS,
  outboxKey,
} from "./send-outbox.ts";

/**
 * The hold that LET-42 added: a message whose delivery is unknown has to outlive the reload that used to
 * erase it, and must not outlive the proof that it arrived. `sessionStorage` is faked by a Map, because
 * what is being tested is the content of the key, not a browser's quota.
 */
class FakeStorage {
  readonly map = new Map<string, string>();
  /** Throwing storage is a real case: private mode, or a full quota. */
  constructor(private readonly broken = false) {}
  getItem(key: string): string | null {
    if (this.broken) throw new Error("SecurityError");
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.broken) throw new Error("QuotaExceededError");
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    if (this.broken) throw new Error("SecurityError");
    this.map.delete(key);
  }
}

const held = (id: string, at: number, delivery: HeldSend["delivery"] = "uncertain"): HeldSend => ({
  id,
  text: `text of ${id}`,
  at,
  delivery,
});

function outbox(storage = new FakeStorage()) {
  return createSendOutbox(storage, "agent-1", "conv-1");
}

const t0 = 1_800_000_000_000;

describe("holdableSend — what may be held", () => {
  const send = { id: "web-1", text: "the text", raw: "the text", responseFormat: null };

  test("a plain text send is held as itself", () => {
    expect(holdableSend(send, 1234, "uncertain")).toEqual({
      id: "web-1",
      text: "the text",
      at: 1234,
      delivery: "uncertain",
    });
  });

  test("an attachment send is not held, because its payload is not its text", () => {
    // The regression this closes: `String(raw)` of the content parts read "[object Object]", was held,
    // and came back painted as the message after a reload.
    const parts = [
      { type: "text", text: "the text" },
      { type: "image", source: { data: "AAA" } },
    ];
    expect(holdableSend({ ...send, raw: parts }, 1, "uncertain")).toBeNull();
  });

  test("a structured send is not held, because its format would be lost", () => {
    expect(holdableSend({ ...send, responseFormat: { name: "x" } }, 1, "unsent")).toBeNull();
  });

  test("a refusal is not held — the fix there is the person's own edit", () => {
    expect(holdableSend(send, 1, "refused")).toBeNull();
  });

  test("an empty text is nothing to hold", () => {
    expect(holdableSend({ ...send, text: "" }, 1, "unsent")).toBeNull();
  });
});

describe("the send outbox", () => {
  test("a held message survives a reload and is restored once", () => {
    const storage = new FakeStorage();
    const before = outbox(storage);
    before.hold(held("web-1", t0));
    before.hold(held("web-2", t0 + 10, "unsent"));

    // A reload is a new outbox over the same storage: the hold is the storage, not this object.
    const after = outbox(storage);
    expect(after.list(t0 + 1000).map((e) => [e.id, e.delivery])).toEqual([
      ["web-1", "uncertain"],
      ["web-2", "unsent"],
    ]);
    // Holding the same message again does not double it — one message, one row.
    after.hold(held("web-1", t0 + 5));
    expect(outbox(storage).list(t0 + 1000)).toHaveLength(2);
    // And answering it forgets it for good.
    after.forget("web-2");
    expect(
      outbox(storage)
        .list(t0 + 1000)
        .map((e) => e.id),
    ).toEqual(["web-1"]);
  });

  test("history carrying the otid forgets the hold", () => {
    const storage = new FakeStorage();
    const box = createSendOutbox(storage, "agent-1", "conv-1");
    box.hold(held("web-1", t0));
    box.hold(held("web-2", t0 + 1));
    // Probe P1: the store's record names our id in `otid` and has no `client_message_id` field, and only
    // user records count — an assistant echo of the same text proves nothing.
    const records = [
      { role: "user", otid: "web-1" },
      { role: "assistant", otid: "web-2" },
      { role: "user" },
      null,
    ];
    expect([...deliveredOtids(records)]).toEqual(["web-1"]);
    expect(box.reconcile(deliveredOtids(records), t0 + 1000).map((e) => e.id)).toEqual(["web-2"]);
    // Reconciled away, not just hidden: the next read sees the smaller hold too.
    expect(
      outbox(storage)
        .list(t0 + 1000)
        .map((e) => e.id),
    ).toEqual(["web-2"]);
  });

  test("a day-old hold is dropped and a long list is capped", () => {
    const storage = new FakeStorage();
    const box = createSendOutbox(storage, "agent-1", "conv-1");
    for (let i = 0; i < OUTBOX_MAX_ENTRIES + 5; i += 1) box.hold(held(`web-${i}`, t0 + i));
    // Oldest out: the newest entries are the ones the operator could still mean.
    const listed = box.list(t0 + OUTBOX_MAX_ENTRIES + 4);
    expect(listed).toHaveLength(OUTBOX_MAX_ENTRIES);
    expect(listed.at(-1)!.id).toBe(`web-${OUTBOX_MAX_ENTRIES + 4}`);
    expect(listed[0]!.id).toBe("web-5");
    // A hold from yesterday is not news, whatever else is true about it.
    expect(box.list(t0 + OUTBOX_TTL_MS + 60_000)).toEqual([]);
    expect(storage.map.has(outboxKey("agent-1", "conv-1"))).toBe(false);
  });

  test("a conversation's hold belongs to that conversation alone", () => {
    const storage = new FakeStorage();
    createSendOutbox(storage, "agent-1", "conv-1").hold(held("web-1", t0));
    expect(createSendOutbox(storage, "agent-1", "conv-2").list(t0)).toEqual([]);
    expect(createSendOutbox(storage, "agent-2", "conv-1").list(t0)).toEqual([]);
  });

  test("storage that throws costs the reload-survival and nothing else", () => {
    const box = outbox(new FakeStorage(true));
    box.hold(held("web-1", t0));
    expect(box.list(t0)).toEqual([]);
    expect(() => box.forget("web-1")).not.toThrow();
    expect(box.reconcile(new Set(["web-1"]), t0)).toEqual([]);
  });

  test("a hold written by anything else is not evidence", () => {
    const storage = new FakeStorage();
    storage.map.set(outboxKey("agent-1", "conv-1"), "{not json");
    expect(outbox(storage).list(t0)).toEqual([]);
    storage.map.set(
      outboxKey("agent-1", "conv-1"),
      JSON.stringify([
        { id: "x" },
        { id: "y", text: "t", at: t0, delivery: "refused" },
        held("ok", t0),
      ]),
    );
    // A `refused` row is the person's own edit to make, so it is never held and never restored.
    expect(
      outbox(storage)
        .list(t0)
        .map((e) => e.id),
    ).toEqual(["ok"]);
  });
});
