import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type {
  AgentListResponseMessage,
  AgentRetrieveResponseMessage,
  ConversationRetrieveResponseMessage,
  ExecuteCommandResponseMessage,
  WsProtocolMessage,
} from "@letta-ai/letta-code/app-server-protocol";
import {
  conversationOwnWindow,
  effectiveContextLimit,
  LETTA_DEFAULT_CONTEXT_LIMIT,
} from "./context-watchdog.ts";

/**
 * Keeps the window letta-code compacts against behind the point where the model
 * server actually refuses.
 *
 * Two numbers decide when a local conversation survives its own length:
 *
 *  - the **context size** `C` — what the server gives one request (llama.cpp's
 *    `n_ctx` per slot). Settings → Models declares it per model; the Context
 *    sheet can be told a different one.
 *  - the **max output** `M` — what every request promises to be allowed to
 *    generate. A request fits while `prompt + M ≤ C`, so `C − M` is the last
 *    prompt that fits at all.
 *
 * Compacting must happen before that, and for a little more reason than one:
 * the summariser is itself a request carrying the whole transcript, with the
 * model's own `max_tokens` (`letta-code src/backend/local/compaction.ts`),
 * so it needs room for its output too plus its instruction. Hence the budget
 * `max(M + 4 096, reserve)`, and the compact point `T = C − budget`.
 *
 * Upstream cannot be given a threshold — it computes
 * `window − min(16 384, 20 % of window)` from the window alone
 * (`provider-turn-executor.ts:contextCompactionThreshold`) — so what this does
 * is hand it a window whose own threshold lands exactly on `T`. That is the
 * whole trick: no second timer, no parallel compactor, upstream's own code does
 * the work, a few thousand tokens earlier than it would have.
 *
 * Writes go through letta-code's `/context-limit`, the same command the Context
 * sheet uses, so there is exactly one writer of that field's semantics and the
 * app-server keeps ownership of the value.
 */

/** Upstream's own reserve: `LOCAL_CONTEXT_COMPACTION_RESERVE_TOKENS`. */
export const COMPACTION_RESERVE_TOKENS = 16_384;

/** What the summariser's instruction and any schema overhead get on top of `M`. */
export const SUMMARY_SLACK_TOKENS = 4_096;

/** Never smaller than upstream's reserve, whatever the model promises. */
export function contextBudget(maxOutput?: number | null): number {
  return Math.max((maxOutput ?? 0) + SUMMARY_SLACK_TOKENS, COMPACTION_RESERVE_TOKENS);
}

/** Where the conversation compacts: the last prompt that still leaves the engine room. */
export function compactAt(context: number, maxOutput?: number | null): number {
  return Math.max(0, context - contextBudget(maxOutput));
}

/**
 * The window that makes letta-code's own threshold land on `compactAt`.
 *
 * Its threshold is `W − min(16 384, 20 % W)`, so inverting it has two branches:
 * above 81 920 tokens the reserve is the flat 16 384, below it the reserve is a
 * fifth of the window.
 */
export function harnessWindow(context: number, maxOutput?: number | null): number {
  const target = compactAt(context, maxOutput);
  // The size cannot hold the model's own output, so there is nothing compactible
  // left to aim at: the size itself is the least-wrong window. A PUT refuses such
  // a size; this covers one declared in Settings → Models.
  if (target <= 0) return context;
  const window =
    target >= 4 * COMPACTION_RESERVE_TOKENS
      ? target + COMPACTION_RESERVE_TOKENS
      : Math.ceil(target / 0.8);
  return Math.min(context, window);
}

/** letta-code's own threshold for a window it was given: `provider-turn-executor.ts`. */
export function upstreamThreshold(window: number): number {
  return Math.max(
    0,
    window - Math.min(COMPACTION_RESERVE_TOKENS, Math.max(1, Math.floor(window * 0.2))),
  );
}

/**
 * An upstream record read field by field. The protocol types are exact objects
 * with no index signature, so every read of an extra field (`model`,
 * `context_window_limit`) needs the value as a plain field bag; each read below
 * narrows what it takes out.
 */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

/**
 * Is the window in force armed to compact **after** the server would refuse the
 * request? A prompt plus the promised output must fit in the size the server
 * gives, so `size − M` is the last prompt that fits at all; if that window's own
 * trigger sits above it, the conversation gets an error where it should have got
 * a summary, and nothing done at the trigger's own value can save it.
 *
 * A *derived* window can never need this check — `harnessWindow` aims the trigger
 * at `size − (M + slack)` — which is why the sizer never asked it. It can still be
 * true of a window nobody derived: the raw value a conversation carried from
 * before this arithmetic existed, or a declaration whose reserve is smaller than
 * its own output. Nothing here shrinks a window that merely *understates* the
 * server: an over-conservative scope compacts early, which is wasteful and never
 * fatal.
 */
export function armedPastTheSlot(
  inForce: number,
  size: number,
  maxOutput?: number | null,
): boolean {
  if (!maxOutput || maxOutput <= 0 || inForce <= 0) return false;
  return upstreamThreshold(inForce) > size - maxOutput;
}

/**
 * The first bad thing for a window in force over a size: where it compacts, or
 * where the last prompt stops fitting when that comes first. The gauge and the
 * watchdog both measure against this, so a window nobody derived cannot make
 * either of them disagree with what the server will do.
 */
export function firstBadPoint(
  windowInForce: number,
  size: number,
  maxOutput: number | null,
): number {
  const engineAt = upstreamThreshold(windowInForce);
  return maxOutput === null ? engineAt : Math.min(engineAt, size - maxOutput);
}

/** Where a context size comes from, as the Context sheet words it. */
export type ContextSource = "typed" | "declared" | "default";

interface ContextMismatch {
  /** The window letta-code is using for this scope. */
  window: number;
  /** The last prompt that fits: size − max output. The wall, not the trigger. */
  refusedAt: number;
  /** Where this window would actually compact — above `refusedAt` when armed late. */
  engineAt: number;
  /**
   * The window compacts after the server refuses, so the next over-large message
   * is an error and not a summary. The one state the sheet offers a verb for: a
   * window that only compacts early costs context and nothing else.
   */
  armedLate: boolean;
}

export interface ContextAccounting {
  /** C — what one request gets. */
  context: number;
  source: ContextSource;
  /** M, the output every request promises, when the model declares it. */
  maxOutput: number | null;
  /**
   * The point past which the next message cannot be answered: where this window
   * compacts, or where the last prompt stops fitting when that comes first. The
   * gauge measures against this because it is the only number that answers "will
   * the next message work" — and it is the engine's number, not our arithmetic,
   * so a window nobody derived cannot make the sheet disagree with reality.
   */
  compactAt: number;
  /** The window that makes upstream's threshold land inside the slot. */
  window: number;
  /** What the operator typed, per scope — what "Use automatic" would clear. */
  typed: { agent: number | null; conversation: number | null };
  /** Which of those the size above came from, so the sheet can name the scope. */
  typedScope: "agent" | "conversation" | null;
  /** What the declaration would have produced, when an override is in force. */
  automatic: { context: number; compactAt: number } | null;
  /**
   * Does the **conversation** carry the window these numbers were read from? When
   * it does, an agent-scope size cannot change what this sheet shows — which is
   * why it decides the scope the size editor opens on. It is the third reason a
   * number can disagree with the window in force, after `typed` and `declared`.
   */
  conversationOwnsWindow: boolean;
  /** Non-null when the window in force is not the one these numbers imply. */
  mismatch: ContextMismatch | null;
}

/**
 * Every number the Context sheet shows, from what is in force and what is
 * declared. Kept here rather than in the browser so the value the sheet shows
 * and the value `ContextSizer` writes are computed by one function.
 */
export function accounting(input: {
  /** The window currently in force for this scope, as letta-code reads it. */
  limit: number;
  typedAgent: number | null;
  typedConversation: number | null;
  declared: ModelWindowCaps | null;
  /** Whether the conversation itself carries the window `limit` came from. */
  conversationOwnsWindow?: boolean;
}): ContextAccounting {
  const typed = input.typedConversation ?? input.typedAgent;
  const source: ContextSource = typed !== null ? "typed" : input.declared ? "declared" : "default";
  const context = typed ?? input.declared?.contextWindow ?? input.limit;
  const maxOutput = input.declared?.maxTokens ?? null;
  // Where the window in force actually compacts. When the window was derived
  // here this equals `compactAt(context, maxOutput)` by construction; when it
  // was not, this is the truth and ours is a guess.
  const engineAt = upstreamThreshold(input.limit);
  // The wall: past it there is no answer that fits, and compaction has already
  // had its chance. Taking the sooner of the two is what makes the default case
  // (nothing declared, nothing typed) honest without special-casing it.
  const refusedAt = maxOutput !== null ? context - maxOutput : null;
  const compactPoint = firstBadPoint(input.limit, context, maxOutput);
  // What the declaration would produce is shown whenever there is one, so the
  // editor can offer "back to automatic" as a preset even before anything was
  // typed — and the hint line only offers it for real once something was.
  const automatic = input.declared
    ? {
        context: input.declared.contextWindow,
        compactAt: compactAt(input.declared.contextWindow, input.declared.maxTokens),
      }
    : null;
  // The window in force is a separate fact from the size these numbers come from:
  // a conversation can carry its own, written before any of this arithmetic
  // existed, or deliberately smaller. Either way the sheet says so — the danger
  // case is flagged, the conservative one is just context left on the table.
  const want = maxOutput !== null ? harnessWindow(context, maxOutput) : null;
  const mismatch =
    want !== null && input.limit !== want
      ? {
          window: input.limit,
          refusedAt: refusedAt ?? context,
          engineAt,
          armedLate: refusedAt !== null && engineAt > refusedAt,
        }
      : null;
  return {
    context,
    source,
    typedScope:
      input.typedConversation !== null
        ? "conversation"
        : input.typedAgent !== null
          ? "agent"
          : null,
    mismatch,
    maxOutput,
    compactAt: compactPoint,
    window: source === "default" ? input.limit : harnessWindow(context, maxOutput),
    typed: { agent: input.typedAgent, conversation: input.typedConversation },
    automatic,
    conversationOwnsWindow: input.conversationOwnsWindow === true,
  };
}

/** What Settings → Models declares for one model handle — the two numbers that matter. */
export interface ModelWindowCaps {
  contextWindow: number;
  maxTokens: number;
}

export interface SizerUpstream {
  request<T extends WsProtocolMessage>(
    command: Record<string, unknown> & { type: string; request_id: string },
    timeoutMs: number,
  ): Promise<T>;
  isReady(): boolean;
}

export interface ContextSizeDeps {
  upstream: SizerUpstream;
  /** The declared caps per model handle, live from the store. */
  caps: () => Record<string, ModelWindowCaps>;
  log: (message: string) => void;
}

/** `agent.model`, falling back to reassembling it from the LLM config. */
export function agentModelHandle(agent: unknown): string | null {
  const a = (agent ?? {}) as Record<string, unknown>;
  if (typeof a.model === "string" && a.model) return a.model;
  const llm = (a.llm_config ?? {}) as { provider?: unknown; model?: unknown };
  if (typeof llm.provider === "string" && typeof llm.model === "string" && llm.model) {
    return `${llm.provider}/${llm.model}`;
  }
  const settings = (a.model_settings ?? {}) as { model?: unknown };
  return typeof settings.model === "string" && settings.model ? settings.model : null;
}

/**
 * Is the window in force one the operator chose by hand? Then it came from the old
 * Context sheet or `/context-limit` in the CLI — before this feature kept its own
 * record of such sizes — and it is adopted as a typed size instead of retuned. A
 * size set because the server really gives less has to survive a restart;
 * overwriting it with the declaration is how a working agent starts having every
 * request refused.
 *
 * shortcut: a hand-set window cannot be told from one we wrote under an older
 * declaration, so a window that matches nothing current is adopted; the sheet
 * shows it as "set by you" and Use automatic clears it.
 */
export function handSetWindow(inForce: number, declared: ModelWindowCaps | null): boolean {
  if (!declared || inForce === LETTA_DEFAULT_CONTEXT_LIMIT) return false;
  return (
    inForce !== declared.contextWindow &&
    inForce !== harnessWindow(declared.contextWindow, declared.maxTokens)
  );
}

/**
 * Context sizes the operator typed, keyed `"agent:<id>"` or `"conv:<id>"`, and
 * absent where the number comes from the model's declaration. Ours, not
 * upstream's: the field upstream stores is the window, which is derived, and
 * the raw size it was computed from would be lost on the next caps change.
 *
 * Alongside the sizes it remembers **the last window this BFF wrote per scope**.
 * That record is what makes a window attributable: a model switch may re-tune a
 * window it knows it wrote, and must leave alone one it cannot prove — a size the
 * server really gives less is exactly the value a well-meant rewrite would break.
 * It is a memory, not a ledger: lose it and the worst case is today's behaviour,
 * a switch leaving a window it cannot claim where it is.
 *
 * On disk the typed sizes stay the flat shape (one number per scope key) and the
 * windows live under one reserved key, so a file written by this version is read
 * unchanged by an older one.
 */
const WRITTEN_KEY = "writtenWindows";

export class ContextSizeStore {
  private sizes = new Map<string, number>();
  private written = new Map<string, number>();

  constructor(
    private readonly filePath: string,
    private readonly onWriteError: (error: unknown) => void = () => {},
  ) {
    if (!existsSync(filePath)) return;
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        const windows = record[WRITTEN_KEY];
        const windowEntries =
          windows && typeof windows === "object" && !Array.isArray(windows)
            ? Object.entries(windows as Record<string, unknown>)
            : [];
        for (const [key, value] of windowEntries) {
          if (typeof value === "number" && value > 0) this.written.set(key, value);
        }
        for (const [key, value] of Object.entries(record)) {
          if (key === WRITTEN_KEY) continue;
          if (typeof value === "number" && value > 0) this.sizes.set(key, value);
        }
      }
    } catch {
      // Unreadable: fall back to the declarations rather than refuse to boot.
    }
  }

  get(key: string): number | null {
    return this.sizes.get(key) ?? null;
  }

  /** Both halves at once, for the Context sheet's first render. */
  all(): Record<string, number> {
    return Object.fromEntries(this.sizes);
  }

  set(key: string, tokens: number | null): void {
    if (tokens === null) this.sizes.delete(key);
    else this.sizes.set(key, tokens);
    this.persist();
  }

  /** The window this BFF last wrote for a scope; null when it never wrote one. It
   * grows with the typed sizes above and for the same reason: nothing in the protocol
   * says a conversation was deleted, so there is no moment to forget it at. */
  writtenGet(key: string): number | null {
    return this.written.get(key) ?? null;
  }

  rememberWindow(key: string, tokens: number): void {
    if (this.written.get(key) === tokens) return;
    this.written.set(key, tokens);
    this.persist();
  }

  private persist(): void {
    const snapshot = JSON.stringify(
      {
        ...Object.fromEntries(this.sizes),
        ...(this.written.size > 0 ? { [WRITTEN_KEY]: Object.fromEntries(this.written) } : {}),
      },
      null,
      2,
    );
    try {
      const temp = `${this.filePath}.tmp`;
      writeFileSync(temp, snapshot);
      renameSync(temp, this.filePath);
    } catch (error) {
      this.onWriteError(error);
    }
  }
}

export type SizeScope =
  | { kind: "agent"; agentId: string }
  | { kind: "conversation"; agentId: string; conversationId: string };

/** The store key: conversation scope is keyed by conversation, agent scope by agent. */
function scopeKey(scope: SizeScope): string {
  return scope.kind === "agent" ? `agent:${scope.agentId}` : `conv:${scope.conversationId}`;
}

export class ContextSizer {
  /** One sizing pass at a time: they all read and write the same few fields. */
  private running: Promise<unknown> = Promise.resolve();
  /**
   * The honest compact point per scope, from the last pass that sized it. The
   * watchdog reads it so it can measure a conversation against the room it really
   * has rather than against a window that may be lying — the one failure mode the
   * ratio trigger cannot survive on its own.
   */
  private readonly compactPoints = new Map<string, number>();

  constructor(
    private readonly deps: ContextSizeDeps,
    private readonly sizes: ContextSizeStore,
  ) {}

  /**
   * The size in force for a scope: what the operator typed, else what the
   * model declares, else null when nothing declares anything.
   */
  sizeFor(
    scope: SizeScope,
    handle: string | null,
  ): { context: number; source: "typed" | "declared" } | null {
    const typed = this.sizes.get(scopeKey(scope));
    if (typed !== null) return { context: typed, source: "typed" };
    const caps = handle ? this.deps.caps()[handle] : undefined;
    if (caps) return { context: caps.contextWindow, source: "declared" };
    return null;
  }

  capsFor(handle: string | null): ModelWindowCaps | null {
    return (handle && this.deps.caps()[handle]) || null;
  }

  /**
   * The compact point last computed for a scope, keyed the store keys are keyed
   * (`agent:<id>` / `conv:<id>`). Null until this process has sized it.
   */
  compactPointFor(key: string): number | null {
    return this.compactPoints.get(key) ?? null;
  }

  /** The agents upstream will list; null when the list itself failed. */
  private async listAgents(tag: string): Promise<AgentListResponseMessage["agents"] | null> {
    const response = await this.deps.upstream.request<AgentListResponseMessage>(
      {
        type: "agent_list",
        request_id: `bff-sizer-${tag}-${randomUUID()}`,
        query: { limit: 100 },
      },
      15_000,
    );
    return response.success ? response.agents : null;
  }

  /**
   * One agent: keep a window the operator set by hand, else write the window its
   * size implies. `adopt` is false where the window in force can only be ours — a
   * caps edit runs the moment the declaration changes, and adopting there would
   * freeze the very value it just invalidated and call it the operator's.
   * Returns whether a window was written.
   */
  private async sizeAgent(agent: { id: string }, adopt = true): Promise<boolean> {
    const scope: SizeScope = { kind: "agent", agentId: agent.id };
    const key = scopeKey(scope);
    const handle = agentModelHandle(agent);
    const caps = this.capsFor(handle);
    const inForce = effectiveContextLimit(agent, null);
    if (adopt && this.sizes.get(key) === null && handSetWindow(inForce, caps)) {
      this.sizes.set(key, inForce);
      this.deps.log(
        `context sizing: ${key} keeps its ${inForce.toLocaleString()}-token window as the size you set`,
      );
    }
    const size = this.sizeFor(scope, handle);
    if (!size) return false;
    this.compactPoints.set(key, firstBadPoint(inForce, size.context, caps?.maxTokens ?? null));
    const want = harnessWindow(size.context, caps?.maxTokens);
    if (inForce === want) return false;
    return (await this.write(scope, want)) !== null;
  }

  /**
   * One conversation that carries its **own** window. This is the scope the sizer
   * never reached: `applyAll` iterates agents, so a conversation sized before the
   * output reserve was subtracted kept that value forever, got a refused request
   * where it should have got a summary, and its sheet read 90 % full throughout.
   *
   * Exactly one shape is rewritten here: the window equal to the model's own
   * declaration, which is what the sheet wrote before it wrote a derived window.
   * That is a value this app created and can prove the meaning of, and the size it
   * stands for is the declaration — so the size is **not** recorded, because the
   * declaration already says it and the sheet must keep calling it "by the model".
   *
   * Anything else that is armed late is reported, not rewritten. A window matching
   * neither the declaration nor the derived value could be a person's chosen size
   * or a copy taken at creation, and the two are indistinguishable from here: a
   * rewrite would read a derived window as a size, and under an output reserve
   * above upstream's own that shrinks a little further at every restart. The sheet
   * says the numbers out loud and offers the verb, so a human decides which it was.
   */
  private async sizeConversation(
    agent: { id: string } | null,
    conversation: Record<string, unknown>,
  ): Promise<boolean> {
    const conversationId = conversation.id;
    if (typeof conversationId !== "string" || !conversationId) return false;
    // Upstream's own precedence, top level then nested — see `conversationOwnWindow`.
    // This line is the whole bug's read side.
    const own = conversationOwnWindow(conversation);
    // No window of its own: it inherits the agent's, and the agent path owns that
    // one. Writing here would pin the conversation to today's answer.
    if (own === null) return false;
    const scope: SizeScope = {
      kind: "conversation",
      agentId: agent?.id ?? "",
      conversationId,
    };
    const key = scopeKey(scope);
    const handle =
      typeof conversation.model === "string" && conversation.model
        ? conversation.model
        : agent
          ? agentModelHandle(agent)
          : null;
    const caps = this.capsFor(handle);
    if (!caps) {
      this.deps.log(`context sizing: ${key} runs a model this BFF cannot price; left as is`);
      return false;
    }
    // Whatever the window is, the watchdog is told where this scope actually runs
    // out, so an inflated window cannot hide a full conversation from the ratio.
    this.compactPoints.set(key, firstBadPoint(own, caps.contextWindow, caps.maxTokens));
    const derived = harnessWindow(caps.contextWindow, caps.maxTokens);
    if (own !== caps.contextWindow || own === derived) {
      // Not our old raw write: report-only, by the decision above.
      return false;
    }
    this.deps.log(
      `context sizing: ${key} carries a raw ${own.toLocaleString()}-token window from before the` +
        ` output reserve was subtracted; it compacted at ${upstreamThreshold(own).toLocaleString()},` +
        ` past the ${(caps.contextWindow - caps.maxTokens).toLocaleString()} a request gets`,
    );
    return (await this.write(scope, derived)) !== null;
  }

  /**
   * A scope this BFF has not sized yet, named only by its ids. Called on first
   * sight of a conversation and from the Context sheet, both fire-and-forget, so
   * a slow engine costs a background round-trip and never a turn.
   */
  async ensureConversation(
    agentId: string,
    conversationId: string,
    retrievedAgent?: unknown,
    retrievedConversation?: unknown,
  ): Promise<boolean> {
    return this.serialize(async () => {
      if (!conversationId) return false;
      const reusable = !!retrievedAgent && (retrievedAgent as { id?: unknown }).id === agentId;
      const inHand =
        retrievedConversation && (retrievedConversation as { id?: unknown }).id === conversationId
          ? (retrievedConversation as Record<string, unknown>)
          : null;
      const [agent, conversation] = await Promise.all([
        reusable
          ? Promise.resolve(retrievedAgent as Record<string, unknown>)
          : this.deps.upstream
              .request<AgentRetrieveResponseMessage>(
                {
                  type: "agent_retrieve",
                  request_id: `bff-sizer-agent-${randomUUID()}`,
                  agent_id: agentId,
                },
                15_000,
              )
              .then((r) => (r.success ? recordOf(r.agent) : null))
              .catch(() => null),
        inHand
          ? Promise.resolve(inHand)
          : this.deps.upstream
              .request<ConversationRetrieveResponseMessage>(
                {
                  type: "conversation_retrieve",
                  request_id: `bff-sizer-conv-${randomUUID()}`,
                  conversation_id: conversationId,
                },
                15_000,
              )
              .then((r) => (r.success ? recordOf(r.conversation) : null))
              .catch(() => null),
      ]);
      if (!conversation) return false;
      return this.sizeConversation(
        (agent ?? { id: agentId }) as { id: string },
        conversation as Record<string, unknown>,
      );
    });
  }

  /** Every agent whose model declares caps, sized to what those caps imply. */
  async applyAll(): Promise<string> {
    return this.serialize(async () => {
      const agents = await this.listAgents("agents");
      if (!agents) return "context sizing: agent_list failed";
      let changed = 0;
      for (const agent of agents) if (await this.sizeAgent(agent)) changed += 1;
      return `context sizing: ${changed} agent(s) retuned to their model's window`;
    });
  }

  /**
   * One agent: keep a window the operator set by hand, else write the window its
   * size implies.
   *
   * `retrieved` is the `agent_retrieve` answer the caller already holds — which is
   * how the Context sheet's read sizes an agent without listing every one. It is
   * `unknown` because both that answer and a row of `agent_list` are read by
   * `agentModelHandle`, which already tolerates either shape; it is only used when
   * it is really the agent asked about. The return says whether a window was
   * written, so a caller that shows the stored value can read the agent back only
   * when that is worth it.
   */
  async ensure(agentId: string, retrieved?: unknown): Promise<boolean> {
    return this.serialize(async () => {
      const reusable = !!retrieved && (retrieved as { id?: unknown }).id === agentId;
      const agent = reusable
        ? retrieved
        : (await this.listAgents("agent"))?.find((a) => a.id === agentId);
      return agent ? await this.sizeAgent(agent as { id: string }) : false;
    });
  }

  /** Every agent running one model — after its caps were edited. */
  async applyHandle(handle: string): Promise<void> {
    await this.serialize(async () => {
      const agents = await this.listAgents("handle");
      if (!agents) return;
      for (const agent of agents) {
        // `false`: whatever window is in force was written under the old caps.
        if (agentModelHandle(agent) === handle) await this.sizeAgent(agent, false);
      }
    });
  }

  /**
   * Store (or clear) the size the operator typed and write the window it implies.
   * `output` is letta-code's own confirmation line; `written` says whether a
   * window actually landed, because a size stored without its window changes
   * nothing the sheet shows — and a save that quietly did nothing is the exact
   * thing this control has been blamed for.
   */
  async setSize(
    scope: SizeScope,
    tokens: number | null,
    handle: string | null,
  ): Promise<{ output: string; written: boolean }> {
    this.sizes.set(scopeKey(scope), tokens);
    const size = this.sizeFor(scope, handle);
    if (!size) throw new Error("Nothing declares this model's context size");
    const caps = this.capsFor(handle);
    const written = await this.serialize(() =>
      this.write(scope, harnessWindow(size.context, caps?.maxTokens)),
    );
    return {
      output: written ?? "Context size stored, but the window could not be written.",
      written: written !== null,
    };
  }

  /**
   * A model switch just landed on this scope: make its window follow the model now
   * in force. Upstream owns `update_model` and neither of its outcomes is the
   * window we derive — for a different handle it **preserves** the old window
   * (`letta-code src/agent/model.ts:379-387`) or writes the new model's **raw**
   * catalog number (`src/agent/modify.ts:486-503`) — so a conversation switched
   * from a 128k model to a 262k one kept compacting at the old model's point,
   * which is [LET-35]. We do not patch upstream; we re-tune what we relayed.
   *
   * Two windows are rewritten, and only two. One **smaller** than the window the
   * size now in force implies — provably only leaving room on the table, which is
   * what a stale previous model's window always is. And one **equal to a raw
   * declaration**: that is what upstream itself writes on a switch, a size sitting
   * where a window belongs, armed to compact past the last prompt that fits. Both
   * have to name themselves as a value this app or upstream created — see
   * `retunableOnSwitch` — and a window bigger than anything here implies is never
   * touched: that shape is a measured slot, and overwriting one is how a working
   * agent starts having every request refused.
   *
   * Which means the automatic re-tune is honest and partial. A window that predates
   * this record and matches no model still declared cannot be told from a measured
   * slot from here, so it is reported, not rewritten, and the Context sheet now says
   * that disagreement out loud in **both** directions with the verb beside it. The
   * conversation in the ticket is fixed either by its next switch (if its old model
   * is still declared) or by one press of that verb — which is itself the fix for
   * what made "no matter what I set" feel hopeless: the verb did not exist for the
   * direction its numbers were wrong in.
   *
   * A conversation with no window of its own is left to the agent scope: it inherits,
   * and on a conversation switch the agent's model has not changed, so the window it
   * inherits is still the right one. Writing here would pin it to today's answer.
   */
  async retuneAfterModelSwitch(agentId: string, conversationId: string | null): Promise<boolean> {
    if (!this.deps.upstream.isReady()) return false;
    return this.serialize(async () => {
      const agent = await this.deps.upstream
        .request<AgentRetrieveResponseMessage>(
          {
            type: "agent_retrieve",
            request_id: `bff-sizer-switch-${randomUUID()}`,
            agent_id: agentId,
          },
          15_000,
        )
        .then((r) => (r.success ? recordOf(r.agent) : null))
        .catch(() => null);
      // An **agent** switch only. A conversation switch leaves the agent alone: the
      // agent's model did not change, so the window it owns (and that a conversation
      // without one inherits) is still the window its model implies, and re-tuning it
      // from a conversation's switch is how you would clobber a measured slot.
      if (!conversationId || conversationId === "default") {
        return agent ? await this.switchAgent(agent as { id: string }) : false;
      }
      const conversation = await this.deps.upstream
        .request<ConversationRetrieveResponseMessage>(
          {
            type: "conversation_retrieve",
            request_id: `bff-sizer-switch-${randomUUID()}`,
            conversation_id: conversationId,
          },
          15_000,
        )
        .then((r) => (r.success ? recordOf(r.conversation) : null))
        .catch(() => null);
      if (!conversation) return false;
      return this.switchConversation((agent ?? { id: agentId }) as { id: string }, conversation);
    });
  }

  /** The agent half of `retuneAfterModelSwitch`, under the same attribution rule. */
  private async switchAgent(agent: { id: string }): Promise<boolean> {
    const scope: SizeScope = { kind: "agent", agentId: agent.id };
    const key = scopeKey(scope);
    const handle = agentModelHandle(agent);
    const caps = this.capsFor(handle);
    const size = this.sizeFor(scope, handle);
    if (!size) return false;
    const inForce = effectiveContextLimit(agent, null);
    const want = harnessWindow(size.context, caps?.maxTokens);
    this.compactPoints.set(key, firstBadPoint(inForce, size.context, caps?.maxTokens ?? null));
    // Deliberately not `sizeAgent`: that path may write in either direction because
    // a caps save owns the value it is moving. A switch owns nothing it cannot name,
    // so it gets the conversation rule — and no adoption either, which would freeze
    // the very number this switch just invalidated and call it the operator's.
    if (!this.retunableOnSwitch(key, inForce, want, caps)) return false;
    this.deps.log(
      `context sizing: ${key} switched to ${handle ?? "an unnamed model"} carrying a` +
        ` ${inForce.toLocaleString()}-token window; the size now in force` +
        ` (${size.context.toLocaleString()}) implies ${want.toLocaleString()}, which compacts at` +
        ` ${upstreamThreshold(want).toLocaleString()}`,
    );
    return (await this.write(scope, want)) !== null;
  }

  /** The conversation half of `retuneAfterModelSwitch`, on records already in hand. */
  private async switchConversation(
    agent: { id: string },
    conversation: Record<string, unknown>,
  ): Promise<boolean> {
    const conversationId = conversation.id;
    if (typeof conversationId !== "string" || !conversationId) return false;
    const own = conversationOwnWindow(conversation);
    if (own === null) return false;
    const scope: SizeScope = {
      kind: "conversation",
      agentId: agent.id,
      conversationId,
    };
    const key = scopeKey(scope);
    const handle =
      typeof conversation.model === "string" && conversation.model
        ? conversation.model
        : agentModelHandle(agent);
    const caps = this.capsFor(handle);
    const size = this.sizeFor(scope, handle);
    if (!size) {
      this.deps.log(
        `context sizing: ${key} switched to a model this BFF cannot price; window left as is`,
      );
      return false;
    }
    const want = harnessWindow(size.context, caps?.maxTokens);
    this.compactPoints.set(key, firstBadPoint(own, size.context, caps?.maxTokens ?? null));
    if (!this.retunableOnSwitch(key, own, want, caps)) {
      if (own !== want) {
        this.deps.log(
          `context sizing: ${key} switched with a ${own.toLocaleString()}-token window this BFF` +
            ` cannot claim; left as is — the Context sheet says what the two numbers disagree about`,
        );
      }
      return false;
    }
    this.deps.log(
      `context sizing: ${key} switched to ${handle ?? "an unnamed model"} carrying a` +
        ` ${own.toLocaleString()}-token window; the size now in force (${size.context.toLocaleString()})` +
        ` implies ${want.toLocaleString()}, which compacts at ${upstreamThreshold(want).toLocaleString()}`,
    );
    return (await this.write(scope, want)) !== null;
  }

  /**
   * May this window be rewritten because a model switch just landed on its scope?
   *
   * A switch is the one event that explains a window nobody can attribute: the
   * previous model almost certainly wrote it. That is still not a licence to write
   * any number that looks too small — the shape of a measured slot ("the server
   * really gives 100 000") and the shape of a stale window are identical from here,
   * and guessing wrong on the wrong side is every request refused. So the rewrite
   * needs the window to name itself as ours or as upstream's, and a window bigger
   * than anything here implies is never touched:
   *
   *  - the window this BFF recorded writing for this scope — ours, outright;
   *  - the new model's **raw** declared window — which is what upstream itself just
   *    wrote, a size sitting where a window belongs, armed to compact past the last
   *    prompt that fits (`letta-code src/agent/modify.ts:486-503`);
   *  - the window the new model's own declaration implies — ours or upstream's
   *    derivation under this model, and a stale one only ever under-wides it.
   *
   * Anything below what the size implies and matching none of those is left alone
   * and reported: the Context sheet now says the disagreement out loud in both
   * directions and offers the verb, so a human decides which it was — which is the
   * same rule `sizeConversation` runs by on first sight.
   */
  private retunableOnSwitch(
    key: string,
    own: number,
    want: number,
    caps: ModelWindowCaps | null,
  ): boolean {
    if (own === want) return false;
    // Upstream's own write needs no record: the number is a declaration sitting
    // where a window belongs, and correcting it is a narrowing, which can only
    // compact a little earlier and can never refuse a request that would have fit.
    if (caps !== null && own === caps.contextWindow) return true;
    // Everything else may only be widened, and only on evidence.
    if (own > want) return false;
    if (this.sizes.writtenGet(key) === own) return true;
    // The one shortcut, and it is only for the world before the record existed: a
    // window this BFF wrote under a declaration that has since been edited leaves
    // no other trace — that is how the ticket's conversation got its 108 288, sized
    // while its model declared 128 000 and then re-declared at 262 144, which
    // retunes agents and never conversations. So once this BFF has recorded writing
    // a window for a scope and the number in force is not it, **someone else typed
    // that number after us**, and no coincidence entitles a switch to overwrite it.
    // With no record, any window matching some model this BFF prices, raw or derived,
    // counts as ours.
    if (this.sizes.writtenGet(key) !== null) return false;
    for (const other of Object.values(this.deps.caps())) {
      if (
        own === other.contextWindow ||
        own === harnessWindow(other.contextWindow, other.maxTokens)
      ) {
        return true;
      }
    }
    // What the shortcut cannot cover stays true: a hand-set window that happens to be
    // another model's window gets widened to what the size now in force implies, so
    // the scope compaction-tight instead of leaving room on the table. That is only
    // safe because a switch may not narrow on this evidence — the one case where a
    // widen really does cost an operator is an overstated typed size over a smaller
    // real slot, and typing the smaller size is what keeps the window where it was.
    return false;
  }

  /** `/context-limit` on the scope: `default` is how an agent-wide setting is applied. */
  private async write(scope: SizeScope, tokens: number): Promise<string | null> {
    if (!this.deps.upstream.isReady()) return null;
    try {
      const response = await this.deps.upstream.request<ExecuteCommandResponseMessage>(
        {
          type: "execute_command",
          request_id: `bff-sizer-${randomUUID()}`,
          command_id: "context-limit",
          runtime: {
            agent_id: scope.agentId,
            conversation_id: scope.kind === "agent" ? "default" : scope.conversationId,
          },
          args: `${tokens} --override`,
        },
        60_000,
      );
      if (response.success === false) {
        this.deps.log(
          `context sizing: /context-limit refused for ${scopeKey(scope)}: ${
            response.output || "no reason given"
          }`,
        );
        return null;
      }
      this.sizes.rememberWindow(scopeKey(scope), tokens);
      this.deps.log(
        `context sizing: ${scopeKey(scope)} → window ${tokens.toLocaleString()} tokens`,
      );
      return response.output || `Context window set to ${tokens.toLocaleString()} tokens.`;
    } catch (error) {
      this.deps.log(
        `context sizing: could not write the window for ${scopeKey(scope)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  /** The command's own confirmation text, when it gave any. */
  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.running.catch(() => undefined).then(work);
    this.running = next;
    return next;
  }
}
