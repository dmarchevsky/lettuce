import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  accounting,
  agentModelHandle,
  armedPastTheSlot,
  ContextSizer,
  ContextSizeStore,
  compactAt,
  contextBudget,
  harnessWindow,
  type ModelWindowCaps,
  type SizerUpstream,
  upstreamThreshold,
} from "./context-size.ts";
import { effectiveContextLimit } from "./context-watchdog.ts";

describe("contextBudget and compactAt", () => {
  test("the output budget is what a request promises, plus room for the summary", () => {
    expect(contextBudget(32_768)).toBe(36_864);
    expect(compactAt(262_144, 32_768)).toBe(225_280);
  });

  test("a small output budget never beats letta-code's own reserve", () => {
    expect(contextBudget(4_096)).toBe(16_384);
    expect(contextBudget(null)).toBe(16_384);
    expect(compactAt(128_000, null)).toBe(111_616);
  });
});

describe("harnessWindow", () => {
  test("letta-code's own threshold lands exactly on the compact point", () => {
    for (const [context, maxOutput] of [
      [262_144, 32_768],
      [131_072, 32_768],
      [128_000, null],
      [64_000, 4_096],
      [30_000, null],
    ] as const) {
      const window = harnessWindow(context, maxOutput);
      expect(upstreamThreshold(window)).toBe(compactAt(context, maxOutput));
      expect(window).toBeLessThanOrEqual(context);
    }
  });

  test("the window stays under both the context and the refusal point", () => {
    // The whole point: a request at the compact point still fits, with the
    // summariser's own reply accounted for.
    const at = compactAt(131_072, 32_768);
    expect(at + 32_768).toBeLessThan(131_072);
  });

  test("a size that cannot hold the model's own output keeps its own window", () => {
    // Nothing compactible is left to aim at, so the least-wrong window is the
    // size itself — never 0, which is what the arithmetic alone produces.
    expect(harnessWindow(30_000, 32_768)).toBe(30_000);
    expect(harnessWindow(32_000, 32_768)).toBe(32_000);
    expect(harnessWindow(36_864, 32_768)).toBe(36_864);
    expect(compactAt(30_000, 32_768)).toBe(0);
  });
});

describe("armedPastTheSlot", () => {
  test("a raw size written as a window compacts after the server has refused", () => {
    // The shape this exists for: the scope's window is the size itself, so
    // letta-code's own 16 384 reserve sits past the last prompt that fits.
    expect(armedPastTheSlot(262_144, 262_144, 32_768)).toBe(true);
    expect(upstreamThreshold(262_144)).toBe(245_760);
    expect(262_144 - 32_768).toBe(229_376);
  });

  test("the derived window is never armed late", () => {
    expect(armedPastTheSlot(harnessWindow(262_144, 32_768), 262_144, 32_768)).toBe(false);
    expect(armedPastTheSlot(harnessWindow(131_072, 8_192), 131_072, 8_192)).toBe(false);
  });

  test("a window that only understates the server is left alone", () => {
    // Compact-early is wasteful and never fatal; shrinking it further would cost
    // real context to fix a problem that cannot bite.
    expect(armedPastTheSlot(128_000, 262_144, 32_768)).toBe(false);
  });

  test("nothing to promise means nothing to check", () => {
    expect(armedPastTheSlot(262_144, 262_144, null)).toBe(false);
    expect(armedPastTheSlot(262_144, 262_144, 0)).toBe(false);
  });
});

describe("accounting", () => {
  const declared = { contextWindow: 262_144, maxTokens: 32_768 };

  test("a declaration drives everything and says so", () => {
    const a = accounting({ limit: 241_664, typedAgent: null, typedConversation: null, declared });
    expect(a).toMatchObject({
      context: 262_144,
      source: "declared",
      maxOutput: 32_768,
      compactAt: 225_280,
      window: 241_664,
    });
    // Present even with nothing typed: the editor offers "back to the declared
    // size" as a preset, which needs to know what that size is.
    expect(a.automatic).toEqual({ context: 262_144, compactAt: 225_280 });
    expect(a.typedScope).toBeNull();
    expect(a.mismatch).toBeNull();
  });

  test("a window armed past the slot is reported as a mismatch, not hidden", () => {
    // The conversation carries its own raw size, so the window's own trigger is
    // past the wall. The sheet's denominator becomes the wall, because that is the
    // first thing that will stop it, and the mismatch says why the two disagree.
    const a = accounting({ limit: 262_144, typedAgent: null, typedConversation: null, declared });
    expect(a.mismatch).toEqual({
      window: 262_144,
      refusedAt: 229_376,
      engineAt: 245_760,
      armedLate: true,
    });
    expect(a.compactAt).toBe(229_376);
  });

  test("a window that only compacts early is a mismatch without the alarm", () => {
    // 107,520 is the derived window for a 128k conversation: its trigger lands
    // well below the wall, so it costs context and nothing else. Saying so is
    // honest; offering to fix it would grow a size nobody asked to grow.
    const a = accounting({ limit: 107_520, typedAgent: null, typedConversation: null, declared });
    expect(a.mismatch).toEqual({
      window: 107_520,
      refusedAt: 229_376,
      engineAt: 91_136,
      armedLate: false,
    });
    expect(a.compactAt).toBe(91_136);
  });

  test("the mismatch names the scope that has to be fixed", () => {
    const conv = accounting({
      limit: 262_144,
      typedAgent: null,
      typedConversation: 262_144,
      declared,
    });
    const agentScope = accounting({
      limit: 262_144,
      typedAgent: 262_144,
      typedConversation: null,
      declared,
    });
    expect(conv.typedScope).toBe("conversation");
    expect(agentScope.typedScope).toBe("agent");
  });

  test("a window no one derived is a mismatch even when it is harmless", () => {
    // 128 000 is neither the declaration nor the derived window, so the sheet's
    // numbers and the engine's do not describe the same window. It compacts early
    // rather than late, so it is said without alarm — but it is said.
    const a = accounting({ limit: 128_000, typedAgent: null, typedConversation: null, declared });
    expect(a.mismatch).toEqual({
      window: 128_000,
      refusedAt: 229_376,
      engineAt: 111_616,
      armedLate: false,
    });
    expect(a.compactAt).toBe(111_616);
  });

  test("LET-35: a stale window from the model it switched away from reads exactly like this", () => {
    // The screenshot: size 262 144 "set by you", output 32 000, "Compacts at
    // 91 904", "gives up context sooner than it has to" — and no verb. The only
    // window that produces those numbers is 108 288, the window a 128 000-token
    // model implies; solving it back is how the bug was named before it was fixed.
    const ticket = { contextWindow: 262_144, maxTokens: 32_000 };
    const a = accounting({
      limit: 108_288,
      typedAgent: null,
      typedConversation: 262_144,
      declared: ticket,
      conversationOwnsWindow: true,
    });
    expect(a).toMatchObject({ context: 262_144, source: "typed", maxOutput: 32_000 });
    expect(a.compactAt).toBe(91_904);
    expect(a.context - a.compactAt).toBe(170_240);
    expect(a.mismatch).toEqual({
      window: 108_288,
      refusedAt: 230_144,
      engineAt: 91_904,
      armedLate: false,
    });
    expect(a.conversationOwnsWindow).toBe(true);
    // and the window it should have been, which is what the switch now writes:
    expect(harnessWindow(262_144, 32_000)).toBe(242_432);
    expect(upstreamThreshold(242_432)).toBe(226_048);
  });

  test("a typed size wins and shows what automatic would have been", () => {
    const a = accounting({
      limit: harnessWindow(131_072, 32_768),
      typedAgent: 131_072,
      typedConversation: null,
      declared,
    });
    expect(a).toMatchObject({
      context: 131_072,
      source: "typed",
      compactAt: 94_208,
    });
    expect(a.automatic).toEqual({ context: 262_144, compactAt: 225_280 });
    expect(a.window).toBe(harnessWindow(131_072, 32_768));
  });

  test("a conversation's own size beats the agent's", () => {
    const a = accounting({
      limit: 241_664,
      typedAgent: 131_072,
      typedConversation: 65_536,
      declared,
    });
    expect(a.context).toBe(65_536);
  });

  test("with nothing declared, the window in force is the only claim", () => {
    const a = accounting({
      limit: 128_000,
      typedAgent: null,
      typedConversation: null,
      declared: null,
    });
    expect(a).toMatchObject({ context: 128_000, source: "default", maxOutput: null });
    expect(a.compactAt).toBe(upstreamThreshold(128_000));
    expect(a.window).toBe(128_000);
  });
});

describe("agent reads", () => {
  test("the model handle is the agent's own, else the LLM config's", () => {
    expect(agentModelHandle({ model: "openai-compatible/GLM-4.7-Flash" })).toBe(
      "openai-compatible/GLM-4.7-Flash",
    );
    expect(agentModelHandle({ llm_config: { provider: "openai", model: "gpt" } })).toBe(
      "openai/gpt",
    );
    expect(agentModelHandle({})).toBeNull();
  });

  test("the window is the model setting, falling back to letta-code's default", () => {
    expect(effectiveContextLimit({ model_settings: { context_window_limit: 241_664 } }, null)).toBe(
      241_664,
    );
    expect(effectiveContextLimit({}, null)).toBe(128_000);
  });
});

describe("ContextSizer", () => {
  const declared = { contextWindow: 262_144, maxTokens: 32_768 };

  function harness(
    agents: unknown[],
    caps: Record<string, ModelWindowCaps> = { "model/x": declared },
  ) {
    const written: string[] = [];
    const upstream = {
      isReady: () => true,
      async request(command: Record<string, unknown>) {
        if (command.type === "agent_list") return { success: true, agents };
        written.push(`${(command.runtime as { agent_id: string }).agent_id} ${command.args}`);
        return { success: true, output: "ok" };
      },
    } as unknown as SizerUpstream;
    const dir = mkdtempSync(join(tmpdir(), "context-sizer-"));
    const store = new ContextSizeStore(join(dir, "sizes.json"));
    return {
      store,
      written,
      sizer: new ContextSizer({ upstream, caps: () => caps, log: () => {} }, store),
    };
  }

  const agent = (window: number | undefined) => ({
    id: "a1",
    model: "model/x",
    ...(window ? { model_settings: { context_window_limit: window } } : {}),
  });

  test("an agent left at its model's declaration is retuned to the derived window", async () => {
    const h = harness([agent(declared.contextWindow)]);
    expect(await h.sizer.applyAll()).toContain("1 agent(s)");
    expect(h.written).toEqual(["a1 241664 --override"]);
  });

  test("letta-code's own default is not mistaken for a size the operator set", async () => {
    const h = harness([agent(undefined)]);
    await h.sizer.applyAll();
    expect(h.written).toEqual(["a1 241664 --override"]);
  });

  test("a window set by hand is adopted as that size and retuned to it", async () => {
    // The server really serves less than the model claims; overwriting 131 072
    // with the declaration's window is how a working agent gets every request
    // refused. Once adopted, the window follows the size it now knows — in the
    // same pass, so the sheet never shows a point upstream will not honour.
    const h = harness([agent(131_072)]);
    await h.sizer.applyAll();
    expect(h.store.get("agent:a1")).toBe(131_072);
    expect(h.written).toEqual(["a1 110592 --override"]);
  });

  test("a caps edit retunes our own window instead of adopting it", async () => {
    // 241 664 is what the older, larger declaration produced. The caps save owns
    // that value: it must move it, not freeze it as the operator's choice.
    const h = harness([agent(241_664)], {
      "model/x": { contextWindow: 131_072, maxTokens: 32_768 },
    });
    await h.sizer.applyHandle("model/x");
    expect(h.store.get("agent:a1")).toBeNull();
    expect(h.written).toEqual(["a1 110592 --override"]);
  });

  test("one agent is sized from the answer the caller already holds", async () => {
    // The Context sheet already retrieved this agent to read its window, so
    // sizing it must not list every agent to learn the same thing — an empty
    // listing here is what proves no listing happened.
    const h = harness([]);
    expect(await h.sizer.ensure("a1", agent(declared.contextWindow))).toBe(true);
    expect(h.written).toEqual(["a1 241664 --override"]);
    // Nothing to size answers false, so the caller does not read the agent back.
    expect(await h.sizer.ensure("a9", { id: "a9", model: "other/y" })).toBe(false);
    // Someone else's retrieved agent is never used to size a different agent.
    expect(await h.sizer.ensure("b2", agent(declared.contextWindow))).toBe(false);
    expect(h.written).toEqual(["a1 241664 --override"]);
  });

  test("an agent whose model declares nothing is left alone", async () => {
    const h = harness([{ id: "a1", model: "other/y" }]);
    expect(await h.sizer.applyAll()).toContain("0 agent(s)");
    expect(h.written).toEqual([]);
  });
});

describe("ContextSizer, conversation scope", () => {
  const declared = { contextWindow: 262_144, maxTokens: 32_768 };

  /** A upstream that answers the two reads a conversation sizing needs and
   * records every `/context-limit` write by the scope it targeted. */
  function convHarness(opts: {
    agent?: Record<string, unknown> | null;
    conversation?: Record<string, unknown> | null;
    caps?: Record<string, ModelWindowCaps>;
    refuseWrites?: boolean;
  }) {
    const written: string[] = [];
    const upstream = {
      isReady: () => true,
      async request(command: Record<string, unknown>) {
        if (command.type === "agent_retrieve") {
          return { success: true, agent: opts.agent ?? null };
        }
        if (command.type === "conversation_retrieve") {
          return { success: true, conversation: opts.conversation ?? null };
        }
        const runtime = (command.runtime ?? {}) as {
          agent_id?: string;
          conversation_id?: string;
        };
        written.push(`${runtime.conversation_id ?? runtime.agent_id} ${command.args}`);
        return opts.refuseWrites
          ? { success: false, output: "Context window must be at least 30000 tokens." }
          : { success: true, output: "ok" };
      },
    } as unknown as SizerUpstream;
    const dir = mkdtempSync(join(tmpdir(), "context-sizer-conv-"));
    const store = new ContextSizeStore(join(dir, "sizes.json"));
    const logs: string[] = [];
    return {
      store,
      written,
      sizer: new ContextSizer(
        { upstream, caps: () => opts.caps ?? { "model/x": declared }, log: (m) => logs.push(m) },
        store,
      ),
      logs,
    };
  }

  const agent = { id: "a1", model: "model/x", model_settings: { context_window_limit: 241_664 } };

  test("the raw window the old sheet wrote is retuned, and stays the model's size", async () => {
    // The whole defect: a conversation carrying the model's raw window, written
    // before the output reserve was subtracted, compacted at 245 760 — 16 384
    // tokens past the point the server stops fitting the request at all. The size
    // it stands for is the declaration, so nothing is recorded as "you typed": an
    // adoption would relabel a model default as the operator's choice and freeze
    // it, since conversation scopes are never swept the way agents are at boot.
    const h = convHarness({
      agent,
      conversation: { id: "c1", model: "model/x", context_window_limit: 262_144 },
    });
    expect(await h.sizer.ensureConversation("a1", "c1")).toBe(true);
    expect(h.written).toEqual(["c1 241664 --override"]);
    expect(h.store.all()).toEqual({});
    expect(h.logs.join(" ")).toContain("compacted at 245,760");
  });

  test("a nested-only window is still a window, so it is still sized", async () => {
    // Upstream's settings write leaves the top-level field absent — verified
    // against a live app-server — and its execution path reads nested as the
    // fallback. A sizer that looked only at top level saw an unsized conversation
    // and said nothing while the engine was armed to fail.
    const h = convHarness({
      agent,
      conversation: {
        id: "c1",
        model: "model/x",
        model_settings: { context_window_limit: 262_144 },
      },
    });
    expect(await h.sizer.ensureConversation("a1", "c1")).toBe(true);
    expect(h.written).toEqual(["c1 241664 --override"]);
    expect(h.sizer.compactPointFor("conv:c1")).toBe(229_376);
  });

  test("a window matching nothing is reported, never rewritten", async () => {
    // 110 592 is the derived window for a 131 072 size: reading it as a size and
    // deriving again would shrink it at every restart, and from here it is
    // indistinguishable from a number someone typed. The sheet says its numbers.
    const h = convHarness({
      agent,
      conversation: { id: "c1", model: "model/x", context_window_limit: 110_592 },
    });
    expect(await h.sizer.ensureConversation("a1", "c1")).toBe(false);
    expect(h.written).toEqual([]);
    expect(h.store.all()).toEqual({});
  });

  test("a conversation that already carries the derived window writes nothing", async () => {
    const h = convHarness({
      agent,
      conversation: { id: "c1", model: "model/x", context_window_limit: 241_664 },
    });
    expect(await h.sizer.ensureConversation("a1", "c1")).toBe(false);
    expect(h.written).toEqual([]);
    expect(h.store.all()).toEqual({});
  });

  test("a smaller conversation window is left alone, though it is no one's derivation", async () => {
    // Usually a copy taken when the conversation was created. It compacts early,
    // which costs some context; shrinking it further to satisfy the arithmetic
    // would cost more, so an over-conservative scope is nobody to retune.
    const h = convHarness({
      agent,
      conversation: { id: "c1", model: "model/x", context_window_limit: 128_000 },
    });
    expect(await h.sizer.ensureConversation("a1", "c1")).toBe(false);
    expect(h.written).toEqual([]);
  });

  test("a conversation that inherits its agent's window is not a conversation scope", async () => {
    const h = convHarness({ agent, conversation: { id: "c1", model: "model/x" } });
    expect(await h.sizer.ensureConversation("a1", "c1")).toBe(false);
    expect(h.written).toEqual([]);
  });

  test("a retrieved record in hand is used instead of reading it again", async () => {
    // The Context sheet already has both records; sizing from them must not cost
    // two more requests. A conversation whose id is not the one asked for is a
    // different conversation and must never be sized for it.
    const h = convHarness({ agent: null, conversation: null });
    const conversation = { id: "c1", model: "model/x", context_window_limit: 262_144 };
    expect(await h.sizer.ensureConversation("a1", "c1", agent, conversation)).toBe(true);
    expect(h.written).toEqual(["c1 241664 --override"]);
    expect(await h.sizer.ensureConversation("a1", "c2", agent, conversation)).toBe(false);
    expect(h.written).toEqual(["c1 241664 --override"]);
  });

  test("the compact point of a sized scope is what the watchdog measures against", async () => {
    const h = convHarness({
      agent,
      conversation: { id: "c1", model: "model/x", context_window_limit: 262_144 },
    });
    expect(h.sizer.compactPointFor("conv:c1")).toBeNull();
    await h.sizer.ensureConversation("a1", "c1");
    // The first bad thing — the refusal at 229 376, before the compaction the
    // inflated window would have reached at 245 760. A ratio against the window
    // is what let a conversation this far gone read as 90 % full.
    expect(h.sizer.compactPointFor("conv:c1")).toBe(229_376);
  });
});

describe("ContextSizeStore", () => {
  test("round-trips through the file, and null clears", () => {
    const dir = mkdtempSync(join(tmpdir(), "context-size-"));
    const file = join(dir, "context-size.json");
    const store = new ContextSizeStore(file);
    store.set("agent:a1", 131_072);
    store.set("conv:c1", 65_536);
    expect(new ContextSizeStore(file).all()).toEqual({ "agent:a1": 131_072, "conv:c1": 65_536 });
    store.set("agent:a1", null);
    expect(store.get("agent:a1")).toBeNull();
    expect(new ContextSizeStore(file).get("conv:c1")).toBe(65_536);
    // An unreadable file is nothing typed, not a crash at boot.
    writeFileSync(file, "{ nope");
    expect(new ContextSizeStore(file).all()).toEqual({});
  });

  test("remembers the windows it wrote, in the same file, without losing the sizes", () => {
    // The record is what makes a model switch safe: a window this BFF wrote may be
    // re-tuned, one it cannot claim may not be. It lives beside the sizes so one
    // file is the whole memory, and the flat shape stays readable by an older BFF.
    const dir = mkdtempSync(join(tmpdir(), "context-size-written-"));
    const file = join(dir, "context-size.json");
    const store = new ContextSizeStore(file);
    store.set("conv:c1", 262_144);
    store.rememberWindow("conv:c1", 242_432);
    const again = new ContextSizeStore(file);
    expect(again.get("conv:c1")).toBe(262_144);
    expect(again.writtenGet("conv:c1")).toBe(242_432);
    expect(again.writtenGet("agent:a1")).toBeNull();
  });
});

describe("ContextSizer, model switch", () => {
  /**
   * The ticket's own numbers. `model/old` declares 128 000 with a 32 000 output, so
   * the conversation was sized to the 108 288-token window whose threshold lands on
   * 91 904; `model/new` declares 262 144 with the same output. Switching left the
   * conversation compacting at 91 904 out of a 262 144 "context size", which is
   * what the operator saw and could not change.
   */
  const caps = {
    "model/old": { contextWindow: 128_000, maxTokens: 32_000 },
    "model/new": { contextWindow: 262_144, maxTokens: 32_000 },
  };

  function switchHarness(opts: {
    conversation: Record<string, unknown> | null;
    agent?: Record<string, unknown> | null;
    refuseWrites?: boolean;
  }) {
    const written: Array<{ scope: string; args: string }> = [];
    const upstream = {
      isReady: () => true,
      async request(command: Record<string, unknown>) {
        if (command.type === "agent_retrieve") {
          return { success: true, agent: opts.agent ?? null };
        }
        if (command.type === "conversation_retrieve") {
          return { success: true, conversation: opts.conversation };
        }
        const runtime = (command.runtime ?? {}) as {
          agent_id?: string;
          conversation_id?: string;
        };
        written.push({
          scope: `${runtime.conversation_id ?? runtime.agent_id}`,
          args: `${command.args}`,
        });
        return opts.refuseWrites
          ? { success: false, output: "the app-server said no" }
          : { success: true, output: "ok" };
      },
    } as unknown as SizerUpstream;
    const dir = mkdtempSync(join(tmpdir(), "context-sizer-switch-"));
    const store = new ContextSizeStore(join(dir, "sizes.json"));
    const logs: string[] = [];
    return {
      store,
      written,
      logs,
      sizer: new ContextSizer({ upstream, caps: () => caps, log: (m) => logs.push(m) }, store),
    };
  }

  test("a switch re-derives the window this BFF wrote", async () => {
    const h = switchHarness({
      conversation: { id: "c1", model: "model/new", context_window_limit: 108_288 },
      agent: { id: "a1", model: "model/new", model_settings: { context_window_limit: 108_288 } },
    });
    // Ours because the record says it is: the sizing that put 108 288 here went
    // through this BFF, and it wrote down the number it wrote.
    h.store.rememberWindow("conv:c1", 108_288);
    expect(await h.sizer.retuneAfterModelSwitch("a1", "c1")).toBe(true);
    expect(h.written).toEqual([{ scope: "c1", args: "242432 --override" }]);
    expect(h.store.writtenGet("conv:c1")).toBe(242_432);
    // …and the numbers the sheet will show agree with each other now.
    const shown = accounting({
      limit: 242_432,
      typedAgent: null,
      typedConversation: null,
      declared: caps["model/new"],
    });
    expect(shown.compactAt).toBe(226_048);
    expect(shown.mismatch).toBeNull();
  });

  test("a window this BFF wrote is retuned on the next switch, from its record", async () => {
    // The record is what makes a switch safe without guessing: the window in force
    // is one this BFF wrote under some model, and it says so itself.
    const h = switchHarness({
      conversation: { id: "c1", model: "model/new", context_window_limit: 108_288 },
      agent: { id: "a1", model: "model/new" },
    });
    h.store.rememberWindow("conv:c1", 108_288);
    expect(await h.sizer.retuneAfterModelSwitch("a1", "c1")).toBe(true);
    expect(h.written).toEqual([{ scope: "c1", args: "242432 --override" }]);
    expect(h.store.writtenGet("conv:c1")).toBe(242_432);
  });

  test("a window nobody can account for is left alone and said", async () => {
    // 100 000 is no model's window and no size this BFF holds: it is the shape of a
    // measured slot, and a switch may not decide that number is wrong. The sheet
    // carries the disagreement from here, with the verb beside it.
    const h = switchHarness({
      conversation: { id: "c1", model: "model/new", context_window_limit: 100_000 },
      agent: { id: "a1", model: "model/new" },
    });
    expect(await h.sizer.retuneAfterModelSwitch("a1", "c1")).toBe(false);
    expect(h.written).toEqual([]);
    expect(h.logs.join(" ")).toContain("cannot claim");
  });

  test("an overstated size over a window that is not ours stays where it is", async () => {
    // The case the widen shortcut was written for and taken out over: the operator
    // typed 262 144 — which may be a fact about a big slot, or a mistake over a slot
    // that gives 128 000 — and the window in force is the old model's. Widening here
    // is only right in the first reading, and refusing requests is not a safe thing
    // to guess about, so the switch leaves it and the sheet says what disagrees.
    const h = switchHarness({
      conversation: { id: "c1", model: "model/new", context_window_limit: 108_288 },
      agent: { id: "a1", model: "model/new" },
    });
    // The typed size with no window record beside it — the world before this feature
    // existed, and the only world where a coincidence could be mistaken for ours.
    h.store.set("conv:c1", 262_144);
    expect(await h.sizer.retuneAfterModelSwitch("a1", "c1")).toBe(false);
    expect(h.written).toEqual([]);
    expect(h.store.get("conv:c1")).toBe(262_144);
  });

  test("a hand-set size survives the switch that follows it", async () => {
    // The size is a fact about the server's slot, not about the model: typing 128 000
    // and then switching models must not quietly raise what every request has to
    // fit. The window the size implies is already in force — which is also what the
    // BFF's own record says — so the switch has nothing it may change.
    const h = switchHarness({
      conversation: { id: "c1", model: "model/new", context_window_limit: 108_288 },
      agent: { id: "a1", model: "model/new" },
    });
    await h.sizer.setSize(
      { kind: "conversation", agentId: "a1", conversationId: "c1" },
      128_000,
      "model/old",
    );
    h.written.length = 0;
    expect(await h.sizer.retuneAfterModelSwitch("a1", "c1")).toBe(false);
    expect(h.written).toEqual([]);
    expect(h.store.get("conv:c1")).toBe(128_000);
  });

  test("a switch that wrote the raw declared window is corrected", async () => {
    // Upstream's other outcome: the new model's catalog number written where a
    // derived window belongs, which arms compaction past the last prompt that
    // fits. The size it stands for is the declaration, so nothing is recorded.
    const h = switchHarness({
      conversation: { id: "c1", model: "model/new", context_window_limit: 262_144 },
      agent: { id: "a1", model: "model/new" },
    });
    expect(await h.sizer.retuneAfterModelSwitch("a1", "c1")).toBe(true);
    expect(h.written).toEqual([{ scope: "c1", args: "242432 --override" }]);
  });

  test("a window bigger than the new model implies is left alone", async () => {
    // The dangerous direction: a bigger window is the shape of a measured slot, and
    // overwriting one with a declaration is how every request starts getting refused.
    // A switch says the old model is gone; it does not say the server is bigger.
    const h = switchHarness({
      conversation: { id: "c1", model: "model/old", context_window_limit: 242_432 },
      agent: { id: "a1", model: "model/old" },
    });
    expect(await h.sizer.retuneAfterModelSwitch("a1", "c1")).toBe(false);
    expect(h.written).toEqual([]);
  });

  test("a conversation that inherits its agent's window is not re-sized", async () => {
    const h = switchHarness({
      conversation: { id: "c1", model: "model/new" },
      agent: { id: "a1", model: "model/new", model_settings: { context_window_limit: 108_288 } },
    });
    expect(await h.sizer.retuneAfterModelSwitch("a1", "c1")).toBe(false);
    expect(h.written).toEqual([]);
  });

  test("a switch to a model nothing declares is reported, not guessed at", async () => {
    const h = switchHarness({
      conversation: { id: "c1", model: "model/unknown", context_window_limit: 108_288 },
      agent: { id: "a1", model: "model/unknown" },
    });
    expect(await h.sizer.retuneAfterModelSwitch("a1", "c1")).toBe(false);
    expect(h.written).toEqual([]);
    expect(h.logs.join(" ")).toContain("cannot price");
  });

  test("an agent-scoped switch retunes the agent", async () => {
    const h = switchHarness({
      conversation: null,
      agent: { id: "a1", model: "model/new", model_settings: { context_window_limit: 262_144 } },
    });
    // The raw case, which is what a switch actually leaves behind: upstream wrote the
    // new model's declaration itself, and a declaration is a size in a window's place.
    expect(await h.sizer.retuneAfterModelSwitch("a1", "default")).toBe(true);
    expect(h.written).toEqual([{ scope: "default", args: "242432 --override" }]);
  });

  test("an agent switch widens only from its own record too", async () => {
    const h = switchHarness({
      conversation: null,
      agent: { id: "a1", model: "model/new", model_settings: { context_window_limit: 108_288 } },
    });
    // The same window as above, but unrecorded: nothing says this number is ours.
    expect(await h.sizer.retuneAfterModelSwitch("a1", "default")).toBe(false);
    expect(h.written).toEqual([]);
    h.store.rememberWindow("agent:a1", 108_288);
    expect(await h.sizer.retuneAfterModelSwitch("a1", "default")).toBe(true);
    expect(h.written).toEqual([{ scope: "default", args: "242432 --override" }]);
  });

  test("a window that matches another model's window is not taken for ours", async () => {
    // The shortcut this rule refuses: 108 288 is `model/old`'s window, so it *looks*
    // like our own write from before the record existed. But the mismatch only exists
    // because the size now in force is bigger than that window — which is also the
    // shape of an overstated size over a smaller real slot, and from here the two are
    // the same number. Widening that turns a conversation that compacts early into one
    // whose requests are refused, so it waits for the verb a human presses.
    const h = switchHarness({
      conversation: { id: "c1", model: "model/new", context_window_limit: 108_288 },
      agent: { id: "a1", model: "model/new" },
    });
    expect(await h.sizer.retuneAfterModelSwitch("a1", "c1")).toBe(false);
    expect(h.written).toEqual([]);
    expect(h.logs.join(" ")).toContain("cannot claim");
  });

  test("an agent switch leaves a hand-set agent window alone", async () => {
    // 300 000 is above any window these declarations imply, which is the shape of a
    // slot somebody measured. A conversation's switch never reaches the agent, and
    // an agent's own switch may not overwrite that number either.
    const h = switchHarness({
      conversation: null,
      agent: { id: "a1", model: "model/new", model_settings: { context_window_limit: 300_000 } },
    });
    expect(await h.sizer.retuneAfterModelSwitch("a1", "default")).toBe(false);
    expect(h.written).toEqual([]);
  });

  test("a conversation switch leaves the agent's window alone", async () => {
    const h = switchHarness({
      conversation: { id: "c1", model: "model/new", context_window_limit: 100_000 },
      agent: { id: "a1", model: "model/old", model_settings: { context_window_limit: 300_000 } },
    });
    // The conversation's own window is not attributable, and the agent is not this
    // switch's business even though its window matches nothing its model implies.
    expect(await h.sizer.retuneAfterModelSwitch("a1", "c1")).toBe(false);
    expect(h.written).toEqual([]);
  });

  test("a switch never adopts the old model's window as a size the operator set", async () => {
    // Adoption is for a window that predates this feature. On a switch the previous
    // model fully explains the number, and freezing it would freeze the exact value
    // the switch just invalidated.
    const h = switchHarness({
      conversation: null,
      agent: { id: "a1", model: "model/new", model_settings: { context_window_limit: 108_288 } },
    });
    await h.sizer.retuneAfterModelSwitch("a1", "default");
    expect(h.store.get("agent:a1")).toBeNull();
  });

  test("a refused window write is not a success", async () => {
    const h = switchHarness({
      conversation: { id: "c1", model: "model/new", context_window_limit: 108_288 },
      agent: { id: "a1", model: "model/new" },
      refuseWrites: true,
    });
    const saved = await h.sizer.setSize(
      { kind: "conversation", agentId: "a1", conversationId: "c1" },
      262_144,
      "model/new",
    );
    expect(saved.written).toBe(false);
    expect(saved.output).toContain("could not be written");
    expect(h.store.writtenGet("conv:c1")).toBeNull();
    // The size is still stored — the sheet shows it, and its own line says the two
    // disagree. What is no longer possible is calling this a save that worked.
    expect(h.store.get("conv:c1")).toBe(262_144);
  });

  test("a write that lands is the window remembered for the next switch", async () => {
    const h = switchHarness({
      conversation: { id: "c1", model: "model/new", context_window_limit: 108_288 },
      agent: { id: "a1", model: "model/new" },
    });
    const saved = await h.sizer.setSize(
      { kind: "conversation", agentId: "a1", conversationId: "c1" },
      131_072,
      "model/new",
    );
    expect(saved.written).toBe(true);
    expect(h.store.writtenGet("conv:c1")).toBe(harnessWindow(131_072, 32_000));
  });
});
