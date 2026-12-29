import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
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
/** What the app-server container's start leaves behind: every removal done, every marker gone. */
const startAppServer = (queue: string) => {
  for (const marker of markers(queue)) rmSync(join(queue, marker));
};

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

  test("a removal already carried out is not queued again", () => {
    const { queue, make, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    startAppServer(queue);
    expect(make().ids()).toEqual([]);
    expect(markers(queue)).toEqual([]);
  });

  test("a removal still waiting stays recorded across a BFF restart", () => {
    const { queue, make, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    expect(make().ids()).toEqual(["local-conv-2"]);
    expect(markers(queue)).toHaveLength(1);
  });

  test("asking again re-dates a marker that is already there", () => {
    // The start-up step spares a conversation created after its marker, so an old marker for a
    // reused id must not make it spare the one a person has just deleted.
    const { queue, deletions } = setup();
    const path = markerPath(queue, "local-conv-2");
    writeFileSync(path, "");
    const old = new Date("2026-01-01T00:00:00Z");
    utimesSync(path, old, old);
    const before = Date.now();
    expect(deletions.request("agent-1", "local-conv-2").ok).toBe(true);
    expect(statSync(path).mtimeMs).toBeGreaterThanOrEqual(before - 1000);
  });
});

describe("retiring a record (conversation ids get reused)", () => {
  test("a record lives exactly as long as its marker", () => {
    const { queue, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    deletions.request("agent-1", "local-conv-3");
    expect(deletions.retireDrained()).toEqual([]);
    rmSync(markerPath(queue, "local-conv-2"));
    // Only the one that was carried out: the other's transcript is still on disk.
    expect(deletions.retireDrained()).toEqual(["local-conv-2"]);
    expect(deletions.ids()).toEqual(["local-conv-3"]);
  });

  test("a conversation that reuses a deleted id survives every later start", () => {
    const { queue, make, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    // Nothing tells the BFF that the id was handed out again: a scheduled task creates its
    // conversation inside the app-server, with no create response on this connection.
    for (let restart = 0; restart < 3; restart += 1) {
      startAppServer(queue);
      expect(make().has("local-conv-2")).toBe(false);
      expect(markers(queue)).toEqual([]);
    }
  });

  test("the reused id can itself be deleted", () => {
    const { queue, make, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    startAppServer(queue);
    const second = make();
    expect(second.request("agent-1", "local-conv-2").ok).toBe(true);
    expect(second.ids()).toEqual(["local-conv-2"]);
    expect(markers(queue)).toHaveLength(1);
  });
});

describe("what a missing marker does not prove", () => {
  test("a queue that cannot be read retires nothing", () => {
    // A compose mount that did not come up: the markers are still in the real queue, so dropping the
    // records would list conversations that the next app-server start then erases.
    const { root, queue, make, deletions } = setup();
    deletions.request("agent-1", "local-conv-2");
    renameSync(queue, join(root, "elsewhere"));
    const unmounted = make();
    expect(unmounted.ids()).toEqual(["local-conv-2"]);
    // Nor may asking for another deletion make an empty queue that reads as a drained one.
    expect(unmounted.request("agent-1", "local-conv-3").ok).toBe(false);
    expect(unmounted.retireDrained()).toEqual([]);
    expect(unmounted.ids()).toEqual(["local-conv-2"]);
    renameSync(join(root, "elsewhere"), queue);
    expect(make().ids()).toEqual(["local-conv-2"]);
  });

  test("a repeated delete that cannot be written leaves the first one standing", () => {
    // Whatever it answers, a marker still queued means the conversation stays hidden: listed again,
    // it would be written to and then erased at the next start.
    for (const readOnly of ["marker", "queue"] as const) {
      const { queue, deletions } = setup();
      deletions.request("agent-1", "local-conv-2");
      const path = readOnly === "marker" ? markerPath(queue, "local-conv-2") : queue;
      chmodSync(path, 0o500);
      deletions.request("agent-1", "local-conv-2");
      chmodSync(queue, 0o700);
      expect(markers(queue)).toHaveLength(1);
      expect(deletions.ids()).toEqual(["local-conv-2"]);
    }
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
