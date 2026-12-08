/**
 * The thinking level a conversation is actually running at.
 *
 * The app-server stores a reasoning level in whichever shape the provider speaks
 * — `reasoning.reasoning_effort` for anything OpenAI-shaped (`modify.ts`'s
 * `buildModelSettings`), `effort` for Anthropic and Bedrock, top-level
 * `reasoning_effort` for Moonshot and Z.ai — and reads them back in that order in
 * `reasoningForSettings` (`src/backend/dev/pi-model-factory.ts`). `readThinkingEffort`
 * mirrors that order, because a label that disagrees with what gets sent is the exact
 * complaint this feature exists to answer.
 *
 * The level lives in scope precedence like the model does: a conversation's own
 * settings outrank the agent's, and neither having one means the endpoint decides —
 * a real state here, since a conversation that has never been switched stores
 * nothing. `resolveThinking` is that precedence, and it is the part worth testing.
 */

export type ThinkingSource = "conversation" | "agent" | "none";

export interface ThinkingInForce {
  /** The wire value in force, or null when nothing stores one. */
  effort: string | null;
  /** Whose settings it came from — "none" is the endpoint's own default. */
  source: ThinkingSource;
}

export const NO_THINKING: ThinkingInForce = { effort: null, source: "none" };

/**
 * The words for a level, matching the suffix the app-server itself puts in its
 * status line (`formatEffortSuffix`, `commands/model-toolset.ts`) so the terminal
 * and the browser do not name the same tier differently.
 */
const LABELS: Record<string, string> = {
  none: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

/** A level's label; an unknown one says itself rather than going blank. */
export function thinkingLabel(effort: string): string {
  return LABELS[effort] ?? effort;
}

/** What a header or tooltip shows, including the nothing-stored state. */
export function thinkingValueLabel(thinking: ThinkingInForce): string {
  return thinking.effort ? thinkingLabel(thinking.effort) : "Endpoint default";
}

/** The stored level in a `model_settings` object, in the order letta-code reads them. */
export function readThinkingEffort(settings: unknown): string | null {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return null;
  const record = settings as Record<string, unknown>;
  const nested = record.reasoning;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    const nestedEffort = (nested as Record<string, unknown>).reasoning_effort;
    if (typeof nestedEffort === "string" && nestedEffort.length > 0) return nestedEffort;
  }
  if (typeof record.effort === "string" && record.effort.length > 0) return record.effort;
  if (typeof record.reasoning_effort === "string" && record.reasoning_effort.length > 0) {
    return record.reasoning_effort;
  }
  return null;
}

/** Conversation settings win; the agent's are the fallback; nothing is the endpoint's call. */
export function resolveThinking(agent: unknown, conversation: unknown): ThinkingInForce {
  const own = readThinkingEffort(
    (conversation as { model_settings?: unknown } | null | undefined)?.model_settings,
  );
  if (own) return { effort: own, source: "conversation" };
  const agents = readThinkingEffort(
    (agent as { model_settings?: unknown } | null | undefined)?.model_settings,
  );
  if (agents) return { effort: agents, source: "agent" };
  return NO_THINKING;
}
