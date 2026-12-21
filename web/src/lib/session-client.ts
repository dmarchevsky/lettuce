import type { WsProtocolMessage } from "@letta-ai/letta-code/app-server-protocol";
import { type AuthProbe, probeAuth } from "./auth-probe.ts";
import type { PiRunFacts } from "./pi.ts";
import {
  type ActivityScope,
  type AppServerInfo,
  type BffError,
  type BffHello,
  type ConnectionState,
  frameSeq,
  isBffControlFrame,
  type RuntimeScope,
  readAppServerInfo,
  type SequencedFrame,
} from "./protocol.ts";

export type LinkState =
  | "connecting"
  | "live"
  | "reconnecting"
  | "resyncing"
  | "offline"
  /** The login expired (Cloudflare Access or ours); retrying cannot fix it. */
  | "signed-out";

export interface SessionClientEvents {
  /** An app-server frame, already de-duplicated and in sequence order. */
  onFrame: (frame: SequencedFrame) => void;
  /** Link or upstream state changed; drives the connection indicator. */
  onStateChange: (link: LinkState, upstream: ConnectionState) => void;
  /** The buffer could not cover the gap — rebuild from conversation history. */
  onResyncRequired: () => void;
  onHello: (hello: BffHello) => void;
  /** The app-server's capability-discovery response changed — hello, or a reconnect. */
  onAppServerInfo: (info: AppServerInfo | null) => void;
  onError: (error: BffError) => void;
  /** Every conversation with a response in progress, app-server wide — hello, then each change. */
  onActivity: (active: ActivityScope[]) => void;
  /** A conversation was deleted, here or on another device; the record is re-read, not assumed. */
  onConversationDeleted: (conversationId: string) => void;
  /** The auto-archive sweep archived this conversation; open lists refetch quietly. */
  onConversationArchived: (conversationId: string) => void;
  /** One remote-pi run's pushed facts — feeds `web/src/lib/pi-live.ts`. */
  onPiProgress: (facts: PiRunFacts) => void;
  /**
   * The login expired: only a page load can sign back in (Cloudflare Access's
   * login needs a top-level navigation). Fired on each failed attempt while
   * signed out, so the caller can reload once the page is visible.
   */
  onAuthExpired: () => void;
}

interface PendingRequest {
  resolve: (message: WsProtocolMessage) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

/**
 * A request the BFF answered with a refusal, carrying what it said about delivery.
 *
 * Two things produce one of these now (LET-42): an *answer* that came back refusing the command, and the
 * close of the socket the answer was owed to — the second is what `rejectAllPending` hands every request
 * still waiting when the link goes, because a socket that is gone will never answer. A timeout stays a
 * plain `Error` with no `code`: the absence of a reply by itself says nothing about whether the command
 * ran, and inventing a verdict there would mark every slow turn as undelivered.
 * `web/src/lib/delivery.ts` turns the code into what a message bubble shows.
 */
export class BffRequestError extends Error {
  constructor(
    message: string,
    readonly code?: "not_sent" | "delivery_uncertain",
  ) {
    super(message);
    this.name = "BffRequestError";
  }
}

const RECONNECT_BASE_MS = 300;
const RECONNECT_MAX_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * The watchdog's clock, in the shape of the upstream one.
 *
 * A phone that backgrounds its tab comes back to a socket the tunnel already dropped: `readyState`
 * says OPEN, `send` succeeds, the message goes nowhere, and the `close` that would have said so lands
 * seconds late or never — which is how LET-42's messages vanished while looking sent. So the client
 * asks, with `__bff_ping`, which the BFF answers by itself (`bff/src/session/registry.ts`), and calls
 * the socket dead on `PONG_DEADLINE_MS` of total silence instead of waiting for a close event. Nothing
 * heartbeats this link today (the BFF's `bff/src/upstream/keepalive.ts` is upstream-only), and the 20 s
 * round trip also keeps the tunnel warm in both directions.
 */
const PING_INTERVAL_MS = 20_000;
const PONG_DEADLINE_MS = 45_000;

/** Injectable so a test drives the watchdog without waiting 20 s for a ping. */
export interface WatchdogTimings {
  pingIntervalMs?: number;
  pongDeadlineMs?: number;
  /** Also test-only: the reconnect backoff's base, so a timing test never sleeps on the real 300 ms. */
  reconnectBaseMs?: number;
}

/**
 * The one command that gets a longer rope (LET-29).
 *
 * A cold first page of an old conversation is the slowest thing the app asks for:
 * the app-server reads every message of a conversation that may hold tens of
 * megabytes of stored pictures, then those bytes have to cross a tunnel. Two
 * minutes of "still loading…" beats a reconnect for a page that would have
 * arrived at thirty-one seconds. Everything else keeps 30 s, because for every
 * other command a slow answer is a hung one.
 */
const REQUEST_TIMEOUTS: Record<string, number> = { conversation_messages_list: 120_000 };
/**
 * How long a single connection attempt gets before it's abandoned and retried.
 *
 * Everything else here is event-driven — `scheduleReconnect` only runs from
 * inside `onclose`. A handshake that hangs (routine right after a laptop
 * wakes from sleep or switches networks: the old route is gone, but nothing
 * tells the browser that) never fires `onopen`, `onerror`, or `onclose` on
 * some platforms, so without this the link sits on "Reconnecting…" forever —
 * the exact bug this timeout exists to close. A page reload "fixes" it only
 * because it discards the whole hung socket and starts over; this makes the
 * client do that to itself.
 */
const CONNECT_TIMEOUT_MS = 8_000;

/**
 * The BFF's "signed out" close code (bff/src/index.ts). A refused upgrade is a
 * bare 1006 to the browser, the same as offline; this one is readable.
 */
const AUTH_REQUIRED_CLOSE_CODE = 4401;

/**
 * Consecutive attempts that never opened before asking `/api/status` why.
 * Cloudflare Access blocks an expired login before the BFF sees it, so no
 * close code can report that — only an ordinary fetch can. One failure is
 * routine (a phone waking up); two in a row is worth one request to find out.
 */
const PROBE_AFTER_FAILED_OPENS = 2;

/**
 * Browser-side connection to the BFF.
 *
 * Designed around the fact that a mobile browser drops its WebSocket whenever
 * the tab is backgrounded. Losing the socket is routine, not an error: the
 * agent keeps working on the server, and on return we replay exactly the frames
 * we missed using the sequence numbers the BFF assigns.
 */
/**
 * The reply timeout one command is given.
 *
 * Exported for its own test (LET-29): the value is a claim about a slow path, and
 * a constant nobody can reach is a constant someone will "tidy" back to 30 s.
 */
export function requestTimeoutMsFor(type: string): number {
  return REQUEST_TIMEOUTS[type] ?? REQUEST_TIMEOUT_MS;
}

export class SessionClient {
  private socket: WebSocket | null = null;
  private linkState: LinkState = "connecting";
  private upstreamState: ConnectionState = "connecting";
  private lastSeq: number | null = null;
  private reconnectMs = RECONNECT_BASE_MS;
  private readonly reconnectBaseMs: number;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private requestCounter = 0;
  private readonly pending = new Map<string, PendingRequest>();
  private scopes: RuntimeScope[] = [];
  /** The conversation on screen, reported to the BFF — see `sendWatching`. */
  private watchedScope: RuntimeScope | null = null;
  /** Opt this session into pushed remote-pi progress — see `setPiWatch`. */
  private piWatch = false;
  /** Attempts in a row that closed without ever opening. */
  private failedOpens = 0;
  private probing = false;
  private readonly pingIntervalMs: number;
  private readonly pongDeadlineMs: number;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly url: string,
    private readonly events: SessionClientEvents,
    /** Injectable for tests. */
    private readonly probe: () => Promise<AuthProbe> = probeAuth,
    timings: WatchdogTimings = {},
  ) {
    this.pingIntervalMs = timings.pingIntervalMs ?? PING_INTERVAL_MS;
    this.pongDeadlineMs = timings.pongDeadlineMs ?? PONG_DEADLINE_MS;
    this.reconnectBaseMs = timings.reconnectBaseMs ?? RECONNECT_BASE_MS;
    this.reconnectMs = this.reconnectBaseMs;
  }

  start(): void {
    this.closed = false;
    this.connect();
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    window.addEventListener("online", this.handleOnline);
    // `visibilitychange` covers a backgrounded tab; it does not fire when the
    // whole machine sleeps while this tab stayed the foreground one — the
    // page's own visibility never changed, so nothing about waking up looks
    // different to the DOM. `focus` reliably fires when the window becomes
    // active again either way, so it catches that gap too. Reuses the same
    // handler: it already no-ops when the socket is open.
    window.addEventListener("focus", this.handleOnline);
  }

  stop(): void {
    this.closed = true;
    this.stopWatchdog();
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    window.removeEventListener("online", this.handleOnline);
    window.removeEventListener("focus", this.handleOnline);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.socket?.close();
    this.socket = null;
  }

  getLinkState(): LinkState {
    return this.linkState;
  }

  /** Narrow replay to the conversations currently on screen. */
  setScopes(scopes: RuntimeScope[]): void {
    this.scopes = scopes;
    this.watchedScope = scopes[0] ?? null;
    this.sendWatching();
  }

  /**
   * Tell the BFF what is on screen and whether this tab is visible.
   *
   * This is the sole input to push suppression (`isScopeWatched` in the BFF's
   * registry.ts), and it cannot be inferred from the socket: a backgrounded
   * desktop tab keeps its WebSocket open for hours. While that counted as
   * watching, one open tab suppressed every push on every device.
   */
  private sendWatching(): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(
      JSON.stringify({
        type: "__bff_watching",
        scope: this.watchedScope,
        visible: document.visibilityState === "visible",
        ...(this.piWatch ? { pi: true } : {}),
      }),
    );
  }

  /**
   * Ask the BFF to push remote-pi progress frames to this socket. The flag
   * rides every later `__bff_watching` (visibility changes, scope switches),
   * so a reconnect re-declares it without the app doing anything.
   */
  setPiWatch(enabled: boolean): void {
    if (this.piWatch === enabled) return;
    this.piWatch = enabled;
    this.sendWatching();
  }

  /**
   * Called once the app has rebuilt its own state from
   * `conversation_messages_list` after a resync-required reconnect.
   *
   * `lastSeq` is already correct by this point — it was set to the BFF's
   * `latest_seq` the moment `__bff_resume_result` reported the gap, so the
   * next resume already starts from the live head. What this actually fixes:
   * `handleFrame`'s generic path only flips the link back to "live" when a
   * new *sequenced* frame arrives, and request/response frames (which is all
   * `conversation_messages_list` ever produces) never carry one — see the
   * BFF's `registry.ts`, which returns early for a request/response match
   * before the sequencing/buffering step that attaches it. Without this call,
   * a resync into an idle conversation left the status pill on "Resyncing…"
   * indefinitely: correct on the inside, stuck-looking on the outside, and
   * `ready` (which gates starting a runtime) stayed false right along with it.
   */
  markResynced(): void {
    this.setLinkState("live");
  }

  send(command: Record<string, unknown> & { type: string }): void {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      // The string is `LINK_DOWN_MESSAGE` (`lib/link-status.ts`); this file keeps
      // no value import on it so the two stay acyclic — the word's one reader
      // matches it by identity.
      throw new Error("Not connected");
    }
    this.socket.send(JSON.stringify(command));
  }

  request<T extends WsProtocolMessage = WsProtocolMessage>(
    type: string,
    body: Record<string, unknown> = {},
  ): Promise<T> {
    this.requestCounter += 1;
    const requestId = `web-${this.requestCounter}`;

    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Timed out waiting for ${type}`));
      }, requestTimeoutMsFor(type));

      this.pending.set(requestId, {
        resolve: (message) => resolve(message as T),
        reject,
        timeout,
      });

      try {
        this.send({ ...body, type, request_id: requestId });
      } catch (error) {
        clearTimeout(timeout);
        this.pending.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private handleVisibilityChange = (): void => {
    // Both directions matter, and going hidden is the one that pushes depend
    // on: the socket stays open, so this message is the only thing that tells
    // the BFF nobody is looking any more.
    this.sendWatching();

    if (this.closed) return;
    if (document.visibilityState !== "visible") {
      this.stopWatchdog();
      return;
    }
    // Coming back to the foreground is the single most common moment for the
    // socket to be silently dead. Reconnect immediately rather than waiting for
    // a close event that may never arrive — and if it looks open, ask it at once
    // whether it is, rather than after a whole interval.
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.startWatchdog();
      return;
    }
    this.reconnectMs = this.reconnectBaseMs;
    this.connectNow();
  };

  private handleOnline = (): void => {
    if (this.closed || this.socket?.readyState === WebSocket.OPEN) return;
    this.reconnectMs = this.reconnectBaseMs;
    this.connectNow();
  };

  private setLinkState(state: LinkState): void {
    if (this.linkState === state) return;
    this.linkState = state;
    this.events.onStateChange(state, this.upstreamState);
  }

  private connectNow(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.connect();
  }

  private connect(): void {
    if (this.closed) return;

    // A stale attempt can still be outstanding here: `focus`, `online`, and
    // `visibilitychange` can each independently ask for a fresh connection in
    // quick succession (e.g. a window regaining focus while the network also
    // just came back). Detach and close it first — otherwise its `onopen`
    // could still fire later against a socket `this.socket` no longer points
    // to, sending a second `__bff_resume` the rest of this class never sees.
    if (this.socket && this.socket.readyState !== WebSocket.OPEN) {
      this.socket.onopen = null;
      this.socket.onmessage = null;
      this.socket.onclose = null;
      this.socket.onerror = null;
      this.socket.close();
    }

    this.setLinkState(this.lastSeq === null ? "connecting" : "reconnecting");

    const socket = new WebSocket(this.url);
    this.socket = socket;

    // A hung handshake never reaches `onopen`, so nothing here would ever call
    // `onclose` to schedule a retry — this is that fallback. `close()` on a
    // still-CONNECTING socket is well-defined: it aborts the connection and
    // fires `onclose`, which routes into the ordinary retry path below.
    const connectTimeout = setTimeout(() => {
      if (this.socket !== socket) return;
      socket.close();
    }, CONNECT_TIMEOUT_MS);

    let opened = false;
    socket.onopen = () => {
      opened = true;
      clearTimeout(connectTimeout);
      this.reconnectMs = this.reconnectBaseMs;
      this.failedOpens = 0;
      // Ask for everything we missed while the tab was away.
      socket.send(
        JSON.stringify({
          type: "__bff_resume",
          from_seq: this.lastSeq,
          scopes: this.scopes,
        }),
      );
      // A fresh session starts out watching nothing, so say what is on screen —
      // otherwise a reconnect would silently stop suppressing live events.
      this.sendWatching();
      // Arm the watchdog and probe at once: a socket that opened onto a tunnel stub must not get
      // a whole interval of silence to hide in.
      this.startWatchdog();
    };

    socket.onmessage = (event: MessageEvent<string>) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }
      this.handleFrame(parsed);
    };

    socket.onclose = (event: CloseEvent) => {
      clearTimeout(connectTimeout);
      this.stopWatchdog();
      if (this.socket === socket) this.socket = null;
      this.rejectAllPending("Connection lost");
      if (this.closed) return;
      if (event.code === AUTH_REQUIRED_CLOSE_CODE) {
        this.signOut();
        return;
      }
      if (!opened) this.failedOpens += 1;
      this.setLinkState("reconnecting");
      if (this.failedOpens >= PROBE_AFTER_FAILED_OPENS) {
        void this.probeThenReconnect();
        return;
      }
      this.scheduleReconnect();
    };

    socket.onerror = () => {
      // `close` always follows; handled there.
    };
  }

  private handleFrame(raw: unknown): void {
    // Any frame is proof the path still carries things, whichever kind it was. The watchdog measures
    // silence, not missing pongs.
    this.armPongDeadline();
    if (isBffControlFrame(raw)) {
      switch (raw.type) {
        case "__bff_pong":
          // The watchdog's own echo. The deadline above is all it is good for.
          return;

        case "__bff_hello":
          this.upstreamState = raw.upstream;
          this.events.onHello(raw);
          this.events.onAppServerInfo(readAppServerInfo(raw.app_server_info));
          this.events.onActivity(Array.isArray(raw.active) ? raw.active : []);
          return;

        case "__bff_activity":
          this.events.onActivity(Array.isArray(raw.active) ? raw.active : []);
          return;

        case "__bff_conversation_deleted":
          if (typeof raw.conversation_id === "string") {
            this.events.onConversationDeleted(raw.conversation_id);
          }
          return;

        case "__bff_conversation_archived":
          if (typeof raw.conversation_id === "string") {
            this.events.onConversationArchived(raw.conversation_id);
          }
          return;

        case "__bff_pi_progress":
          this.events.onPiProgress(raw as unknown as PiRunFacts);
          return;

        case "__bff_resume_result": {
          const result = raw;
          if (result.resync_required) {
            this.setLinkState("resyncing");
            this.lastSeq = result.latest_seq;
            this.events.onResyncRequired();
          } else {
            this.setLinkState("live");
          }
          return;
        }

        case "__bff_upstream_state": {
          const upstreamChanged = this.upstreamState !== raw.state;
          this.upstreamState = raw.state;
          const link = raw.state === "connected" ? "live" : "offline";
          if (this.linkState === link) {
            // The server moved but the link did not — the middle of the
            // offline → connecting → connected recovery path when the BFF
            // socket itself never dropped. `setLinkState` would swallow this,
            // and the derived status (lib/link-status.ts) would hold the
            // previous server label through the reconnect.
            if (upstreamChanged) this.events.onStateChange(this.linkState, this.upstreamState);
          } else {
            this.setLinkState(link);
          }
          this.events.onAppServerInfo(readAppServerInfo(raw.app_server_info));
          return;
        }

        case "__bff_error": {
          const error = raw;
          if (error.request_id) {
            const pending = this.pending.get(error.request_id);
            if (pending) {
              clearTimeout(pending.timeout);
              this.pending.delete(error.request_id);
              pending.reject(new BffRequestError(error.message, error.code));
              return;
            }
          }
          this.events.onError(error);
          return;
        }
      }
      // Any other BFF control frame (e.g. `__bff_auth_required`, which the
      // 4401 close right behind it already reports) is not an app frame.
      return;
    }

    const frame = raw as SequencedFrame;
    const seq = frameSeq(frame);
    if (seq !== null) {
      // Replayed frames arrive in order; ignore anything we already rendered so
      // an overlapping replay cannot duplicate output.
      if (this.lastSeq !== null && seq <= this.lastSeq) return;
      this.lastSeq = seq;
      if (this.linkState !== "live") this.setLinkState("live");
    }

    const requestId = (frame as { request_id?: unknown }).request_id;
    if (typeof requestId === "string") {
      const pending = this.pending.get(requestId);
      if (pending) {
        clearTimeout(pending.timeout);
        this.pending.delete(requestId);
        pending.resolve(frame);
        return;
      }
    }

    this.events.onFrame(frame);
  }

  private rejectAllPending(reason: string): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timeout);
      this.pending.delete(id);
      // A code, not the bare `Error` this used to hand back. The socket is gone, so no answer will
      // ever arrive for these: that is a verdict of "unknown", not silence, and a user message
      // marked `delivery_uncertain` says so on screen and offers `Send again`
      // (`web/src/lib/delivery.ts`). A request that merely timed out keeps rejecting codelessly —
      // an answer that is slow is not an answer that was lost.
      pending.reject(new BffRequestError(reason, "delivery_uncertain"));
    }
  }

  /**
   * Start asking whether this socket still carries frames.
   *
   * A hidden tab runs none of it. A background tab's timers are throttled to about a minute, so a
   * deadline made there would drop a working link on a false verdict — and nothing is being read in
   * a hidden tab anyway. Foregrounding calls this again, and the ping it sends is the point: that
   * moment is when the socket has usually already gone.
   */
  private startWatchdog(): void {
    this.stopWatchdog();
    if (this.closed || document.visibilityState !== "visible") return;
    this.pingTimer = setInterval(() => this.sendPing(), this.pingIntervalMs);
    this.sendPing();
    // Armed once here, and afterwards only by frames that come back. Our own pings must not rearm it,
    // or a socket that is silent but still writable would stay believed alive forever.
    this.armPongDeadline();
  }

  private stopWatchdog(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  /** One probe out. Whether the path still works is the deadline's to decide, not this call's. */
  private sendPing(): void {
    if (this.closed || this.socket?.readyState !== WebSocket.OPEN) return;
    try {
      this.socket.send(JSON.stringify({ type: "__bff_ping" }));
    } catch {
      // A write that fails outright is the close event arriving early; `onclose` does the rest.
    }
  }

  /**
   * Rearm the silence deadline — armed by anything that arrives, from the first probe onwards.
   *
   * It measures silence, not missing pongs: a reply to a request is as good proof as a pong, and our
   * own pings are no proof at all. A no-op while the watchdog is not running, which is what keeps a
   * hidden tab quiet.
   */
  private armPongDeadline(): void {
    if (this.closed || this.pingTimer === null) return;
    if (this.pongTimer) clearTimeout(this.pongTimer);
    this.pongTimer = setTimeout(() => {
      this.pongTimer = null;
      this.declareDead();
    }, this.pongDeadlineMs);
  }

  /**
   * The verdict: this socket says OPEN and has carried nothing for the whole deadline.
   *
   * Closed here rather than left to the browser, because the half-open path this watchdog exists for
   * may never deliver a `close` event. The teardown mirrors the stale-attempt one in `connect` so no
   * late handler can fire against a socket this class has stopped pointing at, and what follows is
   * the ordinary reconnect path — starting with the verdict this socket's pending requests are owed.
   * Exactly one replacement socket, whatever the deadline is armed by.
   */
  private declareDead(): void {
    const socket = this.socket;
    this.stopWatchdog();
    if (!socket || this.closed) return;
    this.socket = null;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close();
    } catch {
      // Already gone. The verdict stands.
    }
    this.rejectAllPending("Connection lost");
    this.reconnectMs = this.reconnectBaseMs;
    this.connectNow();
  }

  /**
   * Find out why the socket will not open. Signed out stops the retry loop —
   * retrying cannot sign anyone in — and hands over to the caller; anything
   * else goes back to the ordinary backoff.
   */
  private async probeThenReconnect(): Promise<void> {
    if (this.probing) return;
    this.probing = true;
    const result = await this.probe();
    this.probing = false;
    if (this.closed) return;
    this.failedOpens = 0;
    if (result === "expired") {
      this.signOut();
      return;
    }
    this.scheduleReconnect();
  }

  /** Stop retrying; focus, visibility or the network coming back tries again. */
  private signOut(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.failedOpens = 0;
    this.setLinkState("signed-out");
    this.events.onAuthExpired();
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    const delay = this.reconnectMs;
    this.reconnectMs = Math.min(this.reconnectMs * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}
