/**
 * The thinking level a conversation actually runs at — the read-back half of the
 * control. Three things are pinned here because each was a way the label could lie:
 * the three shapes providers store the level in, the order they are read in, and
 * the difference between "no level stored" and "level `none` stored".
 */
import { describe, expect, test } from "bun:test";
import {
  notSetLabel,
  readThinkingEffort,
  resolveThinking,
  thinkingLabel,
} from "./use-thinking-level.ts";

describe("readThinkingEffort", () => {
  test("every shape a provider stores the level in is read", () => {
    // An OpenAI-shaped endpoint (which is what `ai-proxy` and llama.cpp are): nested.
    expect(readThinkingEffort({ reasoning: { reasoning_effort: "high" } })).toBe("high");
    // Anthropic and Bedrock write a bare `effort`; Moonshot and Z.ai a top-level one.
    expect(readThinkingEffort({ effort: "medium" })).toBe("medium");
    expect(readThinkingEffort({ reasoning_effort: "low" })).toBe("low");
  });

  test("the nested shape wins, because that is the order the app-server reads them", () => {
    expect(readThinkingEffort({ effort: "low", reasoning: { reasoning_effort: "high" } })).toBe(
      "high",
    );
  });

  test("nothing stored reads as nothing, not as `none`", () => {
    // The distinction the whole feature rests on: no level stored means the endpoint
    // decides, while `none` means reasoning was deliberately switched off.
    expect(readThinkingEffort({ provider_type: "ai-proxy", parallel_tool_calls: true })).toBeNull();
    expect(readThinkingEffort({ reasoning: null })).toBeNull();
    expect(readThinkingEffort({ reasoning: {} })).toBeNull();
    expect(readThinkingEffort({ reasoning_effort: "" })).toBeNull();
    expect(readThinkingEffort(null)).toBeNull();
    expect(readThinkingEffort("high")).toBeNull();
  });
  test("an explicit off that is stored as a mode is read as off", () => {
    // Anthropic and Bedrock write `thinking: {type:"disabled"}` for `none` and no
    // effort key at all (`agent/modify.ts`), and upstream reads that mode as decisive
    // (`reasoningForSettings`). Reading only the effort shapes would call a deliberate
    // Off an untouched conversation, which is the one difference a user can see.
    expect(readThinkingEffort({ provider_type: "anthropic", thinking: { type: "disabled" } })).toBe(
      "none",
    );
    expect(readThinkingEffort({ thinking: { type: "disabled" }, effort: "low" })).toBe("none");
    // A budget-shaped record names no tier, so nothing is invented for it.
    expect(readThinkingEffort({ thinking: { type: "enabled", budget_tokens: 4096 } })).toBeNull();
  });
});

describe("resolveThinking", () => {
  test("the level in force is the conversation's, then the agent's, then nothing", () => {
    const agent = { model_settings: { reasoning: { reasoning_effort: "high" } } };
    const own = { model_settings: { reasoning: { reasoning_effort: "low" } } };
    expect(resolveThinking(agent, own)).toEqual({ effort: "low", source: "conversation" });
    // A conversation that has never been switched stores nothing, so the agent's
    // level is what its turns actually run with — not "Not set".
    expect(resolveThinking(agent, { id: "c1", model: "ai-proxy/x" })).toEqual({
      effort: "high",
      source: "agent",
    });
    expect(resolveThinking({ model_settings: {} }, { id: "c1" })).toEqual({
      effort: null,
      source: "none",
    });
    // A failed read must not read as a decision the user never made.
    expect(resolveThinking(null, null)).toEqual({ effort: null, source: "none" });
  });
});

describe("the words the sheet says", () => {
  test("the level names are the sheet's own words, one per tier", () => {
    expect(thinkingLabel("none")).toBe("Off");
    expect(thinkingLabel("minimal")).toBe("Minimal");
    expect(thinkingLabel("low")).toBe("Low");
    expect(thinkingLabel("medium")).toBe("Medium");
    expect(thinkingLabel("high")).toBe("High");
    expect(thinkingLabel("xhigh")).toBe("Extra High");
    expect(thinkingLabel("max")).toBe("Max");
    // A level added upstream before we noticed says itself rather than going blank.
    expect(thinkingLabel("ultra")).toBe("ultra");
  });

  test("nothing stored is claimed to mean Off only where it does", () => {
    expect(notSetLabel("openrouter/xiaomi/mimo-v2.6-pro", ["none", "low", "high"])).toBe(
      "Not set (Off)",
    );
    // A model that always thinks has no Off to be sent as.
    expect(notSetLabel("openrouter/z-ai/glm-5.3", ["low", "high", "max"])).toBe("Not set");
    expect(notSetLabel("ai-proxy/Qwen", ["none", "low", "high"])).toBe("Not set");
    expect(notSetLabel(null, [])).toBe("Not set");
  });
});
