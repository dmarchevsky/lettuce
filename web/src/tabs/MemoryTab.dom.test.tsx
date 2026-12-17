/**
 * A memory row says a size, or it says nothing.
 *
 * The listing used to hand whatever it was given to `formatChars`, so an entry that
 * arrived without a `size` rendered "NaNk chars". Upstream always sends one today
 * (`letta-code src/websocket/listener/commands/memory.ts` sets it from `statSync` or
 * `body.length`), so this is a guard on a frame the client reads untyped — and the
 * test is what keeps the guard honest: the row is rendered from a listing, and the
 * only shapes allowed are "a number" and "not there".
 */
import { expect, test } from "bun:test";
import type { SessionApi } from "../state/use-session.ts";
import { mount, settle } from "../test/harness.tsx";
import { MemoryTab } from "./MemoryTab.tsx";

function sessionWith(entries: Record<string, unknown>[]): SessionApi {
  return {
    ready: true,
    request: async () => ({ entries, success: true, memfs_enabled: true }),
    onFrame: () => () => {},
  } as unknown as SessionApi;
}

test("a row whose entry carries no size shows no size", async () => {
  const handle = await mount(
    <MemoryTab
      session={sessionWith([
        {
          relative_path: "notes.md",
          is_system: false,
          description: null,
          content: "x".repeat(343),
          size: 343,
        },
        { relative_path: "unlisted.md", is_system: false, description: null, content: "" },
      ])}
      agentId="agent-01"
    />,
  );
  await settle();

  const sizes = handle.all(".memory-size");
  expect(sizes.length).toBe(1);
  expect(sizes[0]?.textContent).toContain("343 chars");
  // The whole pane, because the old failure was a number-shaped nothing anywhere a
  // listing was rendered: tree, match list, or the row's own line.
  expect(handle.el.textContent).not.toContain("NaN");
});

// ── Dream (memory consolidation) ─────────────────────────────────────────
// The pane's two BFF-backed verbs. The session stub answers every socket
// command the launch path sends; the fetch stub is the `/api/agents/...` wire.

interface Recorder {
  launch?: Record<string, unknown>;
  create?: Record<string, unknown>;
}

function dreamSession(recorder: Recorder): SessionApi {
  return {
    ready: true,
    request: async (type: string, payload?: Record<string, unknown>) => {
      if (type === "list_memory") {
        return {
          entries: [
            {
              relative_path: "MEMORY.md",
              is_system: true,
              description: null,
              content: "# index",
              size: 6,
            },
          ],
          success: true,
          memfs_enabled: true,
        };
      }
      if (type === "conversation_create") {
        // The app's shape: the id rides inside `body`. Flat, upstream never
        // answers — the stub refuses it so the launch test stays load-bearing.
        recorder.create = { ...(payload ?? {}) };
        const body = (payload as { body?: { agent_id?: string } } | undefined)?.body;
        return body?.agent_id ? { conversation: { id: "local-conv-9" } } : {};
      }
      if (type === "conversation_update") {
        // Same policing as create: the app's shape carries no top-level agent_id.
        if ((payload as { agent_id?: string } | undefined)?.agent_id) return { success: false };
        const body = (payload as { body?: { summary?: string } } | undefined)?.body;
        return body?.summary ? { success: true } : {};
      }
      if (type === "launch_subagent") {
        recorder.launch = { ...(payload ?? {}) };
        return { success: true };
      }
      return { success: true };
    },
    onFrame: () => () => {},
  } as unknown as SessionApi;
}

function stubFetch(handler: (url: string, init?: RequestInit) => unknown) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = handler(String(input), init);
    if (body === undefined || body === null) return new Response("", { status: 404 });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof globalThis.fetch;
  return () => {
    globalThis.fetch = original;
  };
}

test("offers Run dream when memory is enabled", async () => {
  const recorder: Recorder = {};
  const restore = stubFetch((url, init) => {
    if (url.endsWith("/api/agents/agent-01/dream") && init?.method !== "POST") {
      return {
        state: "completed",
        outcome: { conversations: 3, filesCommitted: 2, at: null, carrier: "manual" },
        schedule: "off",
      };
    }
    if (url.endsWith("/dream/run")) {
      return {
        scriptPath: "/var/lettuce/task-logs/dream/agent-01/run.sh",
        prompt: "run it",
        description: "Lettuce dream — Ada",
      };
    }
    return null;
  });
  try {
    const handle = await mount(<MemoryTab session={dreamSession(recorder)} agentId="agent-01" />);
    await settle();
    expect(handle.byText("Run dream")).not.toBeNull();
    expect(handle.byText("Auto dream")).not.toBeNull();
    // The completed outcome line, in the words the plan's look step reads.
    expect(handle.el.textContent).toContain("read 3 conversations, rewrote 2 memory files");
    expect(handle.el.textContent).toContain("log is under Runs");

    await settle(() => handle.button("Run dream")?.click());
    await settle();
    await settle();
    const launch = recorder.launch as { args?: { description?: string } } | undefined;
    expect(launch?.args?.description).toBe("Lettuce dream — Ada");
    // The command shape the running app needs: the agent id inside `body`.
    const create = recorder.create as { body?: { agent_id?: string } } | undefined;
    expect(create?.body?.agent_id).toBe("agent-01");
    expect(handle.el.textContent).toContain("Dream running");
    // R4 in the UI's own shape: while a run is active the verb is not offered.
    expect(handle.button("Run dream")).toBeNull();
  } finally {
    restore();
  }
});

test("hides the dream actions when memory is off", async () => {
  const restore = stubFetch(() => undefined);
  try {
    const session = {
      ready: true,
      request: async (type: string) =>
        type === "list_memory"
          ? { entries: [], success: true, memfs_enabled: false }
          : { success: true },
      onFrame: () => () => {},
    } as unknown as SessionApi;
    const handle = await mount(<MemoryTab session={session} agentId="agent-01" />);
    await settle();
    expect(handle.byText("Run dream")).toBeNull();
    expect(handle.byText("Auto dream")).toBeNull();
  } finally {
    restore();
  }
});

test("Auto dream sheet shows and applies the current mode", async () => {
  const posted: string[] = [];
  let schedule = "weekly";
  const restore = stubFetch((url, init) => {
    if (url.endsWith("/api/agents/agent-01/dream") && init?.method !== "POST") {
      return { state: "idle", schedule };
    }
    if (url.endsWith("/dream/schedule")) {
      schedule = String((JSON.parse(String(init?.body)) as { mode: string }).mode);
      posted.push(schedule);
      return { ok: true, schedule };
    }
    return null;
  });
  try {
    const handle = await mount(<MemoryTab session={dreamSession({})} agentId="agent-01" />);
    await settle();
    // The bar names the live schedule, so the state is visible without opening anything.
    expect(handle.byText("Auto: Weekly")).not.toBeNull();
    await settle(() => handle.button("Auto: Weekly")?.click());
    await settle();
    const weeklyRow = handle.byText("Mondays 04:00, as a task under Tasks");
    expect(weeklyRow).not.toBeNull();
    expect(weeklyRow?.closest("button")?.getAttribute("aria-current")).toBe("true");
    const offRow = handle.byText("Never consolidate on a schedule");
    await settle(() => offRow?.closest("button")?.click());
    await settle();
    await settle();
    expect(posted).toEqual(["off"]);
    expect(handle.byText("Auto dream")).not.toBeNull();
  } finally {
    restore();
  }
});

test("a failed dream puts its reason on the status line", async () => {
  const restore = stubFetch((url, init) => {
    if (url.endsWith("/api/agents/agent-01/dream") && init?.method !== "POST") {
      return {
        state: "failed",
        outcome: {
          conversations: 0,
          filesCommitted: 0,
          at: null,
          carrier: "manual",
          error: "letta dream failed: out of context",
        },
        schedule: "off",
      };
    }
    return undefined;
  });
  try {
    const handle = await mount(<MemoryTab session={dreamSession({})} agentId="agent-01" />);
    await settle();
    expect(handle.el.textContent).toContain("Dream failed — letta dream failed: out of context");
  } finally {
    restore();
  }
});
