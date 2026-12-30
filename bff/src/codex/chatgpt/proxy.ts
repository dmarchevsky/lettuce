/**
 * `POST /internal/codex/chatgpt/responses` — where a subscription-mode Codex
 * worker sends its model calls. Codex holds a placeholder; the real login is
 * added here and goes to ChatGPT's fixed address, nowhere else.
 *
 * Loopback only and never with an `Origin`, for the reasons in
 * `internal-tools/http.ts`. That keeps browsers out, not agents: any agent shell
 * is on the same loopback, so it can spend the plan through this door, though it
 * cannot read the login. Hence one method on one path, and only while workers
 * are switched on in subscription mode.
 */

import { type ChatGptLogin, type Fetch, SignInNeededError } from "../../chatgpt/login.ts";
import { isLoopback } from "../../internal-tools/http.ts";

export const CODEX_PROXY_PREFIX = "/internal/codex/chatgpt";
export const CHATGPT_RESPONSES_URL = "https://chatgpt.com/backend-api/codex/responses";

/** What Codex's `config.toml` names as the provider's address. */
export function codexProxyBaseUrl(port: number): string {
  return `http://127.0.0.1:${port}${CODEX_PROXY_PREFIX}`;
}

/** Ours to set or meaningless past this hop. Everything else is Codex's, its User-Agent included. */
const DROP_REQUEST = [
  "accept-encoding",
  "authorization",
  "chatgpt-account-id",
  "connection",
  "content-length",
  "cookie",
  "host",
  "transfer-encoding",
];
/** `fetch` has already decoded the body, and ChatGPT's cookies are not a worker's business. */
const DROP_RESPONSE = [
  "connection",
  "content-encoding",
  "content-length",
  "set-cookie",
  "transfer-encoding",
];

/**
 * How long after its last answer a worker still counts as running. Between two
 * model calls it runs commands and edits files, and nothing is open here to see.
 */
export const WORKER_GRACE_MS = 60_000;

export interface CodexProxyDeps {
  login: Pick<ChatGptLogin, "credentials">;
  /** Profile on, workers enabled, subscription mode. */
  allowed: () => Promise<boolean>;
  log: (message: string) => void;
  fetch?: Fetch;
  now?: () => number;
}

export interface CodexProxyContext {
  clientAddress: string | null | undefined;
  /** Lift the server's idle timeout: a reasoning model is silent for longer than Bun's 10 s. */
  keepOpen: () => void;
}

/** Plain text: Codex shows an error body as it is, so JSON would reach the user as JSON. */
function failure(status: number, message: string): Response {
  return new Response(message, { status, headers: { "content-type": "text/plain" } });
}

export class CodexProxy {
  private open = 0;
  private lastEnded = Number.NEGATIVE_INFINITY;
  private readonly fetch: Fetch;
  private readonly now: () => number;

  constructor(private readonly deps: CodexProxyDeps) {
    this.fetch = deps.fetch ?? ((input, init) => fetch(input, init));
    this.now = deps.now ?? Date.now;
  }

  /** Worker answers streaming right now. */
  get openStreams(): number {
    return this.open;
  }

  /** What a shutdown waits for: at least the open streams, and a worker between two of them. */
  get activeWorkers(): number {
    return this.open || (this.now() - this.lastEnded < WORKER_GRACE_MS ? 1 : 0);
  }

  /** The answer, or null when the request is not the proxy's. */
  async handle(request: Request, context: CodexProxyContext): Promise<Response | null> {
    const { pathname } = new URL(request.url);
    if (pathname !== CODEX_PROXY_PREFIX && !pathname.startsWith(`${CODEX_PROXY_PREFIX}/`)) {
      return null;
    }
    const known = request.method === "POST" && pathname === `${CODEX_PROXY_PREFIX}/responses`;
    if (!known || !isLoopback(context.clientAddress) || request.headers.get("origin")) {
      return new Response("Not found", { status: 404 });
    }
    context.keepOpen();
    this.open++;
    let released = false;
    let forwarded = false;
    const release = () => {
      if (released) return;
      released = true;
      this.open--;
      if (forwarded) this.lastEnded = this.now();
    };
    try {
      if (!(await this.deps.allowed())) {
        release();
        // A running worker meets this when the user changes the settings under it.
        return failure(
          400,
          "Codex workers may not use the ChatGPT subscription: the user switched it off under Settings → Codex.",
        );
      }
      forwarded = true;
      const upstream = await this.forward(request);
      const headers = new Headers(upstream.headers);
      for (const name of DROP_RESPONSE) headers.delete(name);
      const body = upstream.body ? counted(upstream.body, release) : null;
      if (!body) release();
      return new Response(body, { status: upstream.status, headers });
    } catch (error) {
      release();
      // 400, not 401: Codex retries a 401 five times before it reports it.
      if (error instanceof SignInNeededError) return failure(400, error.message);
      if (!request.signal.aborted) {
        this.deps.log(`Codex proxy: ${error instanceof Error ? error.message : String(error)}`);
      }
      return failure(502, "Lettuce could not reach ChatGPT");
    }
  }

  private async forward(request: Request): Promise<Response> {
    const body = await request.arrayBuffer();
    const send = async (refused?: string) => {
      const login = await this.deps.login.credentials(refused);
      const headers = new Headers(request.headers);
      for (const name of DROP_REQUEST) headers.delete(name);
      headers.set("authorization", `Bearer ${login.accessToken}`);
      if (login.accountId) headers.set("chatgpt-account-id", login.accountId);
      const response = await this.fetch(CHATGPT_RESPONSES_URL, {
        method: "POST",
        headers,
        body,
        // A redirect would carry the login to wherever it points.
        redirect: "manual",
        signal: request.signal,
      });
      return { response, used: login.accessToken };
    };
    const first = await send();
    if (first.response.status !== 401) return first.response;
    await first.response.body?.cancel();
    return (await send(first.used)).response;
  }
}

/** Pass a stream through unchanged, calling `done` once however it ends. */
function counted(body: ReadableStream<Uint8Array>, done: () => void): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done: ended, value } = await reader.read();
        if (ended) {
          done();
          controller.close();
        } else controller.enqueue(value);
      } catch (error) {
        done();
        controller.error(error);
      }
    },
    async cancel(reason) {
      done();
      await reader.cancel(reason);
    },
  });
}
