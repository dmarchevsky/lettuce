/**
 * The one rule for asking app-server for a file.
 *
 * Everything the BFF reads through the upstream socket — Codex and Claude
 * settings, the mod paths they render, the skill catalog, Telegram's three state
 * files, the coding-CLI marker — comes through `fileCommand` here, because the
 * decision of what a failed answer *means* has to be made once:
 *
 *   answered          -> its payload
 *   the path absent   -> `null` ("nothing there", the normal state of a fresh install)
 *   anything else     -> throw, quoting what app-server said
 *
 * Since letta-code 0.34.88 there is a second failure that is *not* the file's
 * fault: app-server admits at most two concurrent `read_file` commands per
 * connection and refuses a third outright
 * (`letta-code/src/websocket/listener/file-commands.ts:675` —
 * `const admitted = activeReads < 2` / `throw new Error("File read capacity
 * reached")`). `list_in_directory` is not counted, so only reads queue. A
 * refusal of that kind says nothing about the path, so it must never reach a
 * caller as a missing file (a swallowed one silently un-renders a mod) and never
 * as a 502 (it took Settings → Telegram down with it).
 *
 * Two rules follow, and they live together here because each is incomplete
 * alone. The BFF holds exactly one socket and browser file reads share it, so:
 *
 * 1. **Never exceed the cap with our own reads** — a gate of two. Without it, any
 *    BFF call site that reads three files at once fails every time it runs.
 * 2. **Retry what was refused anyway** — the gate cannot see a browser's reads,
 *    so a capacity refusal is retryable rather than a verdict.
 */

import type {
  ReadFileResponseMessage,
  WsProtocolMessage,
} from "@letta-ai/letta-code/app-server-protocol";

/**
 * What the two commands here answer. A `ReadFileResponseMessage |
 * ListInDirectoryResponseMessage` union is what a caller names, and it is narrower
 * than `WsProtocolMessage` — which has no `success` on every member — so the union
 * is written out rather than widened.
 */
export type FileResponse =
  | ReadFileResponseMessage
  | (WsProtocolMessage & { success?: boolean; error?: string });

/** app-server's own number, quoted above. Not a tuning knob. */
export const MAX_UPSTREAM_READ_CONCURRENCY = 2;

/** Attempts after the first is refused for capacity. Small on purpose: a refusal
 * means "two are in flight right now", not "the server is busy", and a retry must
 * not turn a hung socket into a slow one. */
const CAPACITY_ATTEMPTS = 4;
const FIRST_BACKOFF_MS = 50;
const MAX_BACKOFF_MS = 200;

export const isCapacityError = (error: unknown): boolean =>
  typeof error === "string" && /file read capacity reached/i.test(error);

/**
 * Counting gate, not a lock: the parallel reads a mod sync already pays for stay
 * parallel up to two, and only a third waits. Module-level because the cap is per
 * app-server connection and there is exactly one.
 */
export class ReadGate {
  private active = 0;
  private waiting: (() => void)[] = [];

  async acquire(): Promise<() => void> {
    while (this.active >= MAX_UPSTREAM_READ_CONCURRENCY) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active++;
    let released = false;
    return () => {
      // Every caller releases in a `finally`; this only keeps a double release
      // from handing a slot to someone who never took one.
      if (released) return;
      released = true;
      this.active--;
      this.waiting.shift()?.();
    };
  }

  /** In flight right now — a test's window on the cap, and the field a leak shows up in. */
  get inFlight(): number {
    return this.active;
  }
}

export const upstreamReadGate = new ReadGate();

const backoffMs = (attempt: number): number =>
  Math.min(FIRST_BACKOFF_MS * 2 ** attempt, MAX_BACKOFF_MS);

/**
 * A file command, with or without its `request_id`. `E` stays open rather than
 * becoming `Record<string, unknown>` so a spread of one keeps `type` required —
 * an `Omit` of an intersection would have flattened it to a bare index signature.
 */
export type SentFileCommand<E extends object = Record<string, unknown>> = {
  type: string;
  request_id: string;
} & E;
export type FileCommandBody<E extends object = Record<string, unknown>> = {
  type: string;
} & E;

/**
 * A round trip to app-server plus the `request_id` mint that goes with it. The id
 * is minted here rather than passed in because a retry must ask again as a *new*
 * request: responses are matched by id, so reusing one could pair a retry with the
 * answer to the attempt it replaced.
 *
 * `T` is the response's protocol shape — the caller names it the same way it
 * named it to `upstream.request`, and the constraint is that request's.
 */
export interface UpstreamFileSend {
  request<T extends FileResponse>(payload: SentFileCommand): Promise<T>;
  newRequestId: () => string;
}

export interface FileCommandOptions {
  /** Test seam for the backoff. */
  sleep?: (ms: number) => Promise<void>;
  /** Test seam for the gate, so a test can watch its own concurrency. */
  gate?: ReadGate;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * One app-server file command, decided the same way everywhere: the payload when
 * it answered, `null` when the path is simply not there, and a thrown error
 * quoting what app-server said for anything else.
 *
 * A missing path is the normal state of a fresh install — no settings file has
 * been written yet — so it is not a failure, and the rule belongs in one place:
 * a call site that gets it wrong turns a first boot into a 502, which is the kind
 * of bug only a new install ever sees.
 *
 * `command` is a factory, not a value: a retried read must carry a fresh
 * `request_id`, because responses are matched by id and reusing one could pair a
 * retry with the answer to the attempt it replaced.
 */
export async function fileCommand<T extends FileResponse, R>(
  send: UpstreamFileSend,
  command: () => FileCommandBody,
  // `null` from the payload means "answered, nothing there", which is the same
  // answer as an absent path.
  payload: (response: T) => R | null,
  what: string,
  options: FileCommandOptions = {},
): Promise<R | null> {
  const isRead = command().type === "read_file";
  const release = isRead ? await (options.gate ?? upstreamReadGate).acquire() : null;
  try {
    const sleep = options.sleep ?? defaultSleep;
    let attempt = 0;
    for (;;) {
      // Named so it cannot shadow the `payload` callback below.
      const sent: SentFileCommand = {
        ...command(),
        request_id: send.newRequestId(),
      };
      const response = await send.request<T>(sent);
      if (response.success) return payload(response);
      const error = (response as { error?: string }).error;
      // Only a capacity refusal is retryable, and only for the command app-server
      // caps. Anything else is the answer, on the first try, exactly as before.
      const retryable = isRead && isCapacityError(error) && attempt < CAPACITY_ATTEMPTS - 1;
      if (retryable) {
        await sleep(backoffMs(attempt));
        attempt++;
        continue;
      }
      if (/ENOENT|no such file/i.test(error ?? "")) return null;
      throw new Error(error ?? `Could not ${what}`);
    }
  } finally {
    release?.();
  }
}
