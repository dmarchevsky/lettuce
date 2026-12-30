import { errorMessage } from "../errors.ts";
import { agentModelHandle } from "../session/context-size.ts";

/**
 * Moving a scope off a model that stopped existing, onto the default model.
 *
 * The gap this fills: upstream falls back only for a scope that never chose a model
 * (`letta-code/src/backend/local/local-model-config.ts:213-243` — a stored handle
 * that is a non-empty string is handed to the turn as-is), so removing a provider,
 * or an endpoint quietly dropping a model, left every agent that pointed at it
 * failing on a handle that resolves to nothing. Including the cron and Telegram
 * turns nobody is looking at, which is the case that actually hurts.
 *
 * Two rules keep this from being the scarier bug:
 *
 * - **Only a handle this process has seen served.** `observed` is fed from the
 *   BFF's own mirror of every `list_models` answer, so a cold start where an
 *   endpoint happens to be slow heals *nothing* — an agent can only be moved off a
 *   model it was demonstrably running. A restart therefore re-arms this: that is
 *   the price of not switching every agent en masse because a model took a minute
 *   to load, and it is the right price.
 * - **Only on an action, never on a timer.** Every pass is caused by something the
 *   operator did (a refresh, a save, a remove, choosing a default) or by a list that
 *   genuinely changed. A move is logged, and counted in the answer of the action
 *   that caused it.
 *
 * A scope with a turn in flight is skipped rather than waited for: the model in the
 * middle of a turn is the one its context was built for, and the next trigger —
 * or the next refresh — moves it. Whether the app-server would have applied a switch
 * to a running turn anyway is **unadjudicated**; this design never needs the answer.
 */

/** One scope the pass moved, as the answer and the log report it. */
export interface FallbackMove {
  /** `agent:<id>` or `conversation:<id>`, so a reader can tell which was moved. */
  scope: string;
  /** What it was pointing at. */
  from: string;
  /** The default it was moved to. */
  to: string;
}

export interface FallbackDeps {
  /** The default model store; no default means no fallback, by definition. */
  defaults: { get(): string | null };
  /** The BFF's mirror of what is served right now (`providers/sight.ts`). */
  sight: {
    isLoaded(): boolean;
    servedSnapshot(): ReadonlyMap<string, readonly { id: string }[]>;
  };
  /** A command over the one permanent upstream connection. */
  request(
    command: Record<string, unknown> & { type: string; request_id: string },
  ): Promise<{ success?: boolean; error?: string }>;
  newRequestId(): string;
  /** Is this scope busy? A turn in flight is left alone. */
  busy(agentId: string, conversationId?: string): boolean;
  log?: (message: string) => void;
}

/** How many conversations one process remembers having healed (a set, not a counter). */
const HEALED_CONVERSATIONS_MAX = 500;

/** Is `handle` on the served mirror? The prefix is split at the first slash, like upstream. */
export function isHandleServed(sight: FallbackDeps["sight"], handle: string): boolean {
  const cut = handle.indexOf("/");
  if (cut <= 0) return false;
  const prefix = handle.slice(0, cut);
  const model = handle.slice(cut + 1);
  // The mirror is keyed by the served prefix; a `vendor/model` handle under a
  // router connection keeps its slashes, so compare the whole remainder.
  return (sight.servedSnapshot().get(prefix) ?? []).some((entry) => entry.id === model);
}

export class ModelFallback {
  /** Every handle this process has seen served. The whole guard against a cold start. */
  private readonly observed = new Set<string>();
  /** Conversations already healed, so opening one twice costs one pass. */
  private readonly healedConversations = new Set<string>();
  /** One pass at a time: they all read and write the same agent records. */
  private running: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: FallbackDeps) {}

  /** Feed the pass from the mirror: every handle of every list that arrived. */
  observe(handles: Iterable<string>): void {
    for (const handle of handles) this.observed.add(handle);
  }

  /** What the default is, or null when there is no usable fallback right now. */
  usableDefault(): string | null {
    const handle = this.deps.defaults.get();
    if (!handle) return null;
    return isHandleServed(this.deps.sight, handle) ? handle : null;
  }

  /**
   * Move every agent whose model this process saw served and no longer sees.
   * Returns the moves it made; a no-op returns nothing, and says nothing, so a
   * caller can print the answer as "nothing moved".
   */
  async heal(reason: string): Promise<FallbackMove[]> {
    const pass = this.running.then(() => this.healNow(reason));
    this.running = pass.then(
      () => undefined,
      () => undefined,
    );
    return pass;
  }

  /**
   * One conversation, when the BFF sees it arrive (opened, or its runtime started)
   * and its stored model is gone. Sweeping every conversation on every model change
   * would page `conversation_list` per agent to move threads nobody is reading; an
   * opened one is the moment it matters, and the agent's own model is what a cron or
   * Telegram turn actually runs.
   */
  async healConversation(
    agentId: string,
    conversationId: string,
    handle: string | null,
  ): Promise<FallbackMove | null> {
    if (!handle || !conversationId || conversationId === "default") return null;
    if (this.healedConversations.has(conversationId)) return null;
    if (!this.observed.has(handle) || isHandleServed(this.deps.sight, handle)) return null;
    const to = this.usableDefault();
    if (!to || to === handle) return null;
    if (this.deps.busy(agentId, conversationId)) return null;
    this.rememberConversation(conversationId);
    const moved = await this.move(
      { agent_id: agentId, conversation_id: conversationId },
      handle,
      to,
    );
    return moved ? { scope: `conversation:${conversationId}`, from: handle, to } : null;
  }

  /**
   * How many agents are set to one of `prefix`'s models, once any pass under way is
   * done; null when nobody can say. What a pass moved does not tell who it left: a
   * busy agent, or one on a model this process never saw served, stays put.
   */
  async countOn(prefix: string): Promise<number | null> {
    await this.running;
    const agents = await this.listAgents();
    return (
      agents?.filter((agent) => agentModelHandle(agent)?.startsWith(`${prefix}/`)).length ?? null
    );
  }

  private async listAgents(): Promise<Record<string, unknown>[] | null> {
    const response = await this.deps
      .request({
        type: "agent_list",
        request_id: `bff-fallback-${this.deps.newRequestId()}`,
        query: { limit: 100 },
      })
      .catch((error: unknown) => {
        this.deps.log?.(`Model fallback: agent_list failed (${errorMessage(error)})`);
        return null;
      });
    const agents = (response as { agents?: unknown } | null)?.agents;
    return Array.isArray(agents) ? agents : null;
  }

  private async healNow(reason: string): Promise<FallbackMove[]> {
    const to = this.usableDefault();
    if (!to) return [];
    if (!this.deps.sight.isLoaded() || this.observed.size === 0) return [];

    const agents = (await this.listAgents()) ?? [];

    const moves: FallbackMove[] = [];
    for (const agent of agents) {
      const agentId = typeof agent.id === "string" ? agent.id : "";
      const from = agentModelHandle(agent);
      if (!agentId || !from) continue;
      if (from === to) continue;
      // The only thing that makes a handle eligible: it was served, and is not now.
      if (!this.observed.has(from) || isHandleServed(this.deps.sight, from)) continue;
      if (this.deps.busy(agentId)) continue;
      const moved = await this.move({ agent_id: agentId, conversation_id: "default" }, from, to);
      if (moved) moves.push({ scope: `agent:${agentId}`, from, to });
    }

    if (moves.length > 0) {
      const detail = moves.map((move) => `${move.from} → ${move.to}`).join("; ");
      this.deps.log?.(`Model fallback (${reason}): ${moves.length} agent(s) moved — ${detail}`);
    }
    return moves;
  }

  /** The switch itself: the picker's own payload, so one shape writes a scope's model. */
  private async move(
    runtime: { agent_id: string; conversation_id: string },
    from: string,
    to: string,
  ): Promise<boolean> {
    const response = await this.deps
      .request({
        type: "update_model",
        request_id: `bff-fallback-${this.deps.newRequestId()}`,
        runtime,
        // By handle alone on purpose: a handle the catalog has no entry for is
        // exactly the case here, and inventing an id would be worse.
        payload: { model_handle: to },
      })
      .catch((error: unknown) => {
        this.deps.log?.(
          `Model fallback: could not move ${runtime.agent_id} off ${from} (${errorMessage(error)})`,
        );
        return null;
      });
    if (!response || response.success === false) {
      this.deps.log?.(
        `Model fallback: could not move ${runtime.agent_id} off ${from} (${response?.error ?? "no answer"})`,
      );
      return false;
    }
    return true;
  }

  private rememberConversation(conversationId: string): void {
    this.healedConversations.add(conversationId);
    if (this.healedConversations.size > HEALED_CONVERSATIONS_MAX) {
      const oldest = this.healedConversations.values().next().value;
      if (oldest !== undefined) this.healedConversations.delete(oldest);
    }
  }
}
