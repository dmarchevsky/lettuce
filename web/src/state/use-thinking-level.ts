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

import { handleProvider } from "../lib/providers.ts";

export type ThinkingSource = "conversation" | "agent" | "none";

export interface ThinkingInForce {
  /** The wire value in force, or null when nothing stores one. */
  effort: string | null;
  /** Whose settings it came from — "none" is the endpoint's own default. */
  source: ThinkingSource;
}

export const NO_THINKING: ThinkingInForce = { effort: null, source: "none" };

/**
 * The words for a level in the sheet. These are ours, not the app-server's: its own
 * status suffix (`formatEffortSuffix`, `commands/model-toolset.ts`) says
 * "No Reasoning" for `none`, prints `minimal` and an unknown tier raw, and folds
 * `xhigh` into "Max" on an Anthropic model without a distinct tier. A row that said
 * "No Reasoning" would be the longest row in the list to say what "Off" says, so the
 * picker words it for the control; the tier names still line up one-to-one.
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

/**
 * The words for a model nobody stored a level for. On OpenRouter that has a known
 * outcome: letta-code sends the request with thinking turned off, unless the model has
 * no Off to send. Elsewhere it depends on the endpoint, so nothing is claimed.
 */
export function notSetLabel(handle: string | null, efforts: readonly string[]): string {
  return handle && handleProvider(handle) === "openrouter" && efforts.includes("none")
    ? "Not set (Off)"
    : "Not set";
}

/** A JSON object as a record, or null. Everything here decodes an untyped frame. */
function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A stored level is a non-empty string or nothing. */
function effort(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * The stored level in a `model_settings` object, in the order letta-code reads them
 * (`reasoningForSettings`: `reasoning.reasoning_effort`, then `effort`, then
 * `reasoning_effort`). Null means nothing stores one, which is not the same claim as
 * the level `none`.
 */
export function readThinkingEffort(settings: unknown): string | null {
  const record = asRecord(settings);
  if (!record) return null;
  // Anthropic and Bedrock store "off" as `thinking: {type:"disabled"}` and write no
  // effort key at all (`agent/modify.ts`), and upstream treats that as decisive over
  // anything else present. Reading only the effort shapes would report a deliberate
  // Off as "Not set", which is a different claim about the same conversation.
  // A `thinking: {type:"enabled", budget_tokens}` record names no tier, so it stays
  // unlabelled rather than having one invented for it.
  if (asRecord(record.thinking)?.type === "disabled") return "none";
  return (
    effort(asRecord(record.reasoning)?.reasoning_effort) ??
    effort(record.effort) ??
    effort(record.reasoning_effort)
  );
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
