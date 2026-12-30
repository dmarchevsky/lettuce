import { describe, expect, test } from "bun:test";
import { type FallbackDeps, isHandleServed, ModelFallback } from "./fallback.ts";

interface Harness {
  fallback: ModelFallback;
  /** The `update_model` commands the pass sent, as `agent/conversation ← handle`. */
  moves: string[];
  /** Make the served mirror be this list, and feed the pass the way the BFF does. */
  serve: (models: Record<string, string[]>) => void;
  setDefault: (handle: string | null) => void;
  setBusy: (scopes: string[]) => void;
  setAgents: (agents: Record<string, unknown>[]) => void;
  failUpdates: (fail: boolean) => void;
  logs: string[];
}

function harness(start: { default?: string | null; busy?: string[] } = {}): Harness {
  let served = new Map<string, { id: string }[]>();
  let loaded = false;
  let currentDefault = start.default ?? null;
  let busy = new Set(start.busy ?? []);
  let agents: Record<string, unknown>[] = [{ id: "agent-1", model: "llm/alpha" }];
  let updatesFail = false;
  const moves: string[] = [];
  const logs: string[] = [];

  const deps: FallbackDeps = {
    defaults: { get: () => currentDefault },
    sight: { isLoaded: () => loaded, servedSnapshot: () => served },
    async request(command) {
      if (command.type === "agent_list") return { success: true, agents };
      if (command.type === "update_model") {
        const runtime = command.runtime as { agent_id: string; conversation_id: string };
        const payload = command.payload as { model_handle: string };
        if (updatesFail) return { success: false, error: "no such model" };
        moves.push(`${runtime.agent_id}/${runtime.conversation_id} ← ${payload.model_handle}`);
        return { success: true, model_handle: payload.model_handle };
      }
      return { success: true };
    },
    newRequestId: () => "test",
    busy: (agentId, conversationId) =>
      conversationId === undefined ? busy.has(agentId) : busy.has(`${agentId}/${conversationId}`),
    log: (message) => logs.push(message),
  };

  return {
    fallback: new ModelFallback(deps),
    moves,
    logs,
    serve(models) {
      served = new Map(
        Object.entries(models).map(([prefix, ids]) => [prefix, ids.map((id) => ({ id }))]),
      );
      loaded = true;
      // The BFF feeds the pass every handle the mirror holds, on every list it sees.
      const handles: string[] = [];
      for (const [prefix, ids] of Object.entries(models)) {
        for (const id of ids) handles.push(`${prefix}/${id}`);
      }
      this.fallback.observe(handles);
    },
    setDefault: (handle) => {
      currentDefault = handle;
    },
    setBusy: (scopes) => {
      busy = new Set(scopes);
    },
    setAgents: (list) => {
      agents = list;
    },
    failUpdates: (fail) => {
      updatesFail = fail;
    },
  };
}

describe("ModelFallback — only a model it watched disappear", () => {
  test("an agent whose seen model is gone is moved to the default model", async () => {
    const h = harness({ default: "llm/beta" });
    h.serve({ llm: ["alpha", "beta"] });
    h.serve({ llm: ["beta"] });

    const moves = await h.fallback.heal("test");

    expect(moves).toEqual([{ scope: "agent:agent-1", from: "llm/alpha", to: "llm/beta" }]);
    expect(h.moves).toEqual(["agent-1/default ← llm/beta"]);
    expect(h.logs.join(" ")).toContain("moved");
  });

  test("nothing moves before the first model list", async () => {
    const h = harness({ default: "llm/beta" });
    // The mirror has only ever held `beta`; `alpha` was the agent's model before this
    // process started, and a slow endpoint must not move every agent on it.
    h.serve({ llm: ["beta"] });

    expect(await h.fallback.heal("test")).toEqual([]);
    expect(h.moves).toEqual([]);
  });

  test("nothing moves when the default is unset or unserved", async () => {
    const h = harness();
    h.serve({ llm: ["alpha", "beta"] });
    h.serve({ llm: ["beta"] });
    expect(await h.fallback.heal("test")).toEqual([]);

    h.setDefault("llm/gone");
    expect(await h.fallback.heal("test")).toEqual([]);
    expect(h.moves).toEqual([]);
  });

  test("a scope with a turn in flight is skipped", async () => {
    const h = harness({ default: "llm/beta", busy: ["agent-1"] });
    h.serve({ llm: ["alpha", "beta"] });
    h.serve({ llm: ["beta"] });

    expect(await h.fallback.heal("test")).toEqual([]);
    expect(h.moves).toEqual([]);
  });

  test("a move the app-server refused is said, and claimed by nobody", async () => {
    const h = harness({ default: "llm/beta" });
    h.serve({ llm: ["alpha", "beta"] });
    h.serve({ llm: ["beta"] });
    h.failUpdates(true);

    expect(await h.fallback.heal("test")).toEqual([]);
    expect(h.logs.join(" ")).toContain("could not move");
  });

  test("a conversation found pointing at a gone model is healed once when it is opened", async () => {
    const h = harness({ default: "llm/beta" });
    h.serve({ llm: ["alpha", "beta"] });
    h.serve({ llm: ["beta"] });

    const moved = await h.fallback.healConversation("agent-1", "conv-9", "llm/alpha");
    expect(moved).toEqual({ scope: "conversation:conv-9", from: "llm/alpha", to: "llm/beta" });
    expect(h.moves).toEqual(["agent-1/conv-9 ← llm/beta"]);

    // Opening it again costs nothing, and a conversation on a live model is never touched.
    expect(await h.fallback.healConversation("agent-1", "conv-9", "llm/alpha")).toBeNull();
    expect(await h.fallback.healConversation("agent-1", "conv-8", "llm/beta")).toBeNull();
    expect(h.moves).toHaveLength(1);
  });

  test("the agent's own default conversation is not a conversation to heal", async () => {
    const h = harness({ default: "llm/beta" });
    h.serve({ llm: ["alpha", "beta"] });
    expect(await h.fallback.healConversation("agent-1", "default", "llm/alpha")).toBeNull();
  });
});

describe("isHandleServed", () => {
  test("splits the prefix at the first slash, like the app-server", () => {
    const sight = {
      isLoaded: () => true,
      servedSnapshot: () =>
        new Map([["vercel-gateway", [{ id: "xiaomi/mimo-v2.5" }]]]) as ReturnType<
          FallbackDeps["sight"]["servedSnapshot"]
        >,
    };
    expect(isHandleServed(sight, "vercel-gateway/xiaomi/mimo-v2.5")).toBe(true);
    expect(isHandleServed(sight, "llm/xiaomi/mimo-v2.5")).toBe(false);
    expect(isHandleServed(sight, "no-slash")).toBe(false);
  });
});

describe("countOn: who is still on a provider's models", () => {
  test("it counts by prefix, after the pass under way, and never guesses", async () => {
    const h = harness({ default: "llm/beta", busy: ["agent-2"] });
    h.serve({ plan: ["a"], llm: ["beta"] });
    h.setAgents([
      { id: "agent-1", model: "plan/a" },
      { id: "agent-2", model: "plan/a" },
      { id: "agent-3", model: "planner/a" },
    ]);
    h.serve({ llm: ["beta"] });
    expect(await h.fallback.countOn("plan")).toBe(2);
    h.setAgents(null as never);
    expect(await h.fallback.countOn("plan")).toBeNull();
  });
});
