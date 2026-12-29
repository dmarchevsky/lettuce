import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../lib/errors.ts";
import { handleProvider } from "../lib/providers.ts";
import type { SessionApi } from "./use-session.ts";
import { NO_THINKING, resolveThinking, type ThinkingInForce } from "./use-thinking-level.ts";

/** One thinking level a model advertises, and the catalog entry that selects it. */
export interface ThinkingLevel {
  /** The wire value (`low`, `medium`, …) as the app-server minted it. */
  effort: string;
  /** The `list_models` id whose `updateArgs` carries that level. */
  modelId: string;
}

export interface ModelEntry {
  /** For a model with levels, the entry it starts on when no level carries over. */
  id: string;
  handle: string;
  label: string;
  description: string;
  /** The level `id` selects — a model's starting level — or null when it selects none. */
  reasoningEffort: string | null;
  /**
   * Every level this model advertises, in the order the server listed them.
   *
   * Upstream mints **one catalog entry per level** (`remote-model-catalog.ts`:
   * `id: "<model>-<effort>"`, same handle, `updateArgs.reasoning_effort`), so a
   * reasoning model arrives as five entries wearing one name. They collapse to a
   * single row here and the levels ride along on it: a model with nothing to choose
   * has an empty list, which is how the picker knows not to offer a control.
   */
  levels: ThinkingLevel[];
}

/**
 * How much the server could tell us about what is actually served.
 *
 * `list_models` always returns the whole bundled preset catalog (Sonnet, Opus,
 * GPT…) alongside the models the configured backend really serves. Only
 * `available_handles` separates the two, and it has three distinct states —
 * mirrored from the fork's own selector (`model-selector-helpers.ts`) and
 * channel executor (`command-runtime-executor.ts`).
 */
export type Availability =
  /** `available_handles` was a list: the entries below are exactly what is served. */
  | "filtered"
  /** `null` — the backend lookup failed. Showing the unfiltered built-in list. */
  | "lookup-failed"
  /** absent — server too old to report availability. Showing the built-in list. */
  | "not-reported";

export interface ModelsApi {
  models: ModelEntry[];
  availability: Availability;
  loading: boolean;
  error: string | null;
  /** Distinct provider segments across the served handles, e.g. ["llama.cpp"]. */
  providers: string[];
  /**
   * `byok_provider_aliases` from the last list: BYOK handle prefix → the base
   * provider it mirrors (`lc-1` → `openai-compatible`). What tells the UI an
   * `lc-…` prefix is a plain OpenAI-compatible endpoint with no capabilities
   * of its own (Settings → Providers & models marks such models editable).
   */
  aliases: Record<string, string>;
  /** User-initiated refetch; bypasses the listener's availability cache. */
  refresh: () => Promise<void>;
}

interface ListModelsResponse {
  entries?: unknown[];
  available_handles?: unknown;
  byok_provider_aliases?: unknown;
  /** Added by the BFF: handle → the entry it starts on (`providers/starting-level.ts`). */
  __bff_starting_levels?: Record<string, string>;
  error?: string;
}

/** Parse `list_models` entries, dropping anything without an id. Exported for its test. */
export function parseModelEntries(raw: readonly unknown[]): ModelEntry[] {
  return raw.flatMap((entry) => {
    const parsed = readEntry(entry);
    return parsed ? [parsed] : [];
  });
}

function readEntry(raw: unknown): ModelEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const model = raw as {
    id?: unknown;
    handle?: unknown;
    label?: unknown;
    description?: unknown;
    updateArgs?: unknown;
  };
  if (typeof model.id !== "string") return null;
  const handle = typeof model.handle === "string" ? model.handle : model.id;
  const updateArgs =
    model.updateArgs && typeof model.updateArgs === "object" && !Array.isArray(model.updateArgs)
      ? (model.updateArgs as Record<string, unknown>)
      : null;
  const effort = updateArgs?.reasoning_effort;
  return {
    id: model.id,
    handle,
    label: typeof model.label === "string" ? model.label : model.id,
    description: typeof model.description === "string" ? model.description : "",
    reasoningEffort: typeof effort === "string" && effort.length > 0 ? effort : null,
    levels: [],
  };
}

/**
 * Collapse the per-level entries to one row per model and hang its levels off it.
 *
 * The row keeps the entry the BFF says the model starts on (`starting`, by the default
 * thinking effort), because that entry is what a switch sends when no level carries
 * over. The levels keep the server's order, so the sheet lists them off-to-max rather
 * than sorting them here against a vocabulary the server owns.
 */
export function collapseThinkingLevels(
  entries: ModelEntry[],
  starting: Readonly<Record<string, string>> = {},
): ModelEntry[] {
  const order: string[] = [];
  const byHandle = new Map<string, ModelEntry[]>();
  for (const entry of entries) {
    const group = byHandle.get(entry.handle);
    if (group) group.push(entry);
    else {
      byHandle.set(entry.handle, [entry]);
      order.push(entry.handle);
    }
  }
  return order.flatMap((handle) => {
    const group = byHandle.get(handle) ?? [];
    const row = group.find((entry) => entry.id === starting[handle]) ?? group[0];
    if (!row) return [];
    const levels = group.flatMap((entry) =>
      entry.reasoningEffort ? [{ effort: entry.reasoningEffort, modelId: entry.id }] : [],
    );
    // One entry carrying a level is not a choice — a control with one option is noise.
    return [{ ...row, levels: levels.length > 1 ? levels : [] }];
  });
}

/**
 * Keep only the handles the backend reports as served, in the order it gave
 * them. A handle with no catalog entry still gets listed — availability is
 * authoritative, the curated catalog is only presentation. Takes collapsed rows,
 * one per handle.
 */
function filterToAvailable(rows: ModelEntry[], handles: string[]): ModelEntry[] {
  const byHandle = new Map(rows.map((entry) => [entry.handle, entry]));
  const seen = new Set<string>();
  return handles.flatMap((handle) => {
    if (seen.has(handle)) return [];
    seen.add(handle);
    const entry = byHandle.get(handle);
    return [
      entry ?? {
        id: handle,
        handle,
        label: handle,
        description: "",
        reasoningEffort: null,
        levels: [],
      },
    ];
  });
}

export function useModels(session: SessionApi): ModelsApi {
  const { request, ready } = session;
  const [models, setModels] = useState<ModelEntry[]>([]);
  const [availability, setAvailability] = useState<Availability>("filtered");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aliases, setAliases] = useState<Record<string, string>>({});

  const load = useCallback(
    async (force: boolean) => {
      setLoading(true);
      setError(null);
      try {
        const response = await request<ListModelsResponse>(
          "list_models",
          force ? { force: true } : {},
        );
        const entries = Array.isArray(response?.entries) ? parseModelEntries(response.entries) : [];

        const rawAliases = response?.byok_provider_aliases;
        setAliases(
          rawAliases && typeof rawAliases === "object" && !Array.isArray(rawAliases)
            ? Object.fromEntries(
                Object.entries(rawAliases as Record<string, unknown>).filter(
                  (entry): entry is [string, string] => typeof entry[1] === "string",
                ),
              )
            : {},
        );

        const handles = response?.available_handles;
        // Collapsed before availability is applied rather than inside it: a backend
        // that reports no availability (or whose lookup failed) still sent one model
        // as five entries, and its levels have to survive that path too.
        const rows = collapseThinkingLevels(entries, response?.__bff_starting_levels);

        if (Array.isArray(handles)) {
          setModels(
            filterToAvailable(
              rows,
              handles.filter((h): h is string => typeof h === "string"),
            ),
          );
          setAvailability("filtered");
        } else {
          setModels(rows);
          setAvailability(handles === null ? "lookup-failed" : "not-reported");
        }
        if (response?.error) setError(response.error);
      } catch (cause) {
        setError(errorMessage(cause));
      } finally {
        setLoading(false);
      }
    },
    [request],
  );

  useEffect(() => {
    if (ready) void load(false);
  }, [ready, load]);

  const refresh = useCallback(() => load(true), [load]);

  const providers = [...new Set(models.map((m) => handleProvider(m.handle)).filter(Boolean))];

  return { models, availability, loading, error, providers, aliases, refresh };
}

/**
 * The model in force for a scope, and the thinking level running with it.
 *
 * Client-side twin of the app-server's `getCurrentModelScopeSnapshot`: a
 * conversation's own model wins, otherwise the agent's. `"default"` is the
 * virtual conversation id meaning "the agent itself", so it goes straight to the
 * agent. The level follows the same precedence, which is why both records are read
 * together: a conversation that has never been switched stores nothing, so its
 * level is the agent's — or, when neither stores one, the endpoint's own default.
 * Reading them in one pass is also what keeps the pair honest: a header naming one
 * model while its level belongs to another is the exact lie this exists to prevent.
 * (`use-context-limit.ts` reads the same pair for the same reason.)
 */
export interface CurrentModel {
  handle: string | null;
  setHandle: (handle: string | null) => void;
  /** The level in force, read from the app-server rather than remembered locally. */
  thinking: ThinkingInForce;
  /** Re-read model and level after a write, so what shows is what the server stored. */
  refresh: () => void;
}

export function useCurrentModel(
  session: SessionApi,
  agentId: string | null,
  conversationId: string | null,
): CurrentModel {
  const { request, ready } = session;
  const [handle, setHandle] = useState<string | null>(null);
  const [thinking, setThinking] = useState<ThinkingInForce>(NO_THINKING);
  /** Guards against a slow read for a scope someone has already left answering a newer one. */
  const seq = useRef(0);

  const read = useCallback(async () => {
    // Taken before the early return: leaving a scope has to invalidate whatever its
    // read has in flight, even when the scope arrived at has nothing to read.
    const mine = ++seq.current;
    if (!ready || !agentId) return;
    // Which legs answered. A rejected request is not the app-server saying "no model,
    // no level", and half a pair is worse than the last whole one: a handle shown with
    // another scope's level is the exact lie this read exists to prevent.
    let agentAnswered = false;
    const asksConversation = !!conversationId && conversationId !== "default";
    let conversationAnswered = !asksConversation;
    try {
      const [agent, conversation] = await Promise.all([
        request<{ agent?: Record<string, unknown> | null }>("agent_retrieve", {
          agent_id: agentId,
        })
          .then((response) => {
            agentAnswered = true;
            return response?.agent ?? null;
          })
          .catch(() => null),
        asksConversation
          ? request<{ conversation?: Record<string, unknown> | null }>("conversation_retrieve", {
              conversation_id: conversationId,
            })
              .then((response) => {
                conversationAnswered = true;
                return response?.conversation ?? null;
              })
              .catch(() => null)
          : Promise.resolve(null),
      ]);
      if (seq.current !== mine) return;
      // Each leg may update only what it actually knows. A conversation that stores its
      // own model says so whatever the agent leg managed; the level is only ever stated
      // from a whole read, because a level decided by the agent is invisible to a read
      // that failed to ask the agent.
      const own = (conversation as { model?: unknown } | null | undefined)?.model;
      if (typeof own === "string" && own) setHandle(own);
      else if (agentAnswered)
        setHandle(readAgentModelHandle(agent as Record<string, unknown> | null));
      if (agentAnswered && conversationAnswered) setThinking(resolveThinking(agent, conversation));
    } catch {
      // Non-fatal: the picker keeps showing whatever it last read.
    }
  }, [ready, agentId, conversationId, request]);

  // A write can outlive the scope it was started from, and its `refresh` with it: it
  // re-reads the scope on screen by then, never the one the write was for.
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
    void read();
  }, [read]);
  const refresh = useCallback(() => void latest.current(), []);

  return { handle, setHandle, thinking, refresh };
}

/**
 * The level the composer may claim: the one in force, unless the model in force is known
 * to offer none. A conversation on such a model inherits its agent's stored level, which
 * nothing is sent with.
 *
 * A model once seen offering levels is not asked about again, except after
 * `levelsMayChange`: true while a screen is open that can change which levels a model
 * offers (Settings, the model sheet). When it closes, the list is read once more.
 */
export function useClaimedEffort(
  session: SessionApi,
  { handle, thinking }: Pick<CurrentModel, "handle" | "thinking">,
  levelsMayChange: boolean,
): string | null {
  const { request, ready } = session;
  const { effort } = thinking;
  const [offers, setOffers] = useState<ReadonlyMap<string, boolean>>(new Map());
  const known = handle !== null && offers.get(handle) === true;
  const stale = useRef(false);

  useEffect(() => {
    if (levelsMayChange) {
      stale.current = true;
      return;
    }
    if (!ready || !handle || !effort || (known && !stale.current)) return;
    stale.current = false;
    request<ListModelsResponse>("list_models", {})
      .then((response) => {
        const rows = collapseThinkingLevels(parseModelEntries(response?.entries ?? []));
        setOffers(new Map(rows.map((row) => [row.handle, row.levels.length > 0])));
      })
      // Not knowing is not evidence: the stored level stands.
      .catch(() => {
        stale.current = true;
      });
  }, [ready, handle, effort, known, levelsMayChange, request]);

  return handle && offers.get(handle) === false ? null : effort;
}

/** `agent.model`, falling back to reassembling it from the LLM config. */
export function readAgentModelHandle(agent: Record<string, unknown> | null): string | null {
  if (!agent) return null;
  if (typeof agent.model === "string" && agent.model) return agent.model;
  const config = agent.llm_config as { model?: unknown; model_endpoint_type?: unknown } | undefined;
  if (!config) return null;
  if (typeof config.model_endpoint_type === "string" && typeof config.model === "string") {
    return `${config.model_endpoint_type}/${config.model}`;
  }
  return typeof config.model === "string" ? config.model : null;
}
