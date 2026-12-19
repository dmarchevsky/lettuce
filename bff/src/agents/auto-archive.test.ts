import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentAutoArchiveStore,
  type AutoArchiveConversation,
  listAgentConversations,
  parseAutoArchiveSetting,
  selectAutoArchiveArchivals,
} from "./auto-archive.ts";

const fileIn = () => join(mkdtempSync(join(tmpdir(), "auto-archive-")), "agent-auto-archive.json");

describe("parseAutoArchiveSetting", () => {
  test("accepts whole numbers in range or null, and rejects the rest", () => {
    expect(parseAutoArchiveSetting({ days: 10, keepOpen: 20 })).toEqual({ days: 10, keepOpen: 20 });
    expect(parseAutoArchiveSetting({ days: null, keepOpen: null })).toEqual({
      days: null,
      keepOpen: null,
    });
    expect(parseAutoArchiveSetting({ days: 10 })).toEqual({ days: 10, keepOpen: null });
    for (const bad of [
      null,
      [],
      "days",
      { days: 0 },
      { days: 366 },
      { days: 1.5 },
      { days: "10" },
      { keepOpen: 0 },
      { keepOpen: 1000 },
      { keepOpen: 1.5 },
      { days: 10, keepOpen: "20" },
    ]) {
      expect(parseAutoArchiveSetting(bad)).toBeUndefined();
    }
  });
});

describe("AgentAutoArchiveStore", () => {
  test("round-trips a config and drops junk lines", async () => {
    const file = fileIn();
    writeFileSync(
      file,
      JSON.stringify({
        "agent-both": { days: 10, keepOpen: 20 },
        "agent-count": { keepOpen: 3 },
        "agent-junk": { days: "ten" },
        "agent-empty": {},
        "agent-string": "not-an-object",
        "agent-out-of-range": { days: 999 },
        "not an agent id": { days: 5 },
      }),
    );
    const store = new AgentAutoArchiveStore(file, () => {});
    expect(store.get("agent-both")).toEqual({ days: 10, keepOpen: 20 });
    expect(store.get("agent-count")).toEqual({ keepOpen: 3 });
    // No valid number (or no agent id) means the line said nothing: off.
    expect(store.get("agent-junk")).toBeNull();
    expect(store.get("agent-empty")).toBeNull();
    expect(store.get("agent-string")).toBeNull();
    expect(store.get("agent-out-of-range")).toBeNull();
    expect(store.get("not an agent id")).toBeNull();
    expect(store.all()).toEqual([
      { agentId: "agent-both", rule: { days: 10, keepOpen: 20 } },
      { agentId: "agent-count", rule: { keepOpen: 3 } },
    ]);

    expect(store.set("agent-both", { days: 10, keepOpen: null })).toBe(true);
    expect(store.set("agent-both", { days: 10, keepOpen: null })).toBe(false);
    expect(store.set("agent-count", { days: null, keepOpen: null })).toBe(true);
    expect(store.set("agent-count", { days: null, keepOpen: null })).toBe(false);
    await store.drain();
    // Only configured agents are written; the junk lines never come back.
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ "agent-both": { days: 10 } });
    const reloaded = new AgentAutoArchiveStore(file, () => {});
    expect(reloaded.get("agent-both")).toEqual({ days: 10 });
    expect(reloaded.get("agent-count")).toBeNull();
  });

  test("refuses a junk agent id", () => {
    const store = new AgentAutoArchiveStore(fileIn(), () => {});
    expect(() => store.set("not an agent id", { days: 1, keepOpen: null })).toThrow();
  });
});

const NOW = Date.parse("2026-01-31T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

/** One open conversation that last heard from `daysAgo` days before NOW. */
const conv = (id: string, daysAgo: number): AutoArchiveConversation => ({
  id,
  last_message_at: new Date(NOW - daysAgo * DAY).toISOString(),
});

const NO_BUSY: ReadonlySet<string> = new Set();

describe("selectAutoArchiveArchivals", () => {
  test("trims the excess oldest-first down to the keep-open count", () => {
    // Both rules: the six past 10 days are the only candidates, and the
    // keep-open count is the floor — the sweep trims the excess above it and
    // stops, so five stay open: the recent two and the three newest old ones.
    const open = [
      conv("old-6", 60),
      conv("old-5", 40),
      conv("old-4", 30),
      conv("old-3", 20),
      conv("old-2", 15),
      conv("old-1", 11),
      conv("new-2", 2),
      conv("new-1", 1),
    ];
    expect(
      selectAutoArchiveArchivals(open, { days: 10, keepOpen: 5 }, NO_BUSY, NOW).sort(),
    ).toEqual(["old-4", "old-5", "old-6"]);
  });

  test("archives nothing when the excess is all recent", () => {
    // Over the keep-open count, but nothing is past the age rule, so the
    // keep-open rule's eligible set (past-age ones only, here) is empty.
    const open = [conv("new-7", 6), conv("new-6", 5), conv("new-5", 4), conv("new-4", 3)];
    expect(selectAutoArchiveArchivals(open, { days: 10, keepOpen: 2 }, NO_BUSY, NOW)).toEqual([]);
  });

  test("count alone trims any excess oldest-first", () => {
    const open = [
      conv("c7", 30),
      conv("c6", 20),
      conv("c5", 10),
      conv("c4", 5),
      conv("c3", 4),
      conv("c2", 3),
      conv("c1", 1),
    ];
    // No age rule: a cap means a quiet recent one may still go.
    expect(selectAutoArchiveArchivals(open, { keepOpen: 5 }, NO_BUSY, NOW).sort()).toEqual([
      "c6",
      "c7",
    ]);
  });

  test("age alone archives everything past it", () => {
    const open = [conv("old-3", 40), conv("old-2", 31), conv("old-1", 10.5), conv("new-1", 2)];
    expect(selectAutoArchiveArchivals(open, { days: 10 }, NO_BUSY, NOW).sort()).toEqual([
      "old-1",
      "old-2",
      "old-3",
    ]);
  });

  test("skips a conversation with a turn in progress", () => {
    const open = [
      conv("c7", 30),
      conv("c6-busy", 25),
      conv("c5", 20),
      conv("c4", 5),
      conv("c3", 4),
      conv("c2", 3),
      conv("c1", 1),
    ];
    // Busy c6 stays open and counts toward the floor, so only c7 and c5 go.
    expect(
      selectAutoArchiveArchivals(open, { keepOpen: 5 }, new Set(["c6-busy"]), NOW).sort(),
    ).toEqual(["c5", "c7"]);
  });

  test("already-archived rows are left alone and a missing time is the oldest", () => {
    const open: AutoArchiveConversation[] = [
      { id: "no-time", last_message_at: null, updated_at: "junk", created_at: "also junk" },
      { id: "archived-old", archived: true, last_message_at: conv("x", 90).last_message_at },
      conv("recent", 1),
    ];
    expect(selectAutoArchiveArchivals(open, { days: 10 }, NO_BUSY, NOW)).toEqual(["no-time"]);
    expect(selectAutoArchiveArchivals(open, { keepOpen: 1 }, NO_BUSY, NOW)).toEqual(["no-time"]);
  });
});

describe("listAgentConversations", () => {
  /** A fake upstream answering `conversation_list` with fixed pages, counting calls. */
  const fakePages = (pages: unknown[][]) => {
    const calls: { after?: string }[] = [];
    const upstream = {
      isReady: () => true,
      request: async (command: Record<string, unknown>) => {
        const query = command.query as { after?: string };
        calls.push({ after: query.after });
        const page = pages[calls.length - 1] ?? [];
        return { success: true, conversations: page };
      },
    };
    return { upstream, calls };
  };
  // A full first page (the module's LIST_LIMIT = 500 rows) forces a second
  // request; anything shorter ends the walk.
  const fullPage = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${i}` }));

  test("walks pages with the after cursor and keeps every row", async () => {
    const { upstream, calls } = fakePages([fullPage("a", 500), fullPage("b", 5)]);
    const rows = await listAgentConversations(upstream, "agent-x", () => {});
    expect(rows?.length).toBe(505);
    expect(calls.map((c) => c.after)).toEqual([undefined, "a-499"]);
  });

  test("takes a row once when a mid-walk message moves the cursor", async () => {
    // Upstream re-sorts on every call: the cursor conversation got a message
    // and its row repeats on the next page. A duplicate counted twice would
    // let the sweep archive below the keep-open floor.
    const { upstream } = fakePages([
      fullPage("a", 500),
      [...fullPage("a", 500).slice(499), ...fullPage("b", 3)],
    ]);
    const rows = await listAgentConversations(upstream, "agent-x", () => {});
    expect(rows?.length).toBe(503);
    expect(new Set(rows?.map((r) => r.id)).size).toBe(503);
  });

  test("stops when a page repeats everything already seen", async () => {
    // A stuck cursor must not spend the page budget on the same rows.
    const { upstream, calls } = fakePages([fullPage("a", 500), fullPage("a", 500)]);
    const rows = await listAgentConversations(upstream, "agent-x", () => {});
    expect(rows?.length).toBe(500);
    expect(calls.length).toBe(2);
  });

  test("a refused first page means nothing is known", async () => {
    const upstream = {
      isReady: () => true,
      request: async () => ({ success: false, error: "no" }),
    };
    expect(await listAgentConversations(upstream, "agent-x", () => {})).toBeNull();
  });
});
