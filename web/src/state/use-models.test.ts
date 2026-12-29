/**
 * The model list a reasoning-capable endpoint actually sends.
 *
 * `list_models` does not report thinking levels as a field on a model: it mints
 * **one entry per level** (`remote-model-catalog.ts`: `id: "<model>-<effort>"`, the
 * plain handle repeated, `updateArgs.reasoning_effort` carrying the level). So the
 * list a browser gets for one model is five rows wearing one name, and the picker's
 * job is to show one row and keep the levels — which is what collapsed the list to
 * the highest level before this existed. These are the shapes from a live
 * `ai-proxy/Qwen3.8-Flash-Next`, transcribed.
 */
import { describe, expect, test } from "bun:test";
import { collapseThinkingLevels, parseModelEntries } from "./use-models.ts";

const entry = (id: string, handle: string, effort?: string): Record<string, unknown> => ({
  id,
  handle,
  label: handle.split("/").pop(),
  description: "",
  updateArgs: {
    provider_type: "ai-proxy",
    context_window: 128_000,
    max_output_tokens: 32_000,
    ...(effort ? { reasoning_effort: effort, enable_reasoner: effort !== "none" } : {}),
    parallel_tool_calls: true,
  },
});

/** What the endpoint really served: five entries, one handle. */
const QWEN = ["none", "minimal", "low", "medium", "high"].map((effort) =>
  entry(`Qwen3.8-Flash-Next-${effort}`, "ai-proxy/Qwen3.8-Flash-Next", effort),
);

describe("parseModelEntries", () => {
  test("an entry carries its own level, and one that has none carries none", () => {
    const parsed = parseModelEntries([
      ...QWEN,
      entry("gemma3n-e4b", "llama.cpp/gemma3n-e4b"),
      entry("no-id", "x/y"),
    ]);
    expect(parsed.map((model) => model.reasoningEffort)).toEqual([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      null,
      null,
    ]);
  });

  test("a level that is not a string is no level", () => {
    const [model] = parseModelEntries([
      { id: "a", handle: "p/a", label: "A", description: "", updateArgs: { reasoning_effort: 3 } },
      { id: "b", handle: "p/b", label: "B", description: "", updateArgs: "not-an-object" },
    ]);
    expect(model?.reasoningEffort).toBeNull();
    expect(parseModelEntries([3, null, { noId: true }])).toEqual([]);
  });
});

describe("collapseThinkingLevels", () => {
  test("levels come from the entries that carry them, and collapse to one row per model", () => {
    const rows = collapseThinkingLevels(
      parseModelEntries([...QWEN, entry("gemma", "llama.cpp/gemma")]),
    );
    expect(rows.map((row) => row.handle)).toEqual([
      "ai-proxy/Qwen3.8-Flash-Next",
      "llama.cpp/gemma",
    ]);
    const qwen = rows[0]!;
    expect(qwen.levels).toEqual([
      { effort: "none", modelId: "Qwen3.8-Flash-Next-none" },
      { effort: "minimal", modelId: "Qwen3.8-Flash-Next-minimal" },
      { effort: "low", modelId: "Qwen3.8-Flash-Next-low" },
      { effort: "medium", modelId: "Qwen3.8-Flash-Next-medium" },
      { effort: "high", modelId: "Qwen3.8-Flash-Next-high" },
    ]);
    // A model with nothing to choose has no levels, which is how the sheet knows to
    // show no control rather than an empty one.
    expect(rows[1]!.levels).toEqual([]);
  });

  test("the row is the entry the BFF says the model starts on", () => {
    // It is what a switch sends when no level carries over, so keeping the last entry
    // here, as the list once did, silently put every switched model on its highest level.
    const [row] = collapseThinkingLevels(parseModelEntries(QWEN), {
      "ai-proxy/Qwen3.8-Flash-Next": "Qwen3.8-Flash-Next-medium",
    });
    expect(row?.id).toBe("Qwen3.8-Flash-Next-medium");
    expect(row?.reasoningEffort).toBe("medium");
    // An answer naming no entry of this model falls to the one a bare handle resolves to.
    const [bare] = collapseThinkingLevels(parseModelEntries(QWEN), {
      "ai-proxy/Qwen3.8-Flash-Next": "gone",
    });
    expect(bare?.reasoningEffort).toBe("none");
  });

  test("one entry with a level is not a choice", () => {
    const [row] = collapseThinkingLevels(parseModelEntries([entry("solo", "p/solo", "low")]));
    expect(row?.levels).toEqual([]);
    expect(row?.id).toBe("solo");
  });

  test("the order the server gave survives, and so does the handle order", () => {
    const rows = collapseThinkingLevels(
      parseModelEntries([
        entry("d", "llama.cpp/d", "low"),
        entry("d", "llama.cpp/d-2", "medium"),
        entry("z", "ai-proxy/z", "high"),
      ]),
    );
    expect(rows.map((row) => row.handle)).toEqual(["llama.cpp/d", "llama.cpp/d-2", "ai-proxy/z"]);
    expect(rows.map((row) => row.levels.length)).toEqual([0, 0, 0]);
  });
});

/**
 * The read-back half, against the real hook: the pair (model, level) a scope shows
 * has to be what the app-server stores, and a read that fails is not the app-server
 * saying anything at all.
 */
import { renderHook, settle } from "../test/harness.tsx";
import { useClaimedEffort, useCurrentModel, useModels } from "./use-models.ts";
import type { SessionApi } from "./use-session.ts";

interface World {
  agent?: unknown;
  conversation?: unknown;
  /** When set, every request waits on it — how a test holds a read in flight. */
  pending?: Promise<void>;
  /** When true, every request rejects: the app-server is not answering. */
  fail?: boolean;
  /** When true, only the agent read rejects — half a read is its own case. */
  failAgent?: boolean;
}

/** One session per test: a new object each render would re-trigger the read forever. */
function session(world: World): SessionApi {
  return {
    ready: true,
    request: async (type: string) => {
      if (world.pending) await world.pending;
      if (world.fail) throw new Error("socket closed");
      if (type === "agent_retrieve") {
        if (world.failAgent) throw new Error("socket closed");
        return { agent: world.agent ?? null };
      }
      if (type === "conversation_retrieve") return { conversation: world.conversation ?? null };
      return {};
    },
    send: () => {},
  } as unknown as SessionApi;
}

function model(effort: string | null) {
  return effort ? { reasoning: { reasoning_effort: effort } } : { provider_type: "ai-proxy" };
}

const mount = (world: World, agentId: string | null, conversationId: string | null) => {
  const api = session(world);
  return renderHook(
    (props) =>
      useCurrentModel(api, props.agentId as string | null, props.conversationId as string | null),
    { agentId, conversationId },
  );
};

describe("useCurrentModel", () => {
  test("it reads the pair from the conversation, and from the agent when it has none", async () => {
    const world: World = {
      agent: { model: "p/agent-model", model_settings: model("high") },
      conversation: { model: "p/conv-model", model_settings: model("low") },
    };
    const hook = await mount(world, "a1", "c1");
    await settle();
    expect(hook.current().handle).toBe("p/conv-model");
    expect(hook.current().thinking).toEqual({ effort: "low", source: "conversation" });

    // A thread that has never been switched stores neither, so both come from the
    // agent — and neither label may stay behind from the conversation before it.
    world.conversation = { id: "c2" };
    hook.current().refresh();
    await settle();
    expect(hook.current().handle).toBe("p/agent-model");
    expect(hook.current().thinking).toEqual({ effort: "high", source: "agent" });

    // The virtual conversation is the agent itself.
    const direct = await mount(world, "a1", "default");
    await settle();
    expect(direct.current().handle).toBe("p/agent-model");
    expect(direct.current().thinking).toEqual({ effort: "high", source: "agent" });
  });

  test("a read that fails keeps the pair already on screen", async () => {
    const world: World = {
      agent: { model: "p/agent-model", model_settings: model("high") },
      conversation: { model: "p/conv-model", model_settings: model("low") },
    };
    const hook = await mount(world, "a1", "c1");
    await settle();
    expect(hook.current().thinking.effort).toBe("low");

    // The write worked and the toast said so; the re-read after it did not. Nothing
    // answered, so nothing is known, so the label that was there stays.
    world.fail = true;
    hook.current().refresh();
    await settle();
    expect(hook.current().handle).toBe("p/conv-model");
    expect(hook.current().thinking).toEqual({ effort: "low", source: "conversation" });
  });

  test("one leg failing keeps the pair instead of half-updating it", async () => {
    // The case a wholly failed read cannot reach: the conversation answered and stores
    // no model of its own, so a dead agent read used to wipe the handle AND the level —
    // the composer lost the model name and the Thinking row vanished with it.
    const world: World = {
      agent: { model: "p/agent-model", model_settings: model("high") },
      conversation: { model: "p/conv-model", model_settings: model("low") },
    };
    const hook = await mount(world, "a1", "c1");
    await settle();
    expect(hook.current().handle).toBe("p/conv-model");

    world.failAgent = true;
    world.conversation = { id: "c2" };
    hook.current().refresh();
    await settle();
    expect(hook.current().handle).toBe("p/conv-model");
    expect(hook.current().thinking).toEqual({ effort: "low", source: "conversation" });

    // The agent leg coming back puts the whole pair right again, agent-level included.
    world.failAgent = false;
    hook.current().refresh();
    await settle();
    expect(hook.current().handle).toBe("p/agent-model");
    expect(hook.current().thinking).toEqual({ effort: "high", source: "agent" });
  });

  test("a late answer for a scope that was left never lands", async () => {
    let release: () => void = () => {};
    const world: World = {
      conversation: { model: "p/late", model_settings: model("low") },
      pending: new Promise<void>((resolve) => {
        release = resolve;
      }),
    };
    const hook = await mount(world, "a1", "c1");
    // Walked away before it answered, into a scope with nothing to read at all —
    // which is the case a `cancelled` flag set in the effect would have missed.
    await hook.render({ agentId: null, conversationId: null });
    release();
    await settle();
    expect(hook.current().handle).toBeNull();
    expect(hook.current().thinking).toEqual({ effort: null, source: "none" });
  });

  test("a refresh held across a scope change reads the scope on screen", async () => {
    const asked: unknown[] = [];
    const api = {
      ready: true,
      request: async (_: string, args: { agent_id?: string }) => {
        asked.push(args.agent_id);
        return { agent: { model: `p/${args.agent_id}` } };
      },
      send: () => {},
    } as unknown as SessionApi;
    const hook = await renderHook(
      (props) => useCurrentModel(api, props.agentId as string, "default"),
      { agentId: "a1" },
    );
    await settle();
    // What a save started on a1 still holds when it lands after the switch to a2.
    const held = hook.current().refresh;
    await hook.render({ agentId: "a2" });
    await settle();
    held();
    await settle();
    expect(asked).toEqual(["a1", "a2", "a2"]);
    expect(hook.current().handle).toBe("p/a2");
  });
});

describe("useModels", () => {
  test("a backend that reports no availability still gets its levels", async () => {
    // Availability is about the provider, not the catalog. A backend that does not
    // report it (or whose lookup failed) has still sent one model as five entries,
    // and collapsing them is what makes the control exist at all — so it happens on
    // that path too, rather than the sheet listing five identical names with no
    // levels to choose between them.
    const list = {
      ready: true,
      request: async () => ({ entries: QWEN }),
      send: () => {},
    } as unknown as SessionApi;
    const hook = await renderHook(() => useModels(list));
    await settle();
    expect(hook.current().models.map((entry) => entry.handle)).toEqual([
      "ai-proxy/Qwen3.8-Flash-Next",
    ]);
    expect(hook.current().models[0]?.levels.map((level) => level.effort)).toEqual([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
    ]);
    expect(hook.current().availability).toBe("not-reported");
  });
});

describe("useClaimedEffort", () => {
  const inherited = { effort: "high", source: "agent" as const };
  /** A session whose list can change between two asks, counting them. */
  function world(entries: Record<string, unknown>[], fail = false) {
    const state = { entries, asked: 0 };
    const api = {
      ready: true,
      request: async () => {
        state.asked += 1;
        if (fail) throw new Error("socket closed");
        return { entries: state.entries };
      },
      send: () => {},
    } as unknown as SessionApi;
    const hook = (handle: string, effort: string | null = "high") =>
      renderHook(
        (props) =>
          useClaimedEffort(
            api,
            {
              handle: props.handle as string,
              thinking: { ...inherited, effort: props.effort as string | null },
            },
            props.open === true,
          ),
        { handle, effort },
      );
    return { state, hook };
  }

  test("a model that offers no levels claims none, whatever its agent stores", async () => {
    const { hook } = world([...QWEN, entry("gemma", "llama.cpp/gemma")]);
    const h = await hook("llama.cpp/gemma");
    await settle();
    expect(h.current()).toBeNull();
    await h.render({ handle: "ai-proxy/Qwen3.8-Flash-Next", effort: "high" });
    await settle();
    expect(h.current()).toBe("high");
  });

  test("a model is asked about until it offers levels, and then never again", async () => {
    const { state, hook } = world([entry("gemma", "llama.cpp/gemma")]);
    const h = await hook("llama.cpp/gemma");
    await settle();
    expect(h.current()).toBeNull();
    // Thinking was declared on it in Settings, and a level picked: the claim follows.
    state.entries = [
      entry("g-low", "llama.cpp/gemma", "low"),
      entry("g", "llama.cpp/gemma", "max"),
    ];
    await h.render({ handle: "llama.cpp/gemma", effort: "low" });
    await settle();
    expect(h.current()).toBe("low");
    const asked = state.asked;
    await h.render({ handle: "llama.cpp/gemma", effort: "max" });
    await settle();
    expect(h.current()).toBe("max");
    expect(state.asked).toBe(asked);
  });

  test("closing Settings or the sheet reads again, whichever way the levels went", async () => {
    const gemma = "llama.cpp/gemma";
    const none = [entry("gemma", gemma)];
    const some = [entry("g-low", gemma, "low"), entry("g-high", gemma, "high")];
    const { state, hook } = world(none);
    const h = await hook(gemma);
    await settle();
    expect(h.current()).toBeNull();
    for (const [entries, claim] of [
      [some, "high"],
      [none, null],
    ] as const) {
      await h.render({ handle: gemma, effort: "high", open: true });
      state.entries = [...entries];
      await h.render({ handle: gemma, effort: "high", open: false });
      await settle();
      expect(h.current()).toBe(claim);
    }
  });

  test("a list that never came, or does not name the model, disproves nothing", async () => {
    const failed = await world([], true).hook("llama.cpp/gemma");
    await settle();
    expect(failed.current()).toBe("high");
    const unticked = await world(QWEN).hook("openrouter/left-out");
    await settle();
    expect(unticked.current()).toBe("high");
  });

  test("with no level stored nothing is asked", async () => {
    const { state, hook } = world(QWEN);
    const h = await hook("ai-proxy/Qwen3.8-Flash-Next", null);
    await settle();
    expect(h.current()).toBeNull();
    expect(state.asked).toBe(0);
  });
});
