/**
 * A ping/pong keepalive for the one permanent upstream socket (LET-18).
 *
 * A half-dead TCP connection says OPEN forever: the app-server's process is
 * gone, or the network to it black-holes, and nothing arrives to prove it.
 * Before this watchdog the BFF noticed only when the next turn stalled or the
 * replay buffer missed frames, and the browsers kept being told the link was
 * healthy. The app-server cannot notice for us either way: its own watchdog
 * terminates a *silent client* (`app-server.ts`, 30 s pings / 90 s tolerance),
 * but a client whose writes go nowhere never gets to prove the server is dead.
 *
 * So this module sends a WebSocket **protocol-level** ping every `intervalMs`
 * and expects a protocol pong within `pongTimeoutMs`. Protocol control frames
 * are the right probe for three reasons:
 *
 * - They prove *both* directions. Our ping must reach the server for its pong
 *   to come back, and they cost the protocol nothing — a pong never reaches the
 *   `message` handler, so it can never be routed, buffered, or relayed to a
 *   browser. (An inbound `ping` frame deliberately does NOT reset the deadline:
 *   it only proves the inbound path, while a black-holed *outbound* path is the
 *   failure that would strand every command we later send.)
 * - Upstream's `AppServerClient.startStatusHeartbeat()` (0.34.93) cannot be
 *   used: it pings with an application-level `{type:"ping"}` frame, and the
 *   local app-server never answers one — the listener's inbound path knows
 *   only `{type:"pong"}` as a lifecycle frame (`letta-code`
 *   `src/websocket/listener/message-router.ts`, ping is not a protocol command
 *   and is dropped as unparseable). Its 45 s deadline would therefore expire on
 *   a perfectly healthy connection every 45 s. Upstream calls it only for
 *   cloud-relay connections, whose far end does answer.
 * - Bun's `ws` shim implements protocol ping/pong on the client socket
 *   (measured on bun 1.3: `ping()` reaches a ws server, the `pong` event
 *   fires, inbound `ping` frames are visible), and real `ws` behaves the same.
 *
 * The watchdog is deliberately **fail-open**: if the socket does not offer the
 * ping/pong surface, no watchdog runs (logged once). Guessing about liveness
 * and tearing down the permanent connection on a wrong guess would cancel
 * every in-flight turn the app-server has on this connection — far worse than
 * the status quo this feature improves.
 */

/** The minimal surface a keepalive needs from a WebSocket. */
export interface KeepaliveSocket {
  /** ws-style protocol ping. Missing or non-callable means: no watchdog. */
  ping?(): void;
  /** ws-style event API, used for the `pong` event. (ws returns the emitter;
   * we never use it, and a method returning anything satisfies `void`.) */
  on?(event: string, listener: (arg?: unknown) => void): void;
  off?(event: string, listener: (arg?: unknown) => void): void;
}

export interface KeepaliveOptions {
  /** How often to send a protocol ping. */
  intervalMs: number;
  /** How long to wait for a pong before declaring the connection dead. */
  pongTimeoutMs: number;
  log: (message: string) => void;
  /**
   * Called exactly once, with a human-readable reason, when the connection is
   * declared dead. Exceptions from it are caught and logged: a keepalive must
   * never be able to take the process down (the retry loop is the reactor).
   */
  onDead: (reason: string) => void;
}

/**
 * Arm the watchdog. Returns a stop function; calling it is safe at any time
 * and idempotent. The deadline is armed immediately: the caller just got a
 * successful connect, which is fresh enough evidence of life to start from.
 */
export function startKeepalive(socket: KeepaliveSocket, options: KeepaliveOptions): () => void {
  if (typeof socket.ping !== "function" || typeof socket.on !== "function") {
    options.log(
      "keepalive: this socket offers no protocol ping/pong; running no watchdog " +
        "(a dead upstream will be noticed only when the next request stalls)",
    );
    return () => {};
  }

  let stopped = false;
  let interval: ReturnType<typeof setInterval> | null = null;
  let deadline: ReturnType<typeof setTimeout> | null = null;

  const disarm = (): void => {
    if (interval) clearInterval(interval);
    if (deadline) clearTimeout(deadline);
    interval = null;
    deadline = null;
  };

  const expire = (reason: string): void => {
    if (stopped) return;
    stopped = true;
    disarm();
    try {
      socket.off?.("pong", onPong);
    } catch {
      /* the socket is already as dead as we are about to declare it */
    }
    try {
      options.onDead(reason);
    } catch (error) {
      options.log(
        `keepalive: expiry handler failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const arm = (): void => {
    if (deadline) clearTimeout(deadline);
    deadline = setTimeout(
      () => expire(`no pong within ${options.pongTimeoutMs} ms`),
      options.pongTimeoutMs,
    );
  };

  const onPong = (): void => {
    if (!stopped) arm();
  };

  try {
    socket.on("pong", onPong);
  } catch (error) {
    // Attaching is the last place a shy socket can refuse the watchdog, and
    // refusing back is the only safe answer: a watchdog that cannot hear pongs
    // would declare a healthy connection dead at exactly its timeout.
    // stopped=true first in case the socket registered the listener on its
    // way to throwing — a live listener meeting a stopped watchdog is mute.
    stopped = true;
    try {
      socket.off?.("pong", onPong);
    } catch {
      /* the socket threw on the way in; it may throw on the way out too */
    }
    options.log(
      `keepalive: could not attach the pong listener (${error instanceof Error ? error.message : String(error)}); running no watchdog`,
    );
    return () => {};
  }
  interval = setInterval(() => {
    try {
      socket.ping?.();
    } catch (error) {
      // A ping that cannot even be written means the socket is unusable right
      // now; there is nothing to wait a timeout for.
      expire(`protocol ping failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, options.intervalMs);
  arm();

  return () => {
    if (stopped) return;
    stopped = true;
    disarm();
    try {
      socket.off?.("pong", onPong);
    } catch {
      /* nothing left to detach from */
    }
  };
}
