import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import type { AppServerInfoResponseMessage } from "@letta-ai/letta-code/app-server-client";
import { AppServerRequestTimeoutError } from "@letta-ai/letta-code/app-server-client";
import type {
  GetTreeResponseMessage,
  WsProtocolMessage,
} from "@letta-ai/letta-code/app-server-protocol";
import {
  type ConversationDeletions,
  deletedConversationRefusal,
} from "../conversations/deletions.ts";
import { errorMessage } from "../errors.ts";
import type { UpstreamConnection, UpstreamState } from "../upstream/connection.ts";
import { type ActiveScope, ActivityTracker } from "./activity.ts";
import { oversizedInlinePictures } from "./attachment-budget.ts";
import { FrameBuffer, frameScopeKey, scopeKeyOf } from "./buffer.ts";
import { withModifiedTimes } from "./file-stat.ts";
import { describeNormalisation, normaliseHistoryResponse } from "./history-images.ts";
import {
  HistoryAbortedError,
  HistoryPageTimeoutError,
  type HistoryPageWire,
  HistoryUnreadableError,
  stitchHistoryPages,
} from "./history-pages.ts";
import { classify, type InFlightEntry, InFlightJournal } from "./inflight.ts";
import {
  ALLOWED_SESSION_COMMANDS,
  type BffConversationArchivedMessage,
  type BffConversationDeletedMessage,
  type BffServerMessage,
  executeCommandViolation,
  FILE_PATH_FIELDS,
  isBffPingCommand,
  isBffResumeCommand,
  isBffWatchingCommand,
  SEQ_FIELD,
  WORKSPACE_ROOT,
  withWebClientPreferences,
  workspaceViolation,
} from "./protocol.ts";
import { RuntimeStartCache, type StartScope, startScopeOf } from "./runtime-start-cache.ts";
import { type Lstat, symlinkViolation } from "./symlink-guard.ts";

export interface RegistryOptions {
  /**
   * Answer a repeat `runtime_start` from what this connection already knows.
   * On by default; `RUNTIME_START_CACHE=off` turns it off — every start then
   * goes upstream and pays for its replay, which is how this worked before.
   */
  cacheRuntimeStart?: boolean;
  /** Clock for the staleness rule; a test waits out a minute without sleeping. */
  cacheNow?: () => number;
  /**
   * The deleted-conversation record (`bff/src/conversations/deletions.ts`). Optional so a test
   * or a lean build can run a registry without it; with it, no command may be addressed to a
   * deleted conversation and the frames that prove a deletion has finished retire its record.
   */
  deletions?: ConversationDeletions;
  /**
   * How long a history request may go unanswered before the BFF re-reads it in smaller pages
   * (`session/history-pages.ts`). A test shrinks it; production wants it long enough that a merely
   * slow conversation is not made to pay for the rescue too.
   */
  historyRescueMs?: number;
}

export interface SessionSocket {
  /**
   * Bun answers a send with a result code (1 accepted, 0 dropped, -1 queued
   * against backpressure) and `void` from anything else, including every test
   * socket. `sendText` reads it for oversized frames only; see there.
   */
  send(data: string): number | void;
  close(code?: number, reason?: string): void;
}

export interface SessionUser {
  email: string;
  /**
   * When the session that opened this socket expires, in Unix seconds. A socket
   * is authenticated once, at its upgrade, so without this an open tab outlives
   * its cookie for as long as it stays open. Absent means never swept.
   */
  exp?: number;
}

/** One in-flight browser request awaiting its id-translated response. */
interface PendingRequest {
  originalId: string;
  /** Remembered only for `get_tree`; see `Session.pendingRequests`. */
  path?: string;
  /**
   * Set only for `conversation_messages_list`, so its response can be bounded
   * for the browser on the way out — see `session/history-images.ts`.
   */
  history?: true;
  /** Set only for `list_memory`; see `mergeMemoryChunk`. */
  memory?: MemoryAccumulator;
}

/** The chunks of a chunked `list_memory` stream, collected until `done`. */
interface MemoryAccumulator {
  entries: unknown[];
  /** The newest chunk's non-entry fields (the memfs flags, `total`). */
  tail: Record<string, unknown>;
  /** Inter-chunk watchdog; armed by the first non-final chunk. */
  timer?: ReturnType<typeof setTimeout>;
}

interface Session {
  id: string;
  user: SessionUser;
  socket: SessionSocket;
  /** Scopes this session cares about; empty means "everything". */
  scopes: Set<string>;
  /**
   * BFF request ids this session is awaiting, mapped to its own original id.
   * `path` is remembered only for `get_tree` requests, so the response
   * handler can resolve entries' absolute paths for a modified/size stat.
   */
  pendingRequests: Map<string, PendingRequest>;
  /**
   * What this session has on screen — the only input to push suppression.
   * Deliberately separate from `scopes` above: that set drives replay and frame
   * fan-out, only ever grows, and treats "none declared yet" as everything,
   * none of which answers "is somebody looking at this right now".
   */
  watching: { scopeKey: string | null; visible: boolean };
  /** Opt-in to pushed remote-pi progress frames — see `broadcastPiProgress`. */
  piWatching: boolean;
  /** Sliding-window timestamps for rate limiting. */
  recentCommands: number[];
  /** Set once the session is throttled, so we complain only once. */
  throttled: boolean;
  /**
   * Set once a fan-out or replay send to this session was dropped by Bun
   * backpressure, so the resync notice and its log line are asked at most once
   * per gap — until its next `__bff_resume`, which is the client acknowledging
   * the gap. Further drops in the same gap only count, and the count joins the
   * log when the gap closes: a locked phone under sustained backpressure drops
   * tens of frames a second, and a line for each would flood a log nothing
   * rotates.
   */
  dropNoticed: boolean;
  /** Drops deduped behind the notice of the current gap, named when it closes. */
  dropsSuppressed: number;
}

/**
 * A client-side render loop once sent ~88,000 commands and drove the
 * app-server to a 2GB heap and a fatal OOM, twice. The app-server applies no
 * backpressure of its own, so the BFF enforces it: a misbehaving browser
 * should degrade itself, never the agent runtime.
 */
const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX_COMMANDS = 120;

/**
 * Frames this big are the ones that can fail to arrive at all, so their send
 * result is worth a log line; anything smaller is not worth the noise.
 */
const LARGE_FRAME_LOG_BYTES = 1_000_000;

/** A history reply carrying more picture bytes than this says how big it was, whether or not anything changed. */
const HISTORY_LOG_BYTES = 4_000_000;
/**
 * How long a history request may go unanswered before it is judged never-coming rather than slow.
 * A healthy conversation answers in about a second; the hung ones never answer at all.
 */
const HISTORY_RESCUE_AFTER_MS = 8_000;
/** One page of a rescue read gets this long before it counts as too big and is halved. */
const HISTORY_RESCUE_PAGE_MS = 20_000;
/**
 * How long the whole rescue may take. The arithmetic has to fit inside the browser's own 120 s wait
 * (`web/src/lib/session-client.ts`): the rescue arms 8 s in, and the deadline is only checked between
 * pages, so one more page may still burn its full 20 s — 120 - 8 - 20 = 92 s is the most it can claim.
 */
const HISTORY_RESCUE_BUDGET_MS = 75_000;

/**
 * Ceiling on the requests one browser session may have in flight.
 *
 * A pending entry is removed when its answer arrives, and upstream does not
 * always answer — the file commands with a malformed field get no response at
 * all — so without a ceiling a desktop tab open for a week keeps one entry per
 * hung request forever. Dropping the oldest only costs a late answer the id
 * translation it would have needed, which is what an orphaned answer is anyway.
 */
const MAX_PENDING_PER_SESSION = 500;

/**
 * Inter-chunk wait for a chunked `list_memory` stream.
 *
 * Upstream sends its chunks back-to-back, so only an aborted stream can sit
 * here out the wait (its loop bails silently when a send fails, sending no
 * error frame) — and then the tab should hear "ended early", not spend its own
 * 30 s request timeout wondering. Kept well under that.
 */
const MEMORY_LIST_IDLE_MS = 15_000;

/**
 * Ceiling on the forwarded starts awaiting their answer across all sessions.
 *
 * Same reason as the per-session ceiling above, one level up: a start that is
 * never answered would otherwise be remembered forever. It is only bookkeeping
 * for the cache, so an eviction costs a later open forwarding upstream — the
 * behaviour this whole feature exists to avoid, never a wrong answer.
 */
const MAX_PENDING_STARTS = 500;

/**
 * Routes frames between many short-lived browser sessions and the one permanent
 * upstream connection.
 *
 * Browser sockets come and go constantly (tab switches, phone sleep, network
 * changes). None of that reaches the app-server: a session closing unregisters
 * it here and nothing else happens. See CLAUDE.md for why that matters.
 */
export class SessionRegistry {
  private readonly sessions = new Map<string, Session>();
  private readonly buffer: FrameBuffer;
  private readonly activity = new ActivityTracker();
  /**
   * Mod-contributed `execute_command` ids the app-server has advertised, learned
   * from `update_device_status.mod_commands`.
   *
   * The app-server's default case routes an unknown id to a mod lookup, so a
   * mod command is real only if the server said it exists. Tracking what was
   * advertised keeps the BFF boundary and the composer palette in step: the
   * browser can run exactly the mod commands it was shown, and nothing else.
   * Cleared when the upstream drops, so a stale list can never outlive the
   * runtime that advertised it; the reconnect forces a fresh device status.
   */
  private readonly advertisedMods = new Set<string>();
  /**
   * Conversations whose runtime this connection has started, with the live state
   * last routed for each — see `runtime-start-cache.ts`.
   */
  private readonly startCache: RuntimeStartCache;
  /**
   * Forwarded `runtime_start`s awaiting their answer, by the BFF request id, so
   * the response can say whether the conversation is now started. Bounded like
   * a session's pending requests: upstream does not always answer.
   */
  private readonly pendingStarts = new Map<string, { scopeKey: string; cwd: string }>();
  /**
   * What went upstream and never came back, kept so a reconnect can retry what is safe to retry and tell
   * the browser about the rest instead of letting every one of them hang out its timeout.
   */
  private readonly inFlight = new InFlightJournal();
  /** Whether a repeat `runtime_start` may be answered here — see `RegistryOptions`. */
  private readonly cachesRuntimeStart: boolean;
  /** The deleted-conversation record, when this registry was given one — see `RegistryOptions`. */
  private readonly deletions?: ConversationDeletions;
  /** See `RegistryOptions.historyRescueMs`. */
  private readonly historyRescueMs: number;
  private requestCounter = 0;

  constructor(
    private readonly upstream: UpstreamConnection,
    frameBufferSize: number,
    private readonly log: (message: string) => void,
    /** Where the workspace is mounted in this process; see `symlink-guard.ts`. */
    private readonly workspaceMount: string = WORKSPACE_ROOT,
    /** Injectable so the guard is testable without a real symlinked tree. */
    private readonly lstat: Lstat = lstatSync,
    options: RegistryOptions = {},
  ) {
    this.buffer = new FrameBuffer(frameBufferSize);
    this.startCache = new RuntimeStartCache(options.cacheNow);
    this.cachesRuntimeStart = options.cacheRuntimeStart ?? true;
    this.deletions = options.deletions;
    this.historyRescueMs = options.historyRescueMs ?? HISTORY_RESCUE_AFTER_MS;
    // Subscribed here rather than passed in from `index.ts`: a registry cannot exist without the connection
    // it is handed, so this seam cannot be quietly missed — and the one that re-sends in-flight work has to
    // wait for the re-subscribe, which is exactly what `onReconnect` means.
    this.upstream.onReconnect(() => this.handleUpstreamReconnected());
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

  /**
   * Whether somebody is looking at this conversation right now: a *visible*
   * session with it on screen. Anything less — a hidden tab, a tab on another
   * conversation, a tab that has not reported yet — does not suppress a push.
   *
   * This used to ask whether any session was merely *subscribed*, which a
   * backgrounded desktop tab stays for hours because it never drops its
   * WebSocket. One open tab therefore suppressed every push, on every device.
   */
  isScopeWatched(scopeKey: string): boolean {
    for (const session of this.sessions.values()) {
      if (session.watching.visible && session.watching.scopeKey === scopeKey) return true;
    }
    return false;
  }

  get latestSeq(): number {
    return this.buffer.latestSeq;
  }

  add(socket: SessionSocket, user: SessionUser): string {
    const id = randomUUID();
    this.sessions.set(id, {
      id,
      user,
      socket,
      scopes: new Set(),
      // Nothing on screen until the client says otherwise, so a session that
      // never reports suppresses nothing.
      watching: { scopeKey: null, visible: true },
      piWatching: false,
      pendingRequests: new Map(),
      recentCommands: [],
      throttled: false,
      dropNoticed: false,
      dropsSuppressed: 0,
    });
    this.log(`Session ${id} opened for ${user.email} (${this.sessions.size} active)`);

    this.sendTo(socket, {
      type: "__bff_hello",
      session_id: id,
      user: { email: user.email },
      upstream: this.upstream.getState(),
      app_server_info: this.upstream.getInfo(),
      latest_seq: this.buffer.latestSeq,
      active: this.activity.snapshot(),
    });
    return id;
  }

  /**
   * Drop a browser session. Deliberately does NOT touch the upstream
   * connection: in-flight turns, queued messages and pending approvals all
   * belong to the BFF's connection and must survive.
   */
  remove(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    for (const pending of session.pendingRequests.values()) clearTimeout(pending.memory?.timer);
    this.inFlight.settleSession(sessionId);
    this.sessions.delete(sessionId);
    this.log(`Session ${sessionId} closed (${this.sessions.size} active)`);
  }

  /**
   * Close every browser socket. Browser side only, like `remove`: the upstream
   * connection and everything running on it are untouched. The sockets' own
   * close handlers do the bookkeeping.
   */
  closeAll(code: number, reason: string): number {
    return this.closeWhere(() => true, code, reason);
  }

  /** Close the sockets whose session has run out; see `SessionUser.exp`. */
  closeExpired(nowSeconds: number, code: number, reason: string): number {
    return this.closeWhere(
      (user) => user.exp !== undefined && user.exp <= nowSeconds,
      code,
      reason,
    );
  }

  private closeWhere(match: (user: SessionUser) => boolean, code: number, reason: string): number {
    let closed = 0;
    for (const session of [...this.sessions.values()]) {
      if (!match(session.user)) continue;
      try {
        session.socket.close(code, reason);
      } catch {
        // Already gone; its close handler has run or is about to.
      }
      closed += 1;
    }
    return closed;
  }

  /** Conversations with a turn in progress, across the whole app-server. */
  activeScopes(): ActiveScope[] {
    return this.activity.snapshot();
  }

  /** Handle one raw text message from a browser session. */
  handleSessionMessage(sessionId: string, raw: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.sendTo(session.socket, { type: "__bff_error", message: "Malformed JSON" });
      return;
    }

    // The liveness probe answers here, ahead of the rate limit below: a session whose command budget is
    // spent still has to be able to ask whether its socket works, and a pong is not work. Neither frame
    // is forwarded, journalled or sequenced — see `BffPingCommand`.
    if (isBffPingCommand(parsed)) {
      this.sendTo(session.socket, { type: "__bff_pong" });
      return;
    }

    if (isBffResumeCommand(parsed)) {
      void this.handleResume(session, parsed.from_seq, parsed.scopes);
      return;
    }

    if (isBffWatchingCommand(parsed)) {
      session.watching = {
        scopeKey: parsed.scope
          ? scopeKeyOf(parsed.scope.agent_id, parsed.scope.conversation_id)
          : null,
        visible: parsed.visible,
      };
      if (parsed.pi !== undefined) session.piWatching = parsed.pi;
      return;
    }

    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as { type?: unknown }).type !== "string"
    ) {
      this.sendTo(session.socket, { type: "__bff_error", message: "Missing command type" });
      return;
    }

    const command = parsed as Record<string, unknown> & { type: string; request_id?: unknown };

    if (this.isRateLimited(session)) {
      this.sendTo(session.socket, {
        type: "__bff_error",
        message: `Rate limit exceeded: more than ${RATE_LIMIT_MAX_COMMANDS} commands in ${
          RATE_LIMIT_WINDOW_MS / 1000
        }s. Slow down and retry.`,
        ...(typeof command.request_id === "string" ? { request_id: command.request_id } : {}),
      });
      return;
    }

    // A message carrying more inline pictures than a history reply can hold is refused here rather
    // than written: past that size the app-server never answers that conversation's history again,
    // so forwarding it would take the conversation away from the user for good. The web composer
    // encodes far under this; this guard is the boundary for every client that comes through here.
    if (command.type === "input") {
      const tooBig = oversizedInlinePictures(command);
      if (tooBig) {
        console.warn(`[bff] refused an input with oversized inline pictures: ${tooBig}`);
        this.sendTo(session.socket, {
          type: "__bff_error",
          message: tooBig,
          code: "attachment_too_large",
          ...(typeof command.request_id === "string" ? { request_id: command.request_id } : {}),
        });
        return;
      }
    }

    if (!ALLOWED_SESSION_COMMANDS.has(command.type)) {
      this.sendTo(session.socket, {
        type: "__bff_error",
        message: `Command "${command.type}" is not permitted from a browser session`,
        ...(typeof command.request_id === "string" ? { request_id: command.request_id } : {}),
      });
      return;
    }

    // A deleted conversation is gone, not merely hidden: a stale tab on a device that has not
    // refreshed may still address it, and nothing it sends may reach the app-server — not a
    // message, not a rename, not a history read. The list filter is what it looks like; this is
    // what it is.
    if (this.deletions) {
      const refusal = deletedConversationRefusal(command, this.deletions);
      if (refusal) {
        this.sendTo(session.socket, {
          type: "__bff_error",
          code: "conversation_deleted",
          message: refusal,
          ...(typeof command.request_id === "string" ? { request_id: command.request_id } : {}),
        });
        return;
      }
    }

    if (command.type === "execute_command") {
      const violation = executeCommandViolation(command.command_id, this.advertisedMods);
      if (violation) {
        this.sendTo(session.socket, {
          type: "__bff_error",
          message: violation,
          ...(typeof command.request_id === "string" ? { request_id: command.request_id } : {}),
        });
        return;
      }
    }

    // The app-server imposes no root on file operations, so the workspace
    // boundary is enforced here or nowhere.
    const violation = workspaceViolation(command);
    if (violation) {
      this.sendTo(session.socket, {
        type: "__bff_error",
        message: violation,
        ...(typeof command.request_id === "string" ? { request_id: command.request_id } : {}),
      });
      return;
    }

    // Lexical containment is not enough: a symlink inside /work resolves
    // outside it while looking perfectly ordinary to the check above, and the
    // app-server follows links without resolving them.
    const symlink = this.symlinkEscapeFor(command);
    if (symlink) {
      this.sendTo(session.socket, {
        type: "__bff_error",
        message: symlink,
        ...(typeof command.request_id === "string" ? { request_id: command.request_id } : {}),
      });
      return;
    }

    if (!this.upstream.isReady()) {
      // Truthful, and now classifiable: nothing was written to the socket, so whatever this command would
      // have changed certainly did not change. `not_sent` is what lets the browser offer a resend without
      // any question about whether the first one landed.
      this.sendTo(session.socket, {
        type: "__bff_error",
        code: "not_sent",
        message: "App-server is not connected",
        ...(typeof command.request_id === "string" ? { request_id: command.request_id } : {}),
      });
      return;
    }

    // Track the scope so replays can be narrowed to what this session shows.
    const scopeKey = frameScopeKey(command as unknown as WsProtocolMessage);
    if (scopeKey) session.scopes.add(scopeKey);

    // A repeat start for a runtime this connection already has is answered here
    // rather than forwarded — see `runtime-start-cache.ts` for what makes that
    // safe, and for why the live-state frames travel with the answer.
    const repeatStart = this.cachesRuntimeStart
      ? startScopeOf(command, scopeKeyOf)
      : (null as StartScope | null);
    if (repeatStart && this.answerRuntimeStart(session, command, repeatStart)) return;

    // Opt the conversation into the async AskUserQuestion tool before anything
    // else touches the frame (see `withWebClientPreferences`).
    const outbound: Record<string, unknown> = withWebClientPreferences({ ...command });
    // Remember a start the cache could answer for, if it succeeds — remember it
    // *now*, not when it is answered: upstream replays the state before it
    // answers, so the frames of this very start's replay arrive here first and
    // would otherwise be thrown away, which is the difference between the next
    // open being free and the open after that one being free. A start answered
    // with failure is forgotten again on its response; one that is never answered
    // had nothing replayed for it.
    if (repeatStart) {
      this.startCache.remember(
        repeatStart.scopeKey,
        repeatStart.cwd,
        this.upstream.getGeneration(),
      );
    }
    if (typeof command.request_id === "string") {
      this.requestCounter += 1;
      const bffRequestId = `bff-${session.id.slice(0, 8)}-${this.requestCounter}`;
      session.pendingRequests.set(bffRequestId, {
        originalId: command.request_id,
        ...(command.type === "get_tree" && typeof command.path === "string"
          ? { path: command.path }
          : {}),
        ...(command.type === "conversation_messages_list" ? { history: true } : {}),
        ...(command.type === "list_memory"
          ? { memory: { entries: [], tail: {} as Record<string, unknown> } }
          : {}),
      });
      // What it was for, so its response can settle or forget the entry.
      if (command.type === "conversation_messages_list") {
        // An unanswered history page is not slow, it is never coming: past a few megabytes of inline
        // pictures the app-server stops answering that conversation for good. Give it a moment,
        // then read the same window in pages small enough to be answered.
        this.armHistoryRescue(session, bffRequestId, command);
      }
      if (repeatStart) {
        this.pendingStarts.set(bffRequestId, repeatStart);
        while (this.pendingStarts.size > MAX_PENDING_STARTS) {
          const oldest = this.pendingStarts.keys().next();
          if (oldest.done) break;
          this.pendingStarts.delete(oldest.value);
        }
      }
      while (session.pendingRequests.size > MAX_PENDING_PER_SESSION) {
        const oldest = session.pendingRequests.keys().next();
        if (oldest.done) break;
        clearTimeout(session.pendingRequests.get(oldest.value)?.memory?.timer);
        // The journal goes with it: without this a request the session has already forgotten stays on the
        // retry list, and its eventual answer arrives with no id translation left to route it.
        this.inFlight.settle(oldest.value);
        session.pendingRequests.delete(oldest.value);
      }
      outbound.request_id = bffRequestId;
    }

    try {
      this.upstream.send(outbound as Record<string, unknown> & { type: string });
      // Journaled only once the write succeeded: a frame the socket refused has a known outcome (it never
      // left), and the journal is exactly the set of outcomes this process does not know.
      if (typeof outbound.request_id === "string") {
        const kind = classify(outbound);
        if (kind) {
          this.inFlight.record({
            requestId: outbound.request_id,
            originalId: String(command.request_id),
            sessionId: session.id,
            scopeKey,
            // Only a retry-class entry keeps its frame. An `uncertain` one can never be written again, and
            // this is where a `write_file` body or an `input`'s inline images would sit for nothing.
            ...(kind === "retry"
              ? { frame: outbound as Record<string, unknown> & { type: string } }
              : {}),
            kind,
            sentAt: Date.now(),
          });
        }
      }
    } catch (error) {
      this.sendTo(session.socket, {
        type: "__bff_error",
        code: "not_sent",
        message: errorMessage(error),
        ...(typeof command.request_id === "string" ? { request_id: command.request_id } : {}),
      });
    }
  }

  /**
   * The socket is back and every known scope is re-subscribed: decide what happens to everything that was
   * in flight when it died.
   *
   * Split by `InFlightJournal`: safe frames go out again under the **same** BFF request id — the browser's
   * own id translation in `pendingRequests` is untouched, so the answer that eventually arrives still
   * routes to the tab that asked — and everything else is answered now with `delivery_uncertain` instead
   * of hanging out the browser's 30 s timeout and reporting a lost connection as a failed command. One
   * re-send each: a frame that was already re-sent once and dropped again is reported, not retried twice
   * (the same one-retry rule upstream #5761 uses for the same reason — a second attempt cannot tell
   * "not delivered" from "delivered twice").
   */
  handleUpstreamReconnected(): void {
    const pass = this.inFlight.takeForReconnect(Date.now());
    let uncertain = 0;
    for (const entry of pass.report) {
      // Counted only when the report went out: a session that closed in the meantime was told nothing, and
      // this line is what the container test reads.
      if (this.reportDelivery(entry)) uncertain += 1;
    }
    let reSent = 0;
    for (const entry of pass.resend) {
      try {
        // `frame` is present on every entry the pass put in `resend` (the journal only keeps it for the
        // retry class, and only hands back entries that have one).
        this.upstream.send(entry.frame as Record<string, unknown> & { type: string });
      } catch (error) {
        // The socket died again between the re-subscribe and here. The first write went to a live socket,
        // so the honest answer is still "unknown", not "never sent" — `not_sent` would claim the command
        // did not run, which is exactly what a re-send cannot establish.
        if (this.reportDelivery(entry)) uncertain += 1;
        this.log(`In-flight re-send failed: ${errorMessage(error)}`);
        continue;
      }
      this.inFlight.record({ ...entry, resent: true, sentAt: Date.now() });
      reSent += 1;
    }
    const parts = [`${reSent} re-sent`, `${uncertain} uncertain`];
    if (pass.expired) parts.push(`${pass.expired} past their TTL`);
    if (pass.stale) parts.push(`${pass.stale} already timed out`);
    if (!reSent && !uncertain) return;
    // The scope keys are what the operator greps for when a message goes missing: they say which
    // conversation the journal was holding work for.
    const scopes = new Set<string>();
    for (const entry of [...pass.resend, ...pass.report])
      scopes.add(entry.scopeKey ?? "(unscoped)");
    this.log(
      `retry-after-close: ${parts.join(", ")} (${[...scopes].slice(0, 4).join(", ")}${scopes.size > 4 ? ` +${scopes.size - 4} more` : ""})`,
    );
  }

  /**
   * Tell the tab that asked that its command's outcome is not knowable, under the id it asked with. No
   * message if the tab is gone — nobody is waiting, and its next resume replays whatever did happen.
   *
   * Returns whether the tab was told, so the tally counts reports and not intentions. This is only ever
   * "unknown": the verdict that a frame never left is made at send time, never here.
   */
  private reportDelivery(entry: InFlightEntry): boolean {
    const session = this.sessions.get(entry.sessionId);
    if (!session) return false;
    // The pending entry goes away with the report: a late answer from the re-sent frame still translates
    // through it, so it is dropped only for the ones this method has answered for good.
    session.pendingRequests.delete(entry.requestId);
    this.sendTo(session.socket, {
      type: "__bff_error",
      code: "delivery_uncertain",
      request_id: entry.originalId,
      message:
        "The app-server connection dropped before it confirmed this. It may or may not have run.",
    });
    return true;
  }

  /**
   * The symlink refusal for a path-bearing command, or null.
   *
   * Only runs for paths already known to be under the workspace root — a path
   * outside it was refused above. `workspaceMount` is where the BFF's read-only
   * bind of the same host directory is mounted; it defaults to the workspace
   * root itself, which is correct in the container.
   */
  private symlinkEscapeFor(command: Record<string, unknown> & { type: string }): string | null {
    const field = FILE_PATH_FIELDS.get(command.type);
    if (!field) return null;
    const raw = command[field];
    if (typeof raw !== "string" || raw === "") return null;
    if (raw !== WORKSPACE_ROOT && !raw.startsWith(`${WORKSPACE_ROOT}/`)) return null;
    return symlinkViolation(raw, this.workspaceMount, this.lstat);
  }

  /** Handle one frame arriving from the app-server. */
  handleUpstreamFrame(frame: WsProtocolMessage): void {
    if (this.activity.observe(frame)) this.broadcastActivity();
    this.rememberAdvertisedMods(frame);
    // Order is the point: retirement decides from what the **store** lists, so it reads the frame
    // as it arrived; only then is the frame narrowed for the browsers, so no device ever sees a
    // deleted conversation in a list — not even on a cold load before it has read the record.
    if (this.deletions) {
      this.retireDeletions(frame);
      frame = this.deletions.filterListFrame(frame);
    }

    const requestId = (frame as { request_id?: unknown }).request_id;

    // A correlated response belongs to exactly one session.
    if (typeof requestId === "string") {
      if (frame.type === "runtime_start_response") {
        this.settleStart(requestId, frame as { success?: unknown });
      }
      for (const session of this.sessions.values()) {
        const pending = session.pendingRequests.get(requestId);
        if (pending === undefined) continue;
        // A memory listing arrives as a chunk stream under one id; collect it
        // here instead of settling on the first chunk (see `mergeMemoryChunk`).
        if (pending.memory !== undefined && frame.type === "list_memory_response") {
          this.mergeMemoryChunk(
            session,
            requestId,
            pending,
            // SAFETY: a frame arriving from the app-server is JSON-decoded; the
            // wire shape of `list_memory_response` is a plain field bag.
            frame as unknown as Record<string, unknown>,
          );
          return;
        }
        session.pendingRequests.delete(requestId);
        this.inFlight.settle(requestId);

        const reply = (relayed: WsProtocolMessage): void =>
          this.sendTo(session.socket, {
            ...relayed,
            request_id: pending.originalId,
          } as unknown as BffServerMessage);

        if (pending.path !== undefined && frame.type === "get_tree_response") {
          // The sizes and times are read off the BFF's own mount, off the event
          // loop. A correlated reply has no order to keep with other frames, so
          // it simply goes out when the reads are done — or as it arrived, if
          // they fail.
          void withGetTreeModifiedTimes(frame, pending.path).then(reply, () => reply(frame));
        } else if (pending.history && frame.type === "conversation_messages_list_response") {
          // The one place a history page is bounded for the browser: an old
          // conversation can hold tens of megabytes of inline pictures, and a
          // frame that size is what makes the transcript never arrive at all
          // (LET-29). Nothing is stored here, and a normalisation that fails
          // forwards the page as it came rather than losing it.
          void normaliseHistoryResponse(frame as unknown as Record<string, unknown>)
            .then(({ frame: bounded, report }) => {
              // Two reasons to say something: the page went through a change on
              // the way out, or it is big enough that a browser may not get it at
              // all — the size is the only clue to the second one, and the ticket
              // this change exists for is a page that failed with nothing logged.
              const decodedImages = (report.imagesIn * 3) / 4;
              if (report.replaced > 0 || report.dropped > 0 || decodedImages > HISTORY_LOG_BYTES) {
                this.log(`History reply for one conversation: ${describeNormalisation(report)}.`);
              }
              reply(bounded as WsProtocolMessage);
            })
            .catch(() => reply(frame));
        } else {
          reply(frame);
        }
        return;
      }
      // Not a session's response. If we issued the request ourselves, the
      // response is BFF-internal and must stop here: it is not broadcast-worthy,
      // and buffering it would replay whole file contents (a `read_file`
      // response) to sessions that never asked. See
      // `UpstreamConnection.isInternalRequest`.
      if (this.upstream.isInternalRequest(requestId)) return;
      // A memory chunk nobody claims — the tab went away mid-stream, or the
      // idle watchdog settled it — stops here too: it carries one agent's
      // memory contents, so broadcasting or buffering it is the exposure this
      // whole merge exists to prevent, same reasoning as the `read_file`
      // comment above.
      if (frame.type === "list_memory_response") return;

      // Otherwise the session that asked has gone away. Fall through: some
      // frames carry a request_id and are still broadcast-worthy, and an
      // orphaned response is harmless to buffer.
    }

    // Unsolicited frame: sequence it, buffer it for resume, fan it out.
    const scopeKey = frameScopeKey(frame);
    if (scopeKey) {
      // The live-only state a replay would have re-emitted, kept per conversation
      // so a repeat start can be answered here. Frames are kept before any start
      // succeeded, because a start's own replay reaches this line before its
      // response does.
      if (frame.type === "turn_finished") {
        // Upstream evicts the idle runtime at the end of every turn, and lettuce
        // sends neither workspace sandbox nor execution settings to hold it up,
        // so from here nothing about this conversation is known — including an
        // approval that was still waiting on it.
        this.startCache.forget(scopeKey);
      } else if (frame.type === "control_request") {
        // An approval waiting on a human: the replay is what re-delivers that
        // card, so a conversation with one outstanding is not ours to answer.
        this.startCache.askApproval(scopeKey);
      } else {
        this.startCache.noteFrame(scopeKey, frame, this.upstream.getGeneration());
      }
    }
    const buffered = this.buffer.append(frame, scopeKey);
    // Serialised once, however many tabs are open: a streaming turn is hundreds
    // of frames a second, and this used to be one `JSON.stringify` per tab each.
    const text = JSON.stringify({ ...frame, [SEQ_FIELD]: buffered.seq });

    for (const session of this.sessions.values()) {
      if (scopeKey && session.scopes.size > 0 && !session.scopes.has(scopeKey)) {
        continue;
      }
      if (this.sendText(session.socket, text) === 0) {
        this.noteDroppedSend(session, buffered.seq, text.length);
      }
    }
  }

  /**
   * Answer a repeat `runtime_start` locally, or return false to forward it.
   *
   * The reply is the frames the replay was for, then the response the browser is
   * waiting on — in that order, so the live state is already correct by the time
   * the open unblocks. `answered_from_cache` says so on the frame: the thing to
   * check on prod is "no `runtime_start` reached the app-server", and that is
   * only visible from the browser side if the answer admits where it came from.
   */
  /**
   * Watch a history request the BFF just forwarded, and answer it from paged reads if upstream
   * goes quiet. See `session/history-pages.ts` for why an unanswered page is never just slow.
   */
  private armHistoryRescue(
    session: Session,
    requestId: string,
    command: Record<string, unknown>,
  ): void {
    const conversationId =
      typeof command.conversation_id === "string" ? command.conversation_id : "";
    if (!conversationId) return;
    const timer = setTimeout(() => {
      const pending = session.pendingRequests.get(requestId);
      if (pending === undefined) return;
      void this.rescueHistoryPage(session, requestId, pending, command, conversationId);
    }, this.historyRescueMs);
    // Never the reason the process stays alive.
    timer.unref?.();
  }

  private async rescueHistoryPage(
    session: Session,
    requestId: string,
    pending: PendingRequest,
    command: Record<string, unknown>,
    conversationId: string,
  ): Promise<void> {
    const query = (command.query ?? {}) as { limit?: unknown; before?: unknown };
    const wanted = Number.isFinite(Number(query.limit)) ? Math.max(1, Number(query.limit)) : 25;
    const before = typeof query.before === "string" && query.before ? query.before : null;
    try {
      const stitched = await stitchHistoryPages(
        conversationId,
        async (pageQuery) => {
          // The browser may have gone away, or upstream answered the original while pages were
          // coming. Either way stop reading: every page of a heavy conversation is a real store read,
          // and `registry.remove` does not clear this session's pending entries, so identity alone
          // would not notice a closed socket.
          if (!this.sessions.has(session.id)) {
            throw new HistoryAbortedError("the browser went away");
          }
          if (session.pendingRequests.get(requestId) !== pending) {
            throw new HistoryAbortedError("no longer waiting for this history");
          }
          this.requestCounter += 1;
          try {
            return (await this.upstream.request<WsProtocolMessage>(
              {
                type: "conversation_messages_list",
                request_id: `bff-rescue-${this.requestCounter}`,
                conversation_id: conversationId,
                query: pageQuery,
              },
              HISTORY_RESCUE_PAGE_MS,
            )) as unknown as HistoryPageWire;
          } catch (pageError) {
            // Only the rescue's own clock running out is evidence about size. A socket that is down
            // says something about the app-server, and a conversation must never be told its history
            // is unreadable because the connection blinked. The name is upstream's own
            // (`AppServerRequestTimeoutError`, exported by the app-server client this BFF already
            // imports elsewhere).
            if (pageError instanceof AppServerRequestTimeoutError) {
              throw new HistoryPageTimeoutError(
                `a page asking for ${JSON.stringify(pageQuery)} ran out its ${HISTORY_RESCUE_PAGE_MS} ms`,
              );
            }
            throw pageError;
          }
        },
        wanted,
        before,
        // The browser gives up at its own timeout; reading past that is reading for nobody.
        Date.now() + HISTORY_RESCUE_BUDGET_MS,
      );
      // Upstream may have answered the original in the meantime; then it owns the answer.
      if (session.pendingRequests.get(requestId) !== pending) return;
      // The request is finished as far as this process is concerned. Settling the journal is what
      // stops a reconnect from re-sending the read that is known not to answer, and from calling a
      // conversation that is already on screen delivery-uncertain; marking the id internal is what
      // makes the doomed original — if it ever arrives — drop here instead of reaching every session.
      session.pendingRequests.delete(requestId);
      this.inFlight.settle(requestId);
      this.upstream.markInternal(requestId);
      this.log(
        `History for one conversation never came as one page: ${stitched.messages.length} message(s) ` +
          `of ${(stitched.bytes / 1_000_000).toFixed(1)} MB arrived in ${stitched.pages} page(s) of at ` +
          `most ${stitched.finalLimit}${stitched.capped ? ", cut at the reply bound" : ""}.`,
      );
      const composed = {
        type: "conversation_messages_list_response",
        success: true,
        messages: stitched.messages,
        has_more: stitched.has_more,
        next_before: stitched.next_before,
      };
      void normaliseHistoryResponse(composed)
        .then(({ frame: bounded }) =>
          this.sendTo(session.socket, {
            ...bounded,
            request_id: pending.originalId,
          } as unknown as BffServerMessage),
        )
        .catch(() =>
          this.sendTo(session.socket, {
            ...composed,
            request_id: pending.originalId,
          } as unknown as BffServerMessage),
        );
    } catch (error) {
      if (error instanceof HistoryUnreadableError && !error.sizeSuspected) {
        // The app-server could not be asked, which is not the conversation's fault. Leave the request
        // journaled so a reconnect re-sends the read that may well answer: settling it here would
        // cancel the one thing that recovers it, and telling a person their own messages are too big
        // would blame them for our connection. A socket that is down fails instantly, so this is the
        // path a mid-rescue disconnect lands on once the halving has burned through 5, 2, 1.
        this.log(
          `History rescue for conversation ${conversationId} gave up without an answer: ${error.message}.`,
        );
        return;
      }
      const unreadable = error instanceof HistoryUnreadableError;
      if (session.pendingRequests.get(requestId) === pending) {
        // Giving up is still finishing. Nobody is waiting on an answer this process will send, so the
        // request is closed: settling the journal stops a reconnect from re-sending the read that is
        // known not to answer, and claiming the id internal is what keeps the doomed original — which
        // this rescue assumes may still turn up — out of every other session's replay. Without this
        // the request stays open and a late huge frame is broadcast.
        session.pendingRequests.delete(requestId);
        this.inFlight.settle(requestId);
        this.upstream.markInternal(requestId);
        if (unreadable && this.sessions.has(session.id)) {
          // The one case the browser is still there to be told: the conversation did not answer even
          // one message within its own clock, and its wait would otherwise end in a plain timeout
          // with no reason in it.
          this.sendTo(session.socket, {
            type: "__bff_error",
            request_id: pending.originalId,
            message:
              "That conversation has a message too big to be read, on its own or in pages. " +
              "Its history cannot be shown until that message is gone.",
          });
        }
      }
      this.log(
        unreadable
          ? `Conversation ${conversationId} did not answer even one message at a time within its own ` +
              "clock: its history is unusable until the oversized message is removed."
          : `History rescue for conversation ${conversationId} stopped: ${
              error instanceof Error ? error.message : String(error)
            }.`,
      );
    }
  }

  private answerRuntimeStart(
    session: Session,
    command: Record<string, unknown>,
    scope: StartScope,
  ): boolean {
    const frames = this.startCache.replayFor(
      scope.scopeKey,
      scope.cwd,
      this.upstream.getGeneration(),
    );
    if (frames === null) return false;
    for (const frame of frames) {
      // SAFETY: a frame routed from upstream is exactly what a browser session is
      // fed everywhere else in this class; the union type is a boundary, not a
      // transformation.
      this.sendTo(session.socket, frame as unknown as BffServerMessage);
    }
    this.sendTo(session.socket, {
      type: "runtime_start_response",
      ...(typeof command.request_id === "string" ? { request_id: command.request_id } : {}),
      success: true,
      runtime: { agent_id: command.agent_id, conversation_id: command.conversation_id },
      created: { agent: false, conversation: false },
      answered_from_cache: true,
    });
    this.log(
      `Answered a repeat runtime_start for ${scope.scopeKey} from cache ` +
        `(${frames.length} live-state frames, no replay)`,
    );
    return true;
  }

  /**
   * A forwarded start was answered: remember the conversation as started, or
   * forget it. Only an explicit `success: false` is a failure — the response does
   * not promise the field, and a missing one means nothing went wrong.
   */
  private settleStart(requestId: string, frame: { success?: unknown }): void {
    const pending = this.pendingStarts.get(requestId);
    if (pending === undefined) return;
    this.pendingStarts.delete(requestId);
    // Only an explicit refusal is a failure — the response type does not promise
    // the field, and a missing one means nothing went wrong. The conversation is
    // already remembered from the moment the start was forwarded.
    if (frame.success === false) this.startCache.forget(pending.scopeKey);
  }

  /**
   * Fold one `list_memory_response` chunk into its browser request.
   *
   * Upstream streams a memory listing five entries per frame, all under the
   * same request id, `done: true` only on the last (letta-code
   * `src/websocket/listener/commands/memory.ts`, `CHUNK_SIZE`). The SPA's
   * contract is one request, one response — and chunks left over from a
   * request settled on the first frame used to fall through to the unsolicited
   * path, broadcasting a whole agent's memory to every open tab and into the
   * replay buffer. So the request stays pending until the stream says it is
   * done, and then exactly one merged frame is relayed.
   */
  private mergeMemoryChunk(
    session: Session,
    requestId: string,
    pending: PendingRequest,
    frame: Record<string, unknown>,
  ): void {
    const acc = pending.memory as MemoryAccumulator;
    if (frame.success === false) {
      this.settleMemoryListing(session, requestId, pending, frame);
      return;
    }
    const tail = { ...frame };
    delete tail.entries;
    delete tail.request_id;
    acc.tail = tail;
    const chunk = Array.isArray(frame.entries) ? frame.entries : [];
    if (frame.done !== true) {
      acc.entries.push(...chunk);
      clearTimeout(acc.timer);
      acc.timer = setTimeout(
        () => this.failMemoryListing(session.id, requestId),
        MEMORY_LIST_IDLE_MS,
      );
      acc.timer.unref?.();
      return;
    }
    const entries = [...acc.entries, ...chunk];
    this.settleMemoryListing(session, requestId, pending, {
      ...tail,
      entries,
      done: true,
      total: typeof frame.total === "number" ? frame.total : entries.length,
    });
  }

  /** Relay a memory listing's final frame to its browser and stop pending. */
  private settleMemoryListing(
    session: Session,
    requestId: string,
    pending: PendingRequest,
    response: Record<string, unknown>,
  ): void {
    clearTimeout(pending.memory?.timer);
    session.pendingRequests.delete(requestId);
    this.inFlight.settle(requestId);
    this.sendTo(session.socket, { ...response, request_id: pending.originalId });
  }

  /** The idle watchdog: settle the listing as failed unless it is still ours. */
  private failMemoryListing(sessionId: string, requestId: string): void {
    const session = this.sessions.get(sessionId);
    const pending = session?.pendingRequests.get(requestId);
    if (!session || pending?.memory === undefined) return;
    const { entries, tail } = pending.memory;
    this.settleMemoryListing(session, requestId, pending, {
      ...tail,
      type: "list_memory_response",
      entries,
      done: true,
      // The stream never said `total`; the honest number is how far it got.
      total: entries.length,
      success: false,
      error: "The memory listing ended early.",
    });
  }

  /**
   * Forget everything this registry holds about one conversation, because it has been deleted:
   * the replay window keeps its frames, the activity set its responding flag. Anything that out
   * lives a deleted conversation either leaks or lands on the next conversation to wear the id.
   */
  dropScope(agentId: string, conversationId: string): void {
    const scopeKey = scopeKeyOf(agentId, conversationId);
    this.buffer.dropScope(scopeKey);
    this.activity.forget(scopeKey);
    // A journaled command is re-sent verbatim on the next reconnect, and a cached `runtime_start`
    // answers one without asking upstream — either would reach, or be answered about, a
    // conversation the person deleted, and after a restart the id may belong to a new one. And the
    // permanent connection owner-syncs every scope it still remembers, with
    // `resume_interrupted_turn: true`, so a deleted conversation left in that set would be synced
    // (and its interrupted turn resumed) after every reconnect.
    this.startCache.forget(scopeKey);
    this.upstream.forgetScope(scopeKey);
    // Answer the tabs that asked, the way the reconnect pass does: their command will never be
    // re-sent, and silence from the BFF reads to the browser as a timeout.
    for (const entry of this.inFlight.dropScope(scopeKey)) {
      const session = this.sessions.get(entry.sessionId);
      if (!session) continue;
      session.pendingRequests.delete(entry.requestId);
      this.sendTo(session.socket, {
        type: "__bff_error",
        request_id: entry.originalId,
        message: "That conversation was deleted, so this was not sent.",
      });
    }
  }

  /**
   * Retire deleted-conversation records from what the app-server just said, and tell every browser
   * to re-read the record for the ones that went. A tab open across an app-server restart would
   * otherwise keep filtering with a record the BFF has dropped — and since ids are handed out
   * again, that tab would hide a live conversation wearing the reused id.
   */
  private retireDeletions(frame: WsProtocolMessage): void {
    if (!this.deletions) return;
    const notify = (retired: string[]): void => {
      for (const id of retired) this.broadcastConversationDeleted(id);
    };
    if (frame.type === "conversation_list_response") {
      const items = (frame as { conversations?: unknown }).conversations;
      if (!Array.isArray(items)) return;
      const agentIds = new Set<string>();
      const ids = new Set<string>();
      for (const raw of items) {
        if (!raw || typeof raw !== "object") continue;
        const item = raw as { id?: unknown; agent_id?: unknown };
        if (typeof item.id === "string") ids.add(item.id);
        if (typeof item.agent_id === "string") agentIds.add(item.agent_id);
      }
      for (const agentId of agentIds) {
        notify(this.deletions.retireIfGone(agentId, [...ids]));
      }
      return;
    }
    if (frame.type === "conversation_create_response") {
      const created = (frame as { conversation?: { id?: unknown } }).conversation;
      if (typeof created?.id === "string" && this.deletions.retireIfReused(created.id)) {
        this.broadcastConversationDeleted(created.id);
      }
    }
  }

  /**
   * Tell every browser a conversation is gone, so the other devices lose it from their open lists
   * now rather than at their next fetch. The browser's answer is to re-read the BFF's record (this
   * frame is a nudge, not the data), which is also what stops a retired record from hiding a
   * conversation that has reused the id.
   */
  broadcastConversationDeleted(conversationId: string): void {
    const text = JSON.stringify({
      type: "__bff_conversation_deleted",
      conversation_id: conversationId,
    } satisfies BffConversationDeletedMessage);
    for (const session of this.sessions.values()) this.sendText(session.socket, text);
  }

  /**
   * Tell every browser the auto-archive sweep archived a conversation, so open lists
   * drop it without a reload (`agents/auto-archive.ts`). The same shape as the delete
   * nudge: it says "look again", and the refetch is the truth.
   */
  broadcastConversationArchived(conversationId: string): void {
    const text = JSON.stringify({
      type: "__bff_conversation_archived",
      conversation_id: conversationId,
    } satisfies BffConversationArchivedMessage);
    for (const session of this.sessions.values()) this.sendText(session.socket, text);
  }

  /**
   * Fold the mod command list out of a device-status frame into the allowlist
   * input. Only string `id`s count; a malformed payload advertises nothing.
   */
  private rememberAdvertisedMods(frame: WsProtocolMessage): void {
    if (frame.type !== "update_device_status") return;
    const mods = (frame as { device_status?: { mod_commands?: unknown } }).device_status
      ?.mod_commands;
    if (!Array.isArray(mods)) return;
    for (const raw of mods) {
      if (!raw || typeof raw !== "object") continue;
      const id = (raw as { id?: unknown }).id;
      if (typeof id === "string" && id) this.advertisedMods.add(id);
    }
  }

  /** Every session gets the whole set, whatever conversation it has open. */
  private broadcastActivity(): void {
    const message = { type: "__bff_activity" as const, active: this.activity.snapshot() };
    const text = JSON.stringify(message);
    for (const session of this.sessions.values()) this.sendText(session.socket, text);
  }

  /**
   * Push one remote-pi run's facts to the sessions that opted in with
   * `__bff_watching {pi: true}`. The facts arrive as a factory and are only
   * built when somebody is watching — the expensive part (the liveView tail
   * read) never runs for a deployment where nobody looks at pi runs.
   * Errors are swallowed: a broken frame is worse than a missing one, and the
   * browser's slow re-sync is the safety net.
   */
  async broadcastPiProgress(
    facts: () => Record<string, unknown> | null | Promise<Record<string, unknown> | null>,
  ): Promise<void> {
    const targets: Session[] = [];
    for (const session of this.sessions.values()) {
      if (session.piWatching) targets.push(session);
    }
    if (targets.length === 0) return;
    let payload: Record<string, unknown> | null;
    try {
      payload = await facts();
    } catch {
      return;
    }
    if (!payload) return;
    const message: BffServerMessage = { type: "__bff_pi_progress", ...payload };
    const text = JSON.stringify(message);
    for (const session of targets) this.sendText(session.socket, text);
  }

  broadcastUpstreamState(state: UpstreamState, info: AppServerInfoResponseMessage | null): void {
    // With the upstream gone nothing is known to be running; the reconnect's
    // forced device-status replay rebuilds the set.
    if (state !== "connected") {
      this.advertisedMods.clear();
      // Same reason one level down: after a reconnect the app-server may have
      // restarted, so no earlier start is believed, and no live state from
      // before it is current.
      this.startCache.clear();
      this.pendingStarts.clear();
    }
    if (state !== "connected" && this.activity.clear()) this.broadcastActivity();
    const text = JSON.stringify({
      type: "__bff_upstream_state",
      state,
      app_server_info: info,
    });
    for (const session of this.sessions.values()) this.sendText(session.socket, text);
  }

  private async handleResume(
    session: Session,
    fromSeq: number | null,
    scopes: { agent_id: string; conversation_id: string }[] | undefined,
  ): Promise<void> {
    // The resume is this session acknowledging the gap: a drop after it is a
    // fresh one, and the notice may be asked again. The deduped drops of the
    // closing gap still get their count on the record here.
    if (session.dropNoticed && session.dropsSuppressed > 0) {
      this.log(
        `Session ${session.id} lost ${session.dropsSuppressed} more frame(s) since the ` +
          "resync notice before resuming",
      );
    }
    session.dropNoticed = false;
    session.dropsSuppressed = 0;
    if (scopes) {
      session.scopes = new Set(scopes.map((s) => scopeKeyOf(s.agent_id, s.conversation_id)));
    }

    const scopeKeys = session.scopes.size > 0 ? session.scopes : undefined;
    const result = this.buffer.replayFrom(fromSeq, scopeKeys);

    this.sendTo(session.socket, {
      type: "__bff_resume_result",
      from_seq: fromSeq,
      latest_seq: result.latestSeq,
      replayed: result.frames.length,
      resync_required: result.resyncRequired,
    });

    // Yield to the event loop between frames. Without this the whole replay is
    // one synchronous run of JSON.stringify calls, during which no other
    // session gets serviced — a long replay would freeze everyone else for its
    // duration. `setImmediate` keeps the replay ordered while letting queued
    // I/O for other sessions interleave.
    for (const entry of result.frames) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      // The replay now yields, so the session may have gone away mid-way. Its
      // socket is dead and continuing would only churn; the next reconnect
      // replays from wherever the client actually got to.
      if (!this.sessions.has(session.id)) return;
      const replayed = JSON.stringify({
        ...entry.frame,
        [SEQ_FIELD]: entry.seq,
      });
      if (this.sendText(session.socket, replayed) === 0) {
        this.noteDroppedSend(session, entry.seq, replayed.length);
      }
    }

    if (result.frames.length > 0 || result.resyncRequired) {
      this.log(
        `Session ${session.id} resumed from ${fromSeq}: ` +
          `${result.frames.length} frames replayed` +
          (result.resyncRequired ? ", resync required" : ""),
      );
    }
  }

  /** Sliding window over one session's recent commands. */
  private isRateLimited(session: Session): boolean {
    const now = Date.now();
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    while (session.recentCommands.length > 0 && session.recentCommands[0]! < cutoff) {
      session.recentCommands.shift();
    }

    if (session.recentCommands.length >= RATE_LIMIT_MAX_COMMANDS) {
      if (!session.throttled) {
        session.throttled = true;
        this.log(
          `Session ${session.id} throttled: ${session.recentCommands.length} commands in ` +
            `${RATE_LIMIT_WINDOW_MS / 1000}s (likely a client render loop)`,
        );
      }
      return true;
    }

    session.recentCommands.push(now);
    session.throttled = false;
    return false;
  }

  private sendTo(socket: SessionSocket, message: BffServerMessage | Record<string, unknown>): void {
    this.sendText(socket, JSON.stringify(message));
  }

  /** One already-serialised frame; the fan-outs serialise once and call this per tab. */
  private sendText(socket: SessionSocket, text: string): number | void {
    try {
      const result = socket.send(text);
      // LET-29: a transcript that never loads with nothing in any log is the
      // failure this line exists to end. A frame this big to a browser that is
      // not keeping up is exactly where Bun reports backpressure or a drop, and
      // until now that answer was thrown away with the try block.
      if (text.length > LARGE_FRAME_LOG_BYTES && (result === 0 || result === -1)) {
        this.log(
          `A ${Math.round(text.length / 1024)} KB frame to a browser was ${
            result === 0 ? "dropped" : "queued against backpressure"
          }; that tab may be waiting for a reply it will not get.`,
        );
      }
      return result;
    } catch {
      // A dead browser socket is routine (backgrounded tab). The close handler
      // unregisters it; nothing upstream is affected.
    }
  }

  /**
   * A write to this session was dropped by send backpressure: this tab will not
   * receive this frame, and it cannot tell on its own — the sequence is global,
   * a session only ever receives its own scopes' frames, and a hole in the
   * middle therefore reads as a healthy stream while the socket keeps answering
   * pings. The honest answer is the resync verdict the client already has a
   * path for, asked at most once per session until its next resume. The first
   * drop of a gap is logged whatever its size — LET-29's rule ends the silent
   * loss, not just the loud ones — and every later drop is counted, so the
   * resume reports the whole gap: a bounded trace, never a silent one, and
   * never a line per frame on a stream that drops dozens a second.
   */
  private noteDroppedSend(session: Session, seq: number, bytes: number): void {
    if (session.dropNoticed) {
      session.dropsSuppressed += 1;
      return;
    }
    session.dropNoticed = true;
    this.log(
      `Session ${session.id} lost a ${bytes}-byte frame (seq ${seq}) to send ` +
        "backpressure; told it to resync",
    );
    this.sendTo(session.socket, {
      type: "__bff_resume_result",
      from_seq: null,
      latest_seq: this.buffer.latestSeq,
      replayed: 0,
      resync_required: true,
    });
  }
}

/** Merge real mtimes and sizes into a `get_tree_response`'s entries; see `file-stat.ts`. */
async function withGetTreeModifiedTimes(
  frame: GetTreeResponseMessage,
  root: string,
): Promise<GetTreeResponseMessage> {
  if (!frame.entries) return frame;
  return { ...frame, entries: await withModifiedTimes(root, frame.entries) };
}
