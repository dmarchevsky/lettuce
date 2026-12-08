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

  test("the row keeps the entry the list always kept, so a switch changes nothing", () => {
    // Before levels were surfaced the collapse was a `Map` keyed by handle, which
    // keeps the last write — for these endpoints the highest level. Preserving that
    // is the difference between adding a control and silently changing everyone's
    // default under it.
    const [row] = collapseThinkingLevels(parseModelEntries(QWEN));
    expect(row?.id).toBe("Qwen3.8-Flash-Next-high");
    expect(row?.reasoningEffort).toBe("high");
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
import { useCurrentModel, useModels } from "./use-models.ts";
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
