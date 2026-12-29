import {
  DEFAULT_CREATE_AGENT_PERSONALITIES,
  PERSONALITY_OPTIONS,
} from "@letta-ai/letta-code/agent-presets";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchAgentFlags,
  orderByPins,
  saveAgentAvatar,
  saveArchivedAgent,
  savePinnedAgent,
} from "../lib/agent-flags.ts";
import type { AvatarPref } from "../lib/agent-tint.ts";
import {
  deleteConversationOnServer,
  refreshDeletedConversations,
  withoutDeleted,
} from "../lib/conversation-deletions.ts";
import { errorMessage, friendlyServerError } from "../lib/errors.ts";
import { markFreshConversation } from "../lib/fresh-conversations.ts";
import { upstreamReturned } from "../lib/link-status.ts";
import { readDeepLinkSelection, writeSelection } from "../lib/selection.ts";
import { conversationTitle } from "../lib/title.ts";
import { readAgentModelHandle } from "./use-models.ts";
import type { SessionApi } from "./use-session.ts";
import { readThinkingEffort } from "./use-thinking-level.ts";

export interface AgentSummary {
  id: string;
  name: string;
}

/**
 * The personalities `create_agent` accepts, straight from letta-code's
 * browser-safe `agent-presets` entry, so the dialog can never drift from what
 * the backend actually seeds.
 */
export const AGENT_PRESETS = DEFAULT_CREATE_AGENT_PERSONALITIES;
export type AgentPreset = (typeof AGENT_PRESETS)[number];

const presetDescriptions = new Map<string, string>(
  PERSONALITY_OPTIONS.map((option) => [option.id, option.description]),
);

/**
 * The preset's own description, shown under the picker in the New agent
 * dialog. Same string the created agent gets as its description. Empty if the
 * pinned letta-code version doesn't know the preset.
 */
export function agentPresetDescription(preset: AgentPreset): string {
  return presetDescriptions.get(preset) ?? "";
}

export interface AgentDetail {
  id: string;
  name: string;
  system: string;
  modelHandle: string | null;
  /** The thinking level the agent stores, or null when it stores none. */
  effort: string | null;
  compaction: CompactionSettings;
}

/** The four local compaction modes upstream accepts (`LocalCompactionMode`, letta-code `src/backend/local/compaction.ts`). */
export type CompactionMode =
  | "sliding_window"
  | "self_compact_sliding_window"
  | "all"
  | "self_compact_all";

/**
 * What the UI shows for one agent's compaction. `source` is the stored record as it
 * arrived: the write replaces the agent's whole record upstream
 * (`LocalStore.setAgentCompactionSettings`), so keys this UI does not own — the
 * `prompt` and `clip_chars` upstream's own `self-configuration` skill writes — have
 * to be passed back through verbatim or a Save here deletes them.
 */
export interface CompactionSettings {
  mode: CompactionMode;
  /** Whole percent for the UI; the protocol keeps it as a fraction of the window. */
  slidingWindowPercent: number;
  source: Record<string, unknown>;
}

export const DEFAULT_COMPACTION_MODE: CompactionMode = "sliding_window";
/** Upstream's `LOCAL_DEFAULT_SLIDING_WINDOW_PERCENTAGE = 0.3`, in percent points. */
export const DEFAULT_SLIDING_WINDOW_PERCENT = 30;

const COMPACTION_MODES: readonly CompactionMode[] = [
  "sliding_window",
  "self_compact_sliding_window",
  "all",
  "self_compact_all",
];

/** Only the sliding modes drop turns, so only they use the drop percentage. */
export function isSlidingWindowMode(mode: CompactionMode): boolean {
  return mode === "sliding_window" || mode === "self_compact_sliding_window";
}

/**
 * Parse the agent record's `compaction_settings` tolerantly: the record is optional and
 * free-form on the protocol (upstream validates only `mode`), so anything unknown shows
 * as the upstream default. The protocol's `sliding_window_percentage` is a fraction
 * (0.3); the UI works in percent points.
 */
export function readCompactionSettings(raw: unknown): CompactionSettings {
  const settings = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const mode = COMPACTION_MODES.includes(settings.mode as CompactionMode)
    ? (settings.mode as CompactionMode)
    : DEFAULT_COMPACTION_MODE;
  const fraction = settings.sliding_window_percentage;
  const slidingWindowPercent =
    typeof fraction === "number" && Number.isFinite(fraction) && fraction > 0 && fraction <= 1
      ? Math.round(fraction * 100)
      : DEFAULT_SLIDING_WINDOW_PERCENT;
  return { mode, slidingWindowPercent, source: settings };
}

/**
 * 1–80, not 1–100: upstream's sliding planner steps the eviction fraction up by 0.1
 * and throws once it reaches 1.0 (`planLocalSlidingWindowCompaction`), and the
 * fallback for that error is a whole-transcript `all` compaction — the opposite of
 * what the sliding-mode caption promises.
 */
export function parseSlidingWindowPercent(text: string): number | undefined {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const percent = Number(trimmed);
  return percent >= 1 && percent <= 80 ? percent : undefined;
}

/**
 * The `compaction_settings` record to write. Upstream stores this whole record in
 * place of the old one, so every key this UI does not own rides along from `source`
 * — and an untouched drop percentage passes through as its raw fraction too: showing
 * 0.125 as 13% and writing 13 back would quietly rewrite upstream's number on an
 * unrelated mode-only Save.
 */
export function buildCompactionRecord(
  source: Record<string, unknown>,
  next: { mode: CompactionMode; slidingWindowPercent: number; percentEdited: boolean },
): Record<string, unknown> {
  const record: Record<string, unknown> = { ...source, mode: next.mode };
  const raw = source.sliding_window_percentage;
  // Any finite stored number passes through untouched — normalizing weird values is
  // upstream's job at compaction time, and rewriting them here would be ours.
  const rawUsable = typeof raw === "number" && Number.isFinite(raw);
  if (!next.percentEdited && rawUsable) {
    record.sliding_window_percentage = raw;
  } else {
    record.sliding_window_percentage = next.slidingWindowPercent / 100;
  }
  return record;
}

export interface AgentDraft {
  name: string;
  system: string;
  modelHandle: string | null;
  /** The catalog entry of the thinking level to set with the model (`updateAgent`). */
  modelId?: string | null;
  /**
   * A face staged before the agent exists (the New agent sheet). It is not part of
   * the agent record — it is the BFF's pref, written for the new id right after
   * creation — which is why it is optional and why `updateAgent` ignores it.
   */
  avatar?: AvatarPref;
}

export interface ConversationSummary {
  id: string;
  summary: string;
  archived: boolean;
  updatedAt?: string;
  /**
   * Whether the conversation has a real name. `summary` carries an "Untitled"
   * placeholder when the server returned null, so without this a genuinely
   * untitled conversation is indistinguishable from one named "Untitled" —
   * and auto-titling could overwrite a name the user chose.
   */
  titled: boolean;
}

export function readAgents(response: unknown): AgentSummary[] {
  const agents = (response as { agents?: unknown })?.agents;
  if (!Array.isArray(agents)) return [];
  return agents.flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const agent = raw as { id?: unknown; name?: unknown };
    if (typeof agent.id !== "string") return [];
    return [{ id: agent.id, name: typeof agent.name === "string" ? agent.name : agent.id }];
  });
}

export function readConversations(response: unknown): ConversationSummary[] {
  const conversations = (response as { conversations?: unknown })?.conversations;
  if (!Array.isArray(conversations)) return [];
  return conversations.flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const conversation = raw as {
      id?: unknown;
      summary?: unknown;
      archived?: unknown;
      updated_at?: unknown;
    };
    if (typeof conversation.id !== "string") return [];
    const titled =
      typeof conversation.summary === "string" && conversation.summary.trim().length > 0;
    return [
      {
        id: conversation.id,
        summary: titled ? (conversation.summary as string) : "Untitled",
        titled,
        archived: conversation.archived === true,
        ...(typeof conversation.updated_at === "string"
          ? { updatedAt: conversation.updated_at }
          : {}),
      },
    ];
  });
}

/**
 * The app-server answers a rejected command with `success: false` rather than
 * closing the request, so a failure is only visible if we look for it.
 */
function assertOk(response: unknown, fallback: string): void {
  const result = response as { success?: unknown; error?: unknown } | null;
  if (result?.success === false) {
    throw new Error(typeof result.error === "string" ? result.error : fallback);
  }
}

function readAgentDetail(id: string, raw: unknown): AgentDetail {
  const agent = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    id: typeof agent.id === "string" ? agent.id : id,
    name: typeof agent.name === "string" ? agent.name : id,
    system: typeof agent.system === "string" ? agent.system : "",
    modelHandle: readAgentModelHandle(agent),
    effort: readThinkingEffort(agent.model_settings),
    compaction: readCompactionSettings(agent.compaction_settings),
  };
}

export interface AgentsApi {
  agents: AgentSummary[];
  conversations: ConversationSummary[];
  agentId: string | null;
  conversationId: string | null;
  loading: boolean;
  error: string | null;
  selectAgent: (agentId: string) => void;
  selectConversation: (conversationId: string) => void;
  refreshAgents: () => Promise<void>;
  refreshConversations: (agentId: string) => Promise<void>;
  retrieveAgent: (agentId: string) => Promise<AgentDetail>;
  /** Creates the agent and returns its id, so a staged face can be applied to it. */
  createAgent: (
    preset: AgentPreset,
    draft: AgentDraft,
  ) => Promise<{ id: string; faceFailed: boolean; levelFailed: boolean }>;
  /**
   * Writes the name and system prompt, and the model when the draft names one. Answers
   * with the level the app-server then stores, or null when no model was sent.
   */
  updateAgent: (agentId: string, draft: AgentDraft) => Promise<{ effort: string | null } | null>;
  /**
   * Writes the compaction record (from `buildCompactionRecord`). Rejects when the
   * write failed — the caller's Save button is the place that has to say so.
   */
  saveAgentCompaction: (agentId: string, record: Record<string, unknown>) => Promise<void>;
  deleteAgent: (agentId: string) => Promise<void>;
  /**
   * Deletes one conversation; rejects with the BFF's reason when it refuses, which is a
   * conversation with an answer in flight. The transcript leaves the disk when the app-server
   * next starts (`bff/src/conversations/deletions.ts`).
   */
  deleteConversation: (agentId: string, conversationId: string) => Promise<void>;
  /** Agent ids pinned to the top of every agent list; `agents` is already in that order. */
  pinned: ReadonlySet<string>;
  setPinned: (agentId: string, pinned: boolean) => Promise<void>;
  /**
   * Agent ids hidden from the agent lists until asked for. Only the lists
   * change: an archived agent's crons, memory and conversations carry on.
   */
  archivedAgents: ReadonlySet<string>;
  setAgentArchived: (agentId: string, archived: boolean) => Promise<void>;
  /** Per-agent avatar choices, present only for agents that chose something. */
  avatars: Readonly<Record<string, AvatarPref>>;
  /**
   * Writes one agent's choice; an empty pref resets it to the derived default.
   * Rejects when the write failed — the caller's Save button is the place that has
   * to say so.
   */
  setAvatar: (
    agentId: string,
    pref: { tint?: string | null; glyph?: string | null; image?: string | null },
  ) => Promise<void>;
  /**
   * Refetches the avatar prefs (and pins/archive) after the library changed out of
   * band: deleting a shared face cleared it off every agent wearing it, and only
   * the BFF knows which those were.
   */
  refreshAvatars: () => Promise<void>;
  createConversation: () => Promise<void>;
  renameConversation: (conversationId: string, summary: string) => Promise<void>;
  /** Name an untitled conversation after the first thing the user said. */
  autoTitleConversation: (conversationId: string, firstMessage: string) => void;
  setArchived: (conversationId: string, archived: boolean) => Promise<void>;
}

export function useAgents(session: SessionApi): AgentsApi {
  const { request, ready } = session;
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  // Seeded from the last visit, so a reload comes back where you were rather
  // than on whichever agent `agent_list` happens to return first — or, if a
  // push notification's `?agent=&conversation=` deep link is present, from
  // that instead (see `readDeepLinkSelection`). Read once, on mount: a stale
  // id here is harmless, because both refreshers below check their selection
  // against the list they just fetched.
  const [restored] = useState(readDeepLinkSelection);
  const [agentId, setAgentId] = useState<string | null>(restored.agentId);
  const [conversationId, setConversationId] = useState<string | null>(restored.conversationId);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshAgents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await request("agent_list", { query: { limit: 100 } });
      const list = readAgents(response);
      setAgents(list);
      // A restored id is only good if the agent still exists — it may have been
      // deleted since, or from another browser. Falling back to the first is
      // what the selection did before it was remembered at all.
      setAgentId((current) => {
        if (current && list.some((agent) => agent.id === current)) return current;
        return list[0]?.id ?? null;
      });
    } catch (cause) {
      setError(friendlyServerError(errorMessage(cause)));
    } finally {
      setLoading(false);
    }
  }, [request]);

  const refreshConversations = useCallback(
    async (targetAgentId: string) => {
      setLoading(true);
      setError(null);
      try {
        const response = await request("conversation_list", {
          query: { agent_id: targetAgentId, limit: 100 },
        });
        // Deleted conversations are still listed by the app-server until its start-up step has
        // removed them (there is no delete verb to make it forget), so the deletion record is
        // what takes them out — here and in the hover-borrowed list, which uses the same filter.
        const list = withoutDeleted(readConversations(response));
        setConversations(list);
        setConversationId((current) => {
          if (current && list.some((c) => c.id === current)) return current;
          const active = list.find((c) => !c.archived);
          return active?.id ?? list[0]?.id ?? null;
        });
      } catch (cause) {
        setError(friendlyServerError(errorMessage(cause)));
      } finally {
        setLoading(false);
      }
    },
    [request],
  );

  useEffect(() => {
    if (ready) void refreshAgents();
  }, [ready, refreshAgents]);

  // Pins, the archive and the avatar choices are the BFF's (HTTP), not the
  // app-server's: only the lists depend on them, so a failed load lists every
  // agent, unpinned, with its default face.
  const [pinnedIds, setPinnedIds] = useState<string[]>([]);
  const [archivedIds, setArchivedIds] = useState<string[]>([]);
  const [avatarPrefs, setAvatarPrefs] = useState<Record<string, AvatarPref>>({});
  const loadFlags = useCallback(async () => {
    const flags = await fetchAgentFlags().catch(() => ({
      pinned: [],
      archived: [],
      avatars: {},
    }));
    setPinnedIds(flags.pinned);
    setArchivedIds(flags.archived);
    setAvatarPrefs(flags.avatars ?? {});
  }, []);
  useEffect(() => {
    if (ready) void loadFlags();
  }, [ready, loadFlags]);

  // Which conversations have been deleted is BFF state: read at boot, and re-read whenever the BFF
  // announces a deletion (this device or another one). Re-reading the record rather than trusting
  // the frame is deliberate — the same fetch is what lets a retired record stop hiding a
  // conversation that has taken the reused id.
  useEffect(() => {
    if (ready) void refreshDeletedConversations().catch(() => []);
  }, [ready]);

  const agentIdRef = useRef(agentId);
  agentIdRef.current = agentId;
  useEffect(() => {
    if (session.deletionPulse === 0) return;
    // Independent on purpose: a record fetch that fails must not skip the list rebuild, which is
    // also what moves the selection off a conversation that is gone (the refetch picks the newest
    // remaining one when its id is no longer in the list).
    void refreshDeletedConversations().catch(() => []);
    if (agentIdRef.current) void refreshConversations(agentIdRef.current).catch(() => undefined);
  }, [session.deletionPulse, refreshConversations]);

  // The auto-archive sweep archived one of this agent's conversations: refetch
  // through the same path the deletion nudge uses — it flashes the list's own
  // loading state for a moment but keeps the selection — so the row leaves the
  // open list without a reload. An archive of another agent's conversation is
  // not news here — the frame names only a conversation id, so the current
  // list is what says whether it was ours.
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;
  const autoRefetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const notice = session.archivalNotice;
    if (!notice || !agentIdRef.current) return;
    if (!conversationsRef.current.some((c) => c.id === notice.conversationId)) return;
    // One sweep nudges once per archived conversation; the debounce makes the
    // whole sweep one refetch instead of one per row, on every browser holding
    // the list. The timer lives in a ref, not in this effect's cleanup: a later
    // nudge for another agent fails the filter above and must not cancel the
    // refetch this agent already armed. Fire-time, the agent may have been
    // switched — refreshing for the old one would race the switch's own refetch.
    const agentIdAtNotice = agentIdRef.current;
    if (autoRefetchTimer.current) clearTimeout(autoRefetchTimer.current);
    autoRefetchTimer.current = setTimeout(() => {
      autoRefetchTimer.current = null;
      if (agentIdRef.current === agentIdAtNotice) {
        void refreshConversations(agentIdAtNotice).catch(() => undefined);
      }
    }, 500);
  }, [session.archivalNotice, refreshConversations]);
  useEffect(
    () => () => {
      if (autoRefetchTimer.current) clearTimeout(autoRefetchTimer.current);
    },
    [],
  );

  const setPinned = useCallback(
    async (target: string, pinned: boolean) => {
      // Optimistic, so the row moves on tap; the server's answer is the truth.
      setPinnedIds((current) => {
        const without = current.filter((id) => id !== target);
        return pinned ? [...without, target] : without;
      });
      try {
        setPinnedIds(await savePinnedAgent(target, pinned));
      } catch (cause) {
        setError(errorMessage(cause));
        await loadFlags();
      }
    },
    [loadFlags],
  );

  const orderedAgents = useMemo(() => orderByPins(agents, pinnedIds), [agents, pinnedIds]);
  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);
  const archivedSet = useMemo(() => new Set(archivedIds), [archivedIds]);

  /**
   * Writes one agent's face. This one **throws**: the two places that call it are
   * forms whose Save button is sitting right there, and a swallowed failure reads
   * as a save that worked. The error line is set on the way out so the lists settle
   * anyway.
   */
  const setAvatar = useCallback(
    async (
      target: string,
      pref: { tint?: string | null; glyph?: string | null; image?: string | null },
    ) => {
      // The server answers with the whole map, so every list showing this agent
      // — rail, switcher, sidebar, header — settles on the same face at once.
      try {
        setAvatarPrefs(await saveAgentAvatar(target, pref));
      } catch (cause) {
        setError(errorMessage(cause));
        await loadFlags();
        throw cause;
      }
    },
    [loadFlags],
  );

  const setAgentArchived = useCallback(
    async (target: string, archived: boolean) => {
      setArchivedIds((current) => {
        const without = current.filter((id) => id !== target);
        return archived ? [...without, target] : without;
      });
      if (archived) setPinnedIds((current) => current.filter((id) => id !== target));
      // Archiving the agent on screen moves to the first one still listed,
      // rather than leaving the UI on an agent the lists no longer show.
      if (archived && agentId === target) {
        const next = orderedAgents.find(
          (agent) => agent.id !== target && !archivedIds.includes(agent.id),
        );
        if (next) {
          setAgentId(next.id);
          setConversationId(null);
          setConversations([]);
        }
      }
      try {
        const flags = await saveArchivedAgent(target, archived);
        setPinnedIds(flags.pinned);
        setArchivedIds(flags.archived);
      } catch (cause) {
        setError(errorMessage(cause));
        await loadFlags();
      }
    },
    [agentId, archivedIds, loadFlags, orderedAgents],
  );

  useEffect(() => {
    if (ready && agentId) void refreshConversations(agentId);
  }, [ready, agentId, refreshConversations]);

  // A returning app-server must be as loud a signal as a browser reconnect.
  // While it was gone every list fetch failed with "App-server is not
  // connected", and the only retry was `ready` toggling — which never happens
  // when the BFF socket stays up through an outage, so the error row sat there
  // until a manual reload. The rising edge of the BFF's own upstream state
  // refetches both lists; success clears the error string by itself.
  //
  // `ready` gates it: at boot the hello upstream flip arrives before the link
  // is live, and the two `ready` effects above already own that first fetch.
  const upstreamRef = useRef(session.upstream);
  useEffect(() => {
    const previous = upstreamRef.current;
    upstreamRef.current = session.upstream;
    if (!upstreamReturned(previous, session.upstream) || !ready) return;
    void refreshAgents();
    // The app-server coming back is also when a deletion has been carried out, and the BFF has
    // retired its record — so this device re-reads it rather than going on hiding an id that may
    // have been handed to a new conversation in the meantime.
    void refreshDeletedConversations().catch(() => []);
    if (agentId) void refreshConversations(agentId);
  }, [ready, session.upstream, agentId, refreshAgents, refreshConversations]);

  // Remember the pair for the next visit. Writing the transient states too —
  // `selectAgent` blanks the conversation until its list arrives — is fine: the
  // very next resolution overwrites it, and a half-written pair still restores
  // correctly because the agent is what the conversation is looked up under.
  useEffect(() => {
    writeSelection({ agentId, conversationId });
  }, [agentId, conversationId]);

  const selectAgent = useCallback((next: string) => {
    setAgentId(next);
    setConversationId(null);
    setConversations([]);
  }, []);

  const retrieveAgent = useCallback(
    async (target: string) => {
      const response = await request<{ agent?: unknown }>("agent_retrieve", {
        agent_id: target,
      });
      assertOk(response, "Failed to load agent");
      return readAgentDetail(target, response?.agent);
    },
    [request],
  );

  /**
   * Model changes go through `update_model` scoped to the sentinel conversation
   * `"default"`, which the app-server treats as "the agent itself" and answers
   * with `applied_to: "agent"`. That path preserves the context window and
   * infers `provider_type` for OpenAI-compatible proxies; writing
   * `agent_update {model}` directly would skip all of it.
   *
   * `modelId` names the catalog entry of a thinking level. Without one the app-server
   * picks the model's first entry, so it is left out only for a model with no levels.
   */
  const applyAgentModel = useCallback(
    async (target: string, modelHandle: string, modelId?: string | null) => {
      const response = await request<{ model_settings?: unknown }>("update_model", {
        runtime: { agent_id: target, conversation_id: "default" },
        payload: { model_id: modelId ?? modelHandle, model_handle: modelHandle },
      });
      assertOk(response, "Failed to set the model");
      return { effort: readThinkingEffort(response?.model_settings) };
    },
    [request],
  );

  const createAgent = useCallback(
    async (preset: AgentPreset, draft: AgentDraft) => {
      const response = await request<{ agent_id?: string; name?: string; model?: string }>(
        "create_agent",
        {
          personality: preset,
          ...(draft.modelHandle ? { model: draft.modelHandle } : {}),
        },
      );
      assertOk(response, "Failed to create the agent");

      const created = response?.agent_id;
      if (typeof created !== "string") throw new Error("Agent was created without an id");

      // The preset names the agent; apply the user's own name and prompt after.
      const body: Record<string, unknown> = {};
      if (draft.name.trim() && draft.name.trim() !== response?.name) body.name = draft.name.trim();
      if (draft.system.trim()) body.system = draft.system;
      if (Object.keys(body).length > 0) {
        assertOk(
          await request("agent_update", { agent_id: created, body }),
          "Agent created, but its name could not be applied",
        );
      }

      // `create_agent` takes no level and lands on the model's first one, usually Off,
      // so the level it should start on is a second step, before the first conversation
      // inherits it. The agent exists either way: a refusal is reported, not thrown.
      let levelFailed = false;
      const model = response?.model ?? draft.modelHandle;
      if (model) {
        try {
          const list = await request<{ __bff_starting_levels?: Record<string, string> }>(
            "list_models",
            {},
          );
          assertOk(list, "The model list could not be read");
          const start = list?.__bff_starting_levels?.[model];
          if (start) await applyAgentModel(created, model, start);
        } catch {
          levelFailed = true;
        }
      }

      // A new agent opens on a conversation, ready to type in. It has none
      // otherwise: its default conversation is never listed, so the UI used
      // to land on an empty list with the composer disabled until "New"
      // was pressed. A failure here still leaves the agent created.
      let firstConversation: string | null = null;
      try {
        const opened = await request<{ conversation?: { id?: string } }>("conversation_create", {
          body: { agent_id: created },
        });
        assertOk(opened, "Agent created, but its first conversation could not be");
        firstConversation =
          typeof opened?.conversation?.id === "string" ? opened.conversation.id : null;
        if (firstConversation) markFreshConversation(firstConversation);
      } catch (cause) {
        setError(errorMessage(cause));
      }

      await refreshAgents();
      setAgentId(created);
      setConversations([]);
      // `refreshConversations` (run when the agent changes) keeps this
      // selection, since the new conversation is in the list it fetches.
      setConversationId(firstConversation);

      // A face picked before the agent existed is applied last and is not fatal:
      // "created, but its face did not stick" beats "nothing happened", and the fix
      // is one `Choose…` on the new agent's own tab. It is still *reported*, because
      // the New agent sheet is the only screen the operator is looking at and a
      // plain "Created." over a dropped face is how a silently default-coloured
      // agent gets agreed to.
      const staged = draft.avatar ?? {};
      let faceFailed = false;
      if (staged.tint !== undefined || staged.glyph !== undefined || staged.image !== undefined) {
        try {
          setAvatarPrefs(await saveAgentAvatar(created, staged));
        } catch (cause) {
          faceFailed = true;
          setError(errorMessage(cause));
          await loadFlags();
        }
      }
      return { id: created, faceFailed, levelFailed };
    },
    [request, refreshAgents, loadFlags, applyAgentModel],
  );

  const updateAgent = useCallback(
    async (target: string, draft: AgentDraft) => {
      const response = await request("agent_update", {
        agent_id: target,
        body: { name: draft.name.trim(), system: draft.system },
      });
      assertOk(response, "Failed to update the agent");
      const applied = draft.modelHandle
        ? await applyAgentModel(target, draft.modelHandle, draft.modelId)
        : null;
      await refreshAgents();
      return applied;
    },
    [request, refreshAgents, applyAgentModel],
  );

  /**
   * `agent_update` takes `compaction_settings` as its own body part — upstream stores
   * the whole record verbatim and leaves `name`/`system` alone when the body omits
   * them — so this is a separate write from the General form's Save. The caller
   * builds the record with `buildCompactionRecord`, which carries the stored record's
   * foreign keys through: the stored record is replaced, not merged.
   */
  const saveAgentCompaction = useCallback(
    async (target: string, record: Record<string, unknown>) => {
      const response = await request("agent_update", {
        agent_id: target,
        body: { compaction_settings: record },
      });
      assertOk(response, "Failed to save the compaction settings");
    },
    [request],
  );

  const deleteAgent = useCallback(
    async (target: string) => {
      const response = await request("agent_delete", { agent_id: target });
      assertOk(response, "Failed to delete the agent");

      // `refreshAgents` only fills an empty selection, so a deleted *current*
      // agent has to be cleared first or the UI keeps pointing at a dead id.
      setAgents((current) => {
        const remaining = current.filter((agent) => agent.id !== target);
        setAgentId((selected) => (selected === target ? (remaining[0]?.id ?? null) : selected));
        return remaining;
      });
      setConversationId(null);
      setConversations([]);
      await refreshAgents();
    },
    [request, refreshAgents],
  );

  /**
   * Delete one conversation. The BFF records it and queues the removal for the app-server's next
   * start — the protocol cannot delete a conversation and upstream has refused one — so this
   * returns before the bytes are gone, and the sheet says so. Rejects with the BFF's reason when
   * it refuses, which is a conversation with an answer in flight.
   */
  const deleteConversation = useCallback(
    async (targetAgentId: string, target: string) => {
      await deleteConversationOnServer(targetAgentId, target);
      setConversations((current) => current.filter((c) => c.id !== target));
      // Deleting what you are reading lands you on another conversation rather than a blank
      // transcript: clearing the selection lets the refetch below choose, as opening the agent
      // does.
      if (conversationId === target) setConversationId(null);
      void refreshDeletedConversations().catch(() => []);
      if (targetAgentId === agentId) await refreshConversations(targetAgentId);
    },
    [agentId, conversationId, refreshConversations],
  );

  const createConversation = useCallback(async () => {
    if (!agentId) return;
    const response = await request<{ conversation?: { id?: string } }>("conversation_create", {
      body: { agent_id: agentId },
    });
    const id = response?.conversation?.id;
    // Mark before the refresh: `refreshConversations` selects the newest
    // conversation itself, and that selection must already see this id as
    // the fresh one it is.
    if (typeof id === "string") markFreshConversation(id);
    await refreshConversations(agentId);
    if (typeof id === "string") setConversationId(id);
  }, [agentId, request, refreshConversations]);

  const renameConversation = useCallback(
    async (target: string, summary: string) => {
      await request("conversation_update", {
        conversation_id: target,
        body: { summary },
      });
      if (agentId) await refreshConversations(agentId);
    },
    [agentId, request, refreshConversations],
  );

  /**
   * The app-server never titles a conversation — there is no protocol command
   * for it, and the `autoConversationTitles` setting is only read by the TUI.
   * So the client does it, once, and only while the conversation is untitled:
   * a name the user chose must never be overwritten.
   */
  const autoTitleConversation = useCallback(
    (target: string, firstMessage: string) => {
      const conversation = conversations.find((c) => c.id === target);
      if (!conversation || conversation.titled) return;
      const title = conversationTitle(firstMessage);
      if (!title) return;
      // Deliberately not awaited: a failed rename must not hold up a message.
      void renameConversation(target, title).catch(() => undefined);
    },
    [conversations, renameConversation],
  );

  // `conversation_list` ignores an `archived` query filter, so the archived
  // set is filtered client-side; only the write side is native.
  const setArchived = useCallback(
    async (target: string, archived: boolean) => {
      await request("conversation_update", {
        conversation_id: target,
        body: { archived },
      });
      if (agentId) await refreshConversations(agentId);
    },
    [agentId, request, refreshConversations],
  );

  return {
    agents: orderedAgents,
    conversations,
    agentId,
    conversationId,
    loading,
    error,
    selectAgent,
    selectConversation: setConversationId,
    refreshAgents,
    refreshConversations,
    retrieveAgent,
    createAgent,
    updateAgent,
    saveAgentCompaction,
    deleteAgent,
    deleteConversation,
    pinned: pinnedSet,
    setPinned,
    archivedAgents: archivedSet,
    setAgentArchived,
    avatars: avatarPrefs,
    setAvatar,
    refreshAvatars: loadFlags,
    createConversation,
    renameConversation,
    autoTitleConversation,
    setArchived,
  };
}
