import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { turnStartTimes } from "../lib/activity.ts";
import { claimAutoReload } from "../lib/auth-probe.ts";
import { LINK_DOWN_MESSAGE } from "../lib/link-status.ts";
import { applyPiProgressFrame } from "../lib/pi-live.ts";
import {
  type ActivityScope,
  type AppServerInfo,
  type ConnectionState,
  type RuntimeScope,
  type SequencedFrame,
  scopeKey,
} from "../lib/protocol.ts";
import { type LinkState, SessionClient } from "../lib/session-client.ts";

export interface SessionApi {
  link: LinkState;
  upstream: ConnectionState;
  ready: boolean;
  /** Capability-discovery handshake; null until the first hello or after a hard resync loss. */
  appServerInfo: AppServerInfo | null;
  request: <T = unknown>(type: string, body?: Record<string, unknown>) => Promise<T>;
  send: (command: Record<string, unknown> & { type: string }) => void;
  setScopes: (scopes: RuntimeScope[]) => void;
  /** Opt this socket into pushed remote-pi progress (`web/src/lib/pi-live.ts`). */
  setPiWatch: (enabled: boolean) => void;
  markResynced: () => void;
  /** Subscribe to inbound app-server frames. Returns an unsubscribe function. */
  onFrame: (handler: (frame: SequencedFrame) => void) => () => void;
  /** Fires when the BFF buffer could not cover the gap and history must reload. */
  onResync: (handler: () => void) => () => void;
  /**
   * The latest BFF error no pending request claimed — a rate limit, a command
   * the browser allowlist refused, a fire-and-forget send that failed. Nothing
   * else surfaces these, so it stays set until `clearError`.
   */
  lastError: string | null;
  clearError: () => void;
  /**
   * Scope keys (`scopeKey`) of every conversation with a response in progress,
   * across all agents — not just the open one. Tracked by the BFF, which sees
   * every conversation (`bff/src/session/activity.ts`).
   */
  activeScopes: ReadonlySet<string>;
  /**
   * Turn start times (epoch ms) per active scope key, as the BFF remembers them.
   * The open conversation seeds its elapsed timer from here, so a reload
   * continues the timer instead of restarting it (`bff/src/session/activity.ts`).
   */
  turnStarts: ReadonlyMap<string, number>;
  /** Agents with at least one conversation in `activeScopes`. */
  activeAgentIds: ReadonlySet<string>;
  /**
   * A counter that rises with each deletion the BFF announced, here or on any other device.
   * Consumers re-read the deletion record when it moves — see
   * `web/src/lib/conversation-deletions.ts`; the frame is a nudge, the record is the truth.
   */
  deletionPulse: number;
  /**
   * The last archive the BFF's sweep announced: a counter plus the id, so two archives in a
   * row each count as news and a consumer can tell whether its own list holds the one named.
   */
  archivalNotice: { seq: number; conversationId: string } | null;
}

const NONE: ReadonlySet<string> = new Set();

export function useSession(enabled: boolean): SessionApi {
  const [link, setLink] = useState<LinkState>("connecting");
  const [upstream, setUpstream] = useState<ConnectionState>("connecting");
  const [appServerInfo, setAppServerInfo] = useState<AppServerInfo | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [active, setActive] = useState<ActivityScope[]>([]);
  /**
   * A count of the deletions the BFF has announced, here or on another device — counter-shaped
   * rather than the id alone so two deletes in a row each count as news, and a nudge rather than
   * the data: the record at `GET /api/conversations/deleted` is the truth, and re-reading it is
   * also what stops a retired record from hiding a conversation that has taken the reused id.
   */
  const [deletionPulse, setDeletionPulse] = useState(0);
  /** What the auto-archive sweep last archived; a nudge, like the deletion pulse. */
  const [archivalNotice, setArchivalNotice] = useState<{
    seq: number;
    conversationId: string;
  } | null>(null);

  const clientRef = useRef<SessionClient | null>(null);
  const frameHandlers = useRef(new Set<(frame: SequencedFrame) => void>());
  const resyncHandlers = useRef(new Set<() => void>());

  useEffect(() => {
    if (!enabled) return;

    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
    const client = new SessionClient(url, {
      onFrame: (frame) => {
        for (const handler of frameHandlers.current) handler(frame);
      },
      onStateChange: (linkState, upstreamState) => {
        setLink(linkState);
        setUpstream(upstreamState);
      },
      onResyncRequired: () => {
        for (const handler of resyncHandlers.current) handler();
      },
      onHello: (hello) => setUpstream(hello.upstream),
      onAppServerInfo: (info) => setAppServerInfo(info),
      onError: (error) => setLastError(error.message),
      onActivity: (next) => setActive(next),
      onConversationDeleted: () => {
        // The id is deliberately dropped: which conversation went is what the record says, and the
        // record is re-read anyway so a retirement and a fresh deletion are treated alike.
        setDeletionPulse((n) => n + 1);
      },
      onConversationArchived: (conversationId) => {
        // The sweep already wrote the flag upstream: the id survives so a list can tell
        // whether the archived conversation is one it shows; the refetch is the truth.
        setArchivalNotice((prev) => ({ seq: (prev?.seq ?? 0) + 1, conversationId }));
      },
      onPiProgress: (facts) => applyPiProgressFrame(facts),
      // The reload is what takes the page through Cloudflare Access's login —
      // the manual refresh that used to be the only way out. Only while
      // visible (a hidden tab retries on return), and at most once per
      // interval so a login that keeps failing cannot loop: after that the
      // pill offers "Sign in again".
      onAuthExpired: () => {
        if (document.visibilityState === "visible" && claimAutoReload(sessionStore())) {
          location.reload();
        }
      },
    });

    clientRef.current = client;
    client.start();
    return () => {
      client.stop();
      clientRef.current = null;
    };
  }, [enabled]);

  const request = useCallback(<T>(type: string, body: Record<string, unknown> = {}) => {
    const client = clientRef.current;
    if (!client) return Promise.reject(new Error(LINK_DOWN_MESSAGE));
    return client.request(type, body) as Promise<T>;
  }, []);

  const send = useCallback((command: Record<string, unknown> & { type: string }) => {
    clientRef.current?.send(command);
  }, []);

  const setScopes = useCallback((scopes: RuntimeScope[]) => {
    clientRef.current?.setScopes(scopes);
  }, []);

  /** Opt this socket into pushed remote-pi progress frames. */
  const setPiWatch = useCallback((enabled: boolean) => {
    clientRef.current?.setPiWatch(enabled);
  }, []);

  const markResynced = useCallback(() => {
    clientRef.current?.markResynced();
  }, []);

  const onFrame = useCallback((handler: (frame: SequencedFrame) => void) => {
    frameHandlers.current.add(handler);
    return () => frameHandlers.current.delete(handler);
  }, []);

  const onResync = useCallback((handler: () => void) => {
    resyncHandlers.current.add(handler);
    return () => resyncHandlers.current.delete(handler);
  }, []);

  const clearError = useCallback(() => setLastError(null), []);

  // Stable identities while the set is unchanged, so consumers' memo deps hold.
  const activeScopes = useMemo(
    () => (active.length === 0 ? NONE : new Set(active.map(scopeKey))),
    [active],
  );
  const activeAgentIds = useMemo(
    () => (active.length === 0 ? NONE : new Set(active.map((scope) => scope.agent_id))),
    [active],
  );
  const turnStarts = useMemo(() => turnStartTimes(active), [active]);

  // Must be memoized. Every consumer derives useCallback/useEffect deps from
  // this object, so returning a fresh literal each render makes those effects
  // re-run on every render — which previously produced an unbounded request
  // loop against the app-server.
  return useMemo(
    () => ({
      link,
      upstream,
      ready: link === "live",
      appServerInfo,
      request,
      send,
      setScopes,
      setPiWatch,
      markResynced,
      onFrame,
      onResync,
      lastError,
      clearError,
      activeScopes,
      activeAgentIds,
      turnStarts,
      deletionPulse,
      archivalNotice,
    }),
    [
      link,
      upstream,
      appServerInfo,
      request,
      send,
      setScopes,
      setPiWatch,
      markResynced,
      onFrame,
      onResync,
      lastError,
      clearError,
      activeScopes,
      activeAgentIds,
      turnStarts,
      deletionPulse,
      archivalNotice,
    ],
  );
}

/** Per-tab storage for the reload guard: it must survive the reload it guards. */
function sessionStore(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}
