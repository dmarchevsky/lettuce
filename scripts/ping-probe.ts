/**
 * Prove the browser's own liveness probe answers, over a real socket.
 *
 * LET-42: a phone came back to a WebSocket the tunnel had already dropped. The client's `readyState`
 * said OPEN, its message went nowhere, and nothing on screen said so. The client now asks with
 * `__bff_ping`; the BFF answers `__bff_pong` on its own socket — and that answer has to survive the
 * actual route a browser takes, not just a unit test's fake socket. This is that proof: a signed-in
 * browser socket, one ping, and the pong it earns.
 *
 * It also asserts the pong is not a frame the app produced: no `__seq`, because a sequenced frame
 * would be a ring-buffer event and could be replayed to every browser (D4 in the plan).
 *
 * ```
 * bun scripts/ping-probe.ts [origin] [--timeout 5]
 * ```
 *
 * Exits 0 with the frame types it saw. Exits non-zero naming them, in `frame-tap.ts`'s style, so a
 * failure in the gate says what arrived instead of hanging on a socket that answered nothing.
 */
import { devSignIn, openDevSocket } from "./harness.ts";

const DEFAULT_TIMEOUT_MS = 5_000;

export interface PingProbeResult {
  /** Every frame type the socket sent before the verdict, pong last. */
  seen: string[];
  pong: Record<string, unknown>;
  waitedMs: number;
}

export async function probePing(
  origin: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<PingProbeResult> {
  const cookie = await devSignIn(origin);
  const wsUrl = `${origin.replace(/^http/, "ws")}/ws`;
  const socket = openDevSocket(wsUrl, cookie);
  const seen: string[] = [];
  const started = Date.now();
  // `settle` closes the socket on every path, including the rejects, so there is nothing to unwind here.
  return new Promise<PingProbeResult>((resolve, reject) => {
    let done = false;
    const settle = (run: () => void) => {
      // Every path closes the socket, and `ws` fires `close` for a clean one — which must not overwrite the
      // verdict just settled, or the probe loses its own answer on the way out.
      if (done) return;
      done = true;
      socket.close();
      run();
    };
    const timer = setTimeout(() => {
      settle(() =>
        reject(
          new Error(
            `no __bff_pong within ${timeoutMs} ms on ${wsUrl} — saw: ${seen.join(", ") || "(nothing)"}`,
          ),
        ),
      );
    }, timeoutMs);

    socket.onopen = () => socket.send(JSON.stringify({ type: "__bff_ping" }));
    socket.onerror = () => {
      clearTimeout(timer);
      settle(() =>
        reject(new Error(`the probe socket failed on ${wsUrl} — saw: ${seen.join(", ")}`)),
      );
    };
    socket.onclose = (event: CloseEvent) => {
      clearTimeout(timer);
      if (done) return;
      reject(
        new Error(
          `the socket closed (code ${event.code}) before answering — saw: ${seen.join(", ")}`,
        ),
      );
    };
    socket.onmessage = (event: MessageEvent<string>) => {
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = String(frame.type ?? "?");
      seen.push(type);
      // The socket's own boot frames (the hello, an upstream status) arrive alongside and say nothing about
      // the ping; only a frame that is neither one of those nor the pong would be something answering it.
      if (type !== "__bff_pong") {
        if (!type.startsWith("__bff_")) {
          settle(() =>
            reject(new Error(`something other than a pong answered the socket: ${type}`)),
          );
        }
        return;
      }
      clearTimeout(timer);
      if (frame.__seq !== undefined) {
        settle(() =>
          reject(
            new Error(
              `the pong came back sequenced (__seq ${String(frame.__seq)}): a liveness echo must not be a replayable event`,
            ),
          ),
        );
        return;
      }
      settle(() => resolve({ seen, pong: frame, waitedMs: Date.now() - started }));
    };
  });
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i === -1 ? undefined : (argv[i + 1] ?? "");
  };
  const origin = argv.find((a) => !a.startsWith("--")) ?? "http://127.0.0.1:8090";
  const seconds = flag("timeout");
  try {
    const result = await probePing(origin, seconds ? Number(seconds) * 1000 : undefined);
    console.log(
      `ping probe ok — __bff_pong in ${(result.waitedMs / 1000).toFixed(2)}s; frames: ${result.seen.join(", ")}`,
    );
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
