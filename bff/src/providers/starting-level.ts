import type { WsProtocolMessage } from "@letta-ai/letta-code/app-server-protocol";
import type { DefaultEffort } from "./default-effort.ts";

/**
 * Which thinking level a model starts on when it is set and no level carries over.
 *
 * Upstream mints one catalog entry per level (`<model>-<effort>`, one shared handle),
 * and a level is chosen by naming its entry in `update_model`. A handle alone resolves
 * to the *first* entry, which is Off for most models, so everything that sets a model
 * has to name one. The rule lives here once: the browsers get its answer on every model
 * list (`withStartingLevels`), and the automatic move asks it directly (`fallback.ts`).
 */

/** The levels letta-code mints, lowest first. A level outside it is never rounded to. */
const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** What a model starts on when nothing better is known. */
const PLAIN_START = "medium";

/** One level a served model offers, and the catalog entry that selects it. */
export interface ServedLevel {
  effort: string;
  modelId: string;
}

export function isKnownEffort(value: unknown): value is string {
  return typeof value === "string" && (EFFORT_ORDER as readonly string[]).includes(value);
}

/**
 * The level to start on: the wanted one, else the next one up, else the nearest below.
 * Up first because a model without Medium almost always means its High by default.
 * Null when there is nothing to choose, which a caller answers by naming no level.
 */
export function startingLevel(
  levels: readonly ServedLevel[],
  choice: DefaultEffort,
  published: string | null,
): ServedLevel | null {
  if (levels.length < 2) return null;
  const wanted = choice === "model" ? (published ?? PLAIN_START) : choice;
  const exact = levels.find((level) => level.effort === wanted);
  if (exact) return exact;
  const rank = (effort: string) => (EFFORT_ORDER as readonly string[]).indexOf(effort);
  const known = levels
    .filter((level) => rank(level.effort) >= 0)
    .sort((a, b) => rank(a.effort) - rank(b.effort));
  return (
    known.find((level) => rank(level.effort) > rank(wanted)) ??
    known.at(-1) ??
    // Every level is one this list has never heard of: the server's own first.
    levels[0] ??
    null
  );
}

/** Every handle's levels, in the order a `list_models` answer's entries carry them. */
export function levelsByHandle(entries: unknown): Map<string, ServedLevel[]> {
  const byHandle = new Map<string, ServedLevel[]>();
  if (!Array.isArray(entries)) return byHandle;
  for (const raw of entries) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as { id?: unknown; handle?: unknown; updateArgs?: unknown };
    if (typeof entry.id !== "string") continue;
    const handle = typeof entry.handle === "string" ? entry.handle : entry.id;
    const effort = (entry.updateArgs as { reasoning_effort?: unknown } | null | undefined)
      ?.reasoning_effort;
    if (typeof effort !== "string" || !effort) continue;
    const levels = byHandle.get(handle) ?? [];
    levels.push({ effort, modelId: entry.id });
    byHandle.set(handle, levels);
  }
  return byHandle;
}

/**
 * A `list_models_response` with `__bff_starting_levels` (handle → the entry to start on)
 * added, or the same frame when no model on it has a choice. Never mutates its input.
 */
export function withStartingLevels(
  frame: WsProtocolMessage,
  startFor: (handle: string, levels: readonly ServedLevel[]) => ServedLevel | null,
): WsProtocolMessage {
  if ((frame as { type?: unknown }).type !== "list_models_response") return frame;
  const starting: Record<string, string> = {};
  for (const [handle, levels] of levelsByHandle((frame as { entries?: unknown }).entries)) {
    const level = startFor(handle, levels);
    if (level) starting[handle] = level.modelId;
  }
  if (Object.keys(starting).length === 0) return frame;
  return { ...(frame as object), __bff_starting_levels: starting } as unknown as WsProtocolMessage;
}

/**
 * The level a `model_settings` record stores, or null. The browser's twin is
 * `readThinkingEffort` (`web/src/state/use-thinking-level.ts`), which says why the
 * shapes are read in this order; change both together.
 */
export function storedEffort(settings: unknown): string | null {
  if (!settings || typeof settings !== "object") return null;
  const record = settings as {
    thinking?: { type?: unknown } | null;
    reasoning?: { reasoning_effort?: unknown } | null;
    effort?: unknown;
    reasoning_effort?: unknown;
  };
  if (record.thinking?.type === "disabled") return "none";
  for (const value of [
    record.reasoning?.reasoning_effort,
    record.effort,
    record.reasoning_effort,
  ]) {
    if (typeof value === "string" && value) return value;
  }
  return null;
}
