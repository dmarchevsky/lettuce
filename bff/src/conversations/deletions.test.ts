import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConversationDeletions,
  conversationDirName,
  deletedConversationRefusal,
  isMarkerDirName,
} from "./deletions.ts";

/**
 * Deleting a conversation is two halves the app-server cannot do for us (it has no delete verb,
 * and upstream refused one), and every sharp edge is in the bookkeeping: the marker name has to be
 * the name the store will look for, a record that outlives its removal hides a *reused* id, and a
 * delete that quietly never happened is worse than an error. These pin those down.
 */

/**
 * `base64url("conversation:<id>")` — upstream's `encodePathSegment` × `conversationKey`
 * (`letta-code/src/swe/db/local-store.ts:222` at the pin in `VERSION`). Written out by hand on
 * purpose: deriving the expectation from the same code would prove nothing about the spelling.
 */
const UPSTREAM_DIRS: Record<string, string> = {
  "local-conv-1": "Y29udmVyc2F0aW9uOmxvY2FsLWNvbnYtMQ",
  "local-conv-2": "Y29udmVyc2F0aW9uOmxvY2FsLWNvbnYtMg",
  "local-conv-10": "Y29udmVyc2F0aW9uOmxvY2FsLWNvbnYtMTA",
};

const DELETED = "local-conv-2";
const AGENT = "agent-1";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "lettuce-deletions-"));
  const queue = join(root, "purge-queue");
  mkdirSync(queue, { recursive: true });
  const recordFile = join(root, "deleted-conversations.json");
  const logs: string[] = [];
  const make = () =>
    new ConversationDeletions({ recordFile, queueDir: queue, log: (m) => logs.push(m) });
  return { root, queue, logs, make, deletions: make() };
}

const markers = (queue: string) => readdirSync(queue).filter((n) => n.endsWith(".req"));
const markerPath = (queue: string, id: string) => join(queue, `${conversationDirName(id)}.req`);
const receiptPath = (queue: string, id: string) => join(queue, `${conversationDirName(id)}.done`);

/** What the app-server's start-up step leaves behind when it drains a marker. */
function drainMarker(queue: string, id: string): void {
  rmSync(markerPath(queue, id), { force: true });
  writeFileSync(receiptPath(queue, id), "");
}

describe("the marker name", () => {
  test("is the store's own directory spelling", () => {
    for (const [id, dir] of Object.entries(UPSTREAM_DIRS)) {
      expect(conversationDirName(id)).toBe(dir);
    }
  });

  test("is a name the start-up step will act on", () => {
    for (const dir of Object.values(UPSTREAM_DIRS)) expect(isMarkerDirName(dir)).toBe(true);
    expect(isMarkerDirName("../etc/passwd")).toBe(false);
    expect(isMarkerDirName("a/b")).toBe(false);
  });
});

describe("request()", () => {
  test("records the conversation and queues exactly one marker named for it", () => {
    const { queue, deletions } = setup();
    expect(deletions.request("agent-1", "local-conv-2").ok).toBe(true);
    expect(deletions.ids()).toEqual(["local-conv-2"]);
    expect(markers(queue)).toEqual([`${UPSTREAM_DIRS["local-conv-2"]}.req`]);
  });

  test("asking twice is the same ask", () => {
    const { queue, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    deletions.request("agent-1", "local-conv-2");
    expect(deletions.ids()).toEqual(["local-conv-2"]);
    expect(markers(queue)).toHaveLength(1);
  });

  test("default, an empty id and a path-shaped id are refused", () => {
    const { queue, deletions } = setup();
    const bad = [
      "default",
      "",
      ".",
      "..",
      "../..",
      "a/b",
      "a\\b",
      "conv with space",
      "x".repeat(200),
    ];
    for (const id of bad) {
      const result = deletions.request("agent-1", id);
      expect([id, result.ok]).toEqual([id, false]);
      if (!result.ok) expect([id, result.status]).toEqual([id, 400]);
    }
    expect(deletions.ids()).toEqual([]);
    expect(markers(queue)).toEqual([]);
  });

  test("an id whose marker name would not fit the removal step is refused at the ask", () => {
    const { queue, deletions } = setup();
    // base64url("conversation:" + id) passes the removal step's 171-character name cap once the
    // id is ~118 characters, and the charset allows up to 128 — so such an id is charset-valid and
    // must fail at the ask, not sit in the queue undrainable forever.
    const tooLong = "c".repeat(128);
    const result = deletions.request(AGENT, tooLong);
    expect(result.ok).toBe(false);
    expect(deletions.ids()).toEqual([]);
    expect(markers(queue)).toEqual([]);
    // And one that fits, comfortably.
    expect(deletions.request(AGENT, "c".repeat(60)).ok).toBe(true);
  });

  test("a conversation the app-server reports as responding is refused", () => {
    const root = mkdtempSync(join(tmpdir(), "lettuce-deletions-busy-"));
    const queue = join(root, "purge-queue");
    mkdirSync(queue, { recursive: true });
    const busy = new Set([`${DELETED}`]);
    const deletions = new ConversationDeletions({
      recordFile: join(root, "deleted.json"),
      queueDir: queue,
      isResponding: (_agent, conversationId) => busy.has(conversationId),
      log: () => {},
    });
    const result = deletions.request(AGENT, DELETED);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(409);
      // The sentence the sheet shows: it names what is happening and what to do, not a code.
      expect(result.message).toContain("is responding");
    }
    // Refused means untouched: no record, no marker.
    expect(deletions.ids()).toEqual([]);
    expect(markers(queue)).toEqual([]);
    // And when the answer finishes, the same ask goes through.
    busy.clear();
    expect(deletions.request(AGENT, DELETED).ok).toBe(true);
  });

  test("reports failure and keeps nothing behind when the queue cannot be written", () => {
    const root = mkdtempSync(join(tmpdir(), "lettuce-deletions-ro-"));
    // A file where the queue directory belongs: what a missing compose mount looks like.
    writeFileSync(join(root, "purge-queue"), "");
    const logs: string[] = [];
    const deletions = new ConversationDeletions({
      recordFile: join(root, "deleted.json"),
      queueDir: join(root, "purge-queue"),
      log: (m) => logs.push(m),
    });
    const result = deletions.request("agent-1", "local-conv-2");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(500);
    // Nothing is left hidden: a conversation every device has forgotten, with bytes nothing will
    // ever remove, is the failure this module exists to avoid.
    expect(deletions.ids()).toEqual([]);
    expect(logs.join("\n")).toContain("could not queue");
  });

  test("survives a restart, on disk where every device reads it", () => {
    const { deletions, make } = setup();
    deletions.request("agent-1", "local-conv-2");
    const second = make();
    expect(second.ids()).toEqual(["local-conv-2"]);
    expect(second.record("local-conv-2")?.agentId).toBe("agent-1");
  });

  test("requeues a record whose marker never landed — the removal was interrupted", () => {
    const { queue, make, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    rmSync(markerPath(queue, "local-conv-2"));
    expect(make().pendingCount()).toBe(1);
    expect(existsSync(markerPath(queue, "local-conv-2"))).toBe(true);
    expect(deletions.pendingCount()).toBe(1);
  });
});

describe("retiring a record (conversation ids get reused)", () => {
  test("a record retires when the conversation is gone, and never hides a reused id", () => {
    const { queue, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    // The store restarted while the marker still waits: retiring now would hide a conversation
    // whose transcript is still on disk and will reappear at the next start.
    expect(deletions.retireIfGone("agent-1", ["local-conv-1"])).toEqual([]);
    expect(deletions.ids()).toEqual(["local-conv-2"]);
    // Another agent's list says nothing about ours.
    rmSync(markerPath(queue, "local-conv-2"));
    expect(deletions.retireIfGone("agent-2", ["local-conv-1"])).toEqual([]);
    // Both proofs, and the id comes back into circulation.
    expect(deletions.retireIfGone("agent-1", ["local-conv-1"])).toEqual(["local-conv-2"]);
    expect(deletions.ids()).toEqual([]);
  });

  test("still-listed means still-hiding: the marker is gone but the store has not restarted", () => {
    const { queue, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    rmSync(markerPath(queue, "local-conv-2"));
    expect(deletions.retireIfGone("agent-1", ["local-conv-1", "local-conv-2"])).toEqual([]);
    expect(deletions.ids()).toEqual(["local-conv-2"]);
  });

  test("a conversation created into a recorded id wins — hiding a live one is the one failure", () => {
    const { deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    expect(deletions.retireIfReused("local-conv-2")).toBe(true);
    expect(deletions.ids()).toEqual([]);
    expect(deletions.retireIfReused("local-conv-9")).toBe(false);
  });
});

describe("a completion receipt retires the record", () => {
  test("the record retires at the next BFF start and its receipt is consumed", () => {
    const { queue, make, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    drainMarker(queue, "local-conv-2"); // the app-server started: transcript gone, receipt left
    const afterRestart = make();
    expect(afterRestart.ids()).toEqual([]);
    expect(afterRestart.pendingCount()).toBe(0);
    expect(markers(queue)).toEqual([]); // nothing may wait for a later start to remove
    expect(existsSync(receiptPath(queue, "local-conv-2"))).toBe(false); // and the receipt is consumed
    // A frame naming the old id is no longer narrowed: nothing hides it any more.
    const raw = { type: "conversation_list_response", conversations: [{ id: DELETED }] };
    expect(afterRestart.filterListFrame(raw)).toBe(raw);
  });

  test("an interrupted ask is still queued again when no receipt exists", () => {
    // The other side of the receipt: its absence still means "the ask died before the queue
    // saw it", and the delete must land late rather than never.
    const { queue, make, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    rmSync(markerPath(queue, "local-conv-2"));
    const afterRestart = make();
    expect(afterRestart.pendingCount()).toBe(1);
    expect(existsSync(markerPath(queue, "local-conv-2"))).toBe(true);
    expect(deletions.ids()).toEqual([DELETED]);
  });

  test("a leftover receipt for an unknown id is swept away", () => {
    const { queue, make } = setup();
    // A receipt can outlive its record — boot-order races, or retirement on the no-marker
    // proof. Left in place it would retire a NEW record for the recycled id without the new
    // removal ever running. The same holds for a marker orphaned by #268's damage on a build
    // that predates receipts: it is primed to erase a live conversation at the next start.
    drainMarker(queue, "local-conv-2");
    writeFileSync(markerPath(queue, "local-conv-10"), "");
    writeFileSync(join(queue, "not-a-conversation-id.done"), "");
    const afterRestart = make();
    expect(afterRestart.ids()).toEqual([]);
    expect(existsSync(receiptPath(queue, "local-conv-2"))).toBe(false);
    expect(existsSync(markerPath(queue, "local-conv-10"))).toBe(false);
    // A name that decodes to no conversation is left for a person to see, like the entrypoint's.
    expect(existsSync(join(queue, "not-a-conversation-id.done"))).toBe(true);
    rmSync(join(queue, "not-a-conversation-id.done"));
  });

  test("a reused id clears the receipt a boot race left behind", () => {
    // The app-server may drain its queue while this BFF process is already running and still
    // holding the record. A receipt surviving the reuse would retire a future record for the
    // recycled id before its own removal ever ran.
    const { queue, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    drainMarker(queue, "local-conv-2"); // drained while the BFF stayed up
    expect(deletions.retireIfReused("local-conv-2")).toBe(true);
    expect(deletions.ids()).toEqual([]);
    expect(markers(queue)).toEqual([]);
    expect(existsSync(receiptPath(queue, "local-conv-2"))).toBe(false);
  });
});

describe("a drained marker is not queued again for the next owner of the id", () => {
  // Verbatim from GitHub #268 (LET-64): the erasure of a newer conversation wearing a recycled
  // id after two restarts. Red on main before the fix; this is the regression proof.
  test("a conversation that reuses a deleted id survives the next start", () => {
    const { queue, make, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    rmSync(markerPath(queue, "local-conv-2")); // the app-server starts: removes it, drains the marker
    const afterRestart = make(); // the BFF starts
    expect(afterRestart.retireIfReused("local-conv-2")).toBe(true); // a new conversation gets the id
    expect(markers(queue)).toEqual([]); // nothing may be left for the next start to remove
  });
});

describe("a scheduled conversation wears a recycled id", () => {
  // The issue's second case: a cron creates its conversation inside the app-server
  // (`resolveCronFireConversationId`), so no `conversation_create_response` ever reaches the
  // BFF and `retireIfReused` never fires. The receipt plus a listed id is the only signal, and
  // the widened `retireIfGone` is what acts on it.
  test("a receipt plus a listed id retires the record and leaves the queue empty", () => {
    const { queue, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    drainMarker(queue, "local-conv-2"); // the start-up step ran; meanwhile the cron reused the id
    // The store lists the id again — its new owner — and the old record must not hide it.
    expect(deletions.retireIfGone("agent-1", ["local-conv-1", "local-conv-2"])).toEqual([
      "local-conv-2",
    ]);
    expect(deletions.ids()).toEqual([]);
    expect(markers(queue)).toEqual([]);
    expect(existsSync(receiptPath(queue, "local-conv-2"))).toBe(false);
    const raw = { type: "conversation_list_response", conversations: [{ id: DELETED }] };
    expect(deletions.filterListFrame(raw)).toBe(raw);
  });

  test("a still-queued marker still means the store has not restarted", () => {
    // The wide clause must not fire while the removal is still pending: the old transcript is
    // on disk and its directory may not be reused yet.
    const { deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    expect(deletions.retireIfGone("agent-1", ["local-conv-1", "local-conv-2"])).toEqual([]);
    expect(deletions.ids()).toEqual([DELETED]);
  });
});

describe("narrowing a list answer", () => {
  test("copies rather than touches the frame the app-server's own reader is holding", () => {
    const { make } = setup();
    const deletions = make();
    deletions.request(AGENT, DELETED);
    const raw = {
      type: "conversation_list_response",
      conversations: [
        { id: DELETED, agent_id: AGENT },
        { id: "local-conv-1", agent_id: AGENT },
      ],
    };
    const narrowed = deletions.filterListFrame(raw);
    expect(narrowed).not.toBe(raw);
    expect(narrowed.conversations.map((c) => c.id)).toEqual(["local-conv-1"]);
    // The scope sweep walks this same response to decide whether there is an older page: a frame
    // narrowed in place would end that walk early and silently un-subscribe live conversations.
    expect(raw.conversations.map((c) => c.id)).toEqual([DELETED, "local-conv-1"]);
  });

  test("is not a copy when there is nothing to take out", () => {
    const { root } = setup();
    const empty = new ConversationDeletions({
      recordFile: join(root, "nothing-recorded.json"),
      queueDir: join(root, "purge-queue"),
      log: () => {},
    });
    const raw = { type: "conversation_list_response", conversations: [{ id: "local-conv-1" }] };
    expect(empty.filterListFrame(raw)).toBe(raw);
  });
});

describe("the frame router's refusal", () => {
  test("nothing a browser sends is addressed to a deleted conversation", () => {
    const { deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    for (const command of [
      { type: "conversation_update", conversation_id: DELETED },
      { type: "conversation_messages_list", conversation_id: DELETED },
      // The envelope shape is what a turn actually uses.
      { type: "input", runtime: { agent_id: AGENT, conversation_id: DELETED } },
      { type: "abort_message", runtime: { agent_id: AGENT, conversation_id: DELETED } },
    ]) {
      expect(deletedConversationRefusal(command, deletions)).toContain("was deleted");
    }
    expect(deletedConversationRefusal({ type: "agent_list" }, deletions)).toBeNull();
    expect(
      deletedConversationRefusal(
        { type: "input", runtime: { agent_id: AGENT, conversation_id: "local-conv-1" } },
        deletions,
      ),
    ).toBeNull();
  });
});
