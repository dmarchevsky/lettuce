import { describe, expect, test } from "bun:test";
import { SignInNeededError, type StoredLogin } from "../../chatgpt/login.ts";
import { CHATGPT_RESPONSES_URL, CODEX_PROXY_PREFIX, CodexProxy, WORKER_GRACE_MS } from "./proxy.ts";

const LOGIN: StoredLogin = {
  accessToken: "real-access",
  refreshToken: "real-refresh",
  accountId: "acct",
  email: null,
  plan: null,
  rejected: false,
};

function setup(
  options: {
    allowed?: boolean;
    answer?: (n: number, init: RequestInit) => Response | Promise<Response>;
    credentials?: (refused?: string) => Promise<StoredLogin>;
    now?: () => number;
  } = {},
) {
  const sent: { url: string; init: RequestInit; headers: Headers }[] = [];
  const refused: (string | undefined)[] = [];
  let kept = 0;
  const proxy = new CodexProxy({
    allowed: async () => options.allowed ?? true,
    log: () => {},
    now: options.now,
    login: {
      credentials: async (token) => {
        refused.push(token);
        return options.credentials ? options.credentials(token) : LOGIN;
      },
    },
    fetch: async (url, init = {}) => {
      sent.push({ url, init, headers: new Headers(init.headers) });
      return (await options.answer?.(sent.length, init)) ?? new Response("data: ok\n\n");
    },
  });
  const call = (
    path = "/responses",
    init: RequestInit = {},
    clientAddress: string | null = "127.0.0.1",
  ) =>
    proxy.handle(
      new Request(`http://127.0.0.1:8080${CODEX_PROXY_PREFIX}${path}`, {
        method: "POST",
        ...init,
        ...(init.method === "GET" ? {} : { body: '{"model":"m"}' }),
      }),
      { clientAddress, keepOpen: () => kept++ },
    );
  return { proxy, sent, refused, call, kept: () => kept };
}

test("swaps the placeholder for the login, and keeps Codex's own headers", async () => {
  const { sent, call, kept } = setup();
  const response = await call("/responses", {
    headers: {
      authorization: "Bearer placeholder",
      "chatgpt-account-id": "someone-else",
      cookie: "session=browser",
      originator: "codex_exec",
      "user-agent": "codex/0.180.0",
    },
  });
  expect(await response?.text()).toBe("data: ok\n\n");
  expect(sent).toHaveLength(1);
  expect(sent[0]?.url).toBe(CHATGPT_RESPONSES_URL);
  expect(sent[0]?.init.redirect).toBe("manual");
  const headers = sent[0]?.headers;
  expect(headers?.get("authorization")).toBe("Bearer real-access");
  expect(headers?.get("chatgpt-account-id")).toBe("acct");
  expect(headers?.get("cookie")).toBeNull();
  expect(headers?.get("originator")).toBe("codex_exec");
  expect(headers?.get("user-agent")).toBe("codex/0.180.0");
  expect(new TextDecoder().decode(sent[0]?.init.body as ArrayBuffer)).toBe('{"model":"m"}');
  expect(kept()).toBe(1);
});

describe("refuses, without sending anything", () => {
  const cases: [string, Parameters<ReturnType<typeof setup>["call"]>][] = [
    ["another machine", ["/responses", {}, "192.0.2.7"]],
    ["an unknown address", ["/responses", {}, null]],
    ["a browser", ["/responses", { headers: { origin: "https://evil.example" } }]],
    ["another path", ["/files"]],
    ["a path under the allowed one", ["/responses/compact"]],
    ["another method", ["/responses", { method: "GET" }]],
  ];
  for (const [name, args] of cases) {
    test(name, async () => {
      const { sent, call, proxy } = setup();
      expect((await call(...args))?.status).toBe(404);
      expect(sent).toEqual([]);
      expect(proxy.openStreams).toBe(0);
    });
  }
});

test("a worker stopped by a settings change is told so", async () => {
  const { call, sent } = setup({ allowed: false });
  const response = await call();
  // 400: Codex shows it at once, where it retries a 404 five times.
  expect(response?.status).toBe(400);
  expect(await response?.text()).toContain("Settings → Codex");
  expect(sent).toEqual([]);
});

test("a worker between two model calls still counts as active, for a while", async () => {
  let now = 1_000_000;
  const { proxy, call } = setup({ now: () => now });
  expect(proxy.activeWorkers).toBe(0);
  await (await call())?.text();
  expect(proxy.openStreams).toBe(0);
  now += WORKER_GRACE_MS - 1;
  expect(proxy.activeWorkers).toBe(1);
  now += 1;
  expect(proxy.activeWorkers).toBe(0);
});

test("a refused call does not hold up a restart", async () => {
  const { proxy, call } = setup({ allowed: false });
  await call();
  expect(proxy.activeWorkers).toBe(0);
});

test("other requests are not the proxy's", async () => {
  const { proxy } = setup();
  for (const path of ["/internal/tools/web_search", `${CODEX_PROXY_PREFIX}x/responses`, "/"]) {
    const request = new Request(`http://h${path}`, { method: "POST" });
    expect(await proxy.handle(request, { clientAddress: "127.0.0.1", keepOpen() {} })).toBeNull();
  }
});

test("a 401 renews once and retries once", async () => {
  const { sent, refused, call } = setup({
    answer: (n) => new Response(n === 1 ? "" : "ok", { status: n === 1 ? 401 : 200 }),
    credentials: async (token) => ({ ...LOGIN, accessToken: token ? "renewed" : "real-access" }),
  });
  expect(await (await call())?.text()).toBe("ok");
  expect(refused).toEqual([undefined, "real-access"]);
  expect(sent[1]?.headers.get("authorization")).toBe("Bearer renewed");

  const always = setup({ answer: () => new Response("", { status: 401 }) });
  expect((await always.call())?.status).toBe(401);
  expect(always.sent).toHaveLength(2);
});

test("ChatGPT's own errors pass through, without its cookies", async () => {
  const { call } = setup({
    answer: () =>
      new Response("limit", {
        status: 429,
        headers: { "retry-after": "30", "set-cookie": "a=b", "content-encoding": "gzip" },
      }),
  });
  const response = await call();
  expect(response?.status).toBe(429);
  expect(response?.headers.get("retry-after")).toBe("30");
  expect(response?.headers.get("set-cookie")).toBeNull();
  expect(response?.headers.get("content-encoding")).toBeNull();
  expect(await response?.text()).toBe("limit");
});

test("no login says what to do; an outage is a 502 with nothing leaked", async () => {
  const out = setup({
    credentials: async () => {
      throw new SignInNeededError("Sign in again under Settings → Codex.");
    },
  });
  const response = await out.call();
  expect(response?.status).toBe(400);
  expect(await response?.text()).toContain("Sign in again");

  const down = setup({
    answer: () => {
      throw new Error("connect failed for Bearer real-access");
    },
  });
  const failed = await down.call();
  expect(failed?.status).toBe(502);
  expect(await failed?.text()).not.toContain("real-access");
  expect(down.proxy.openStreams).toBe(0);
});

test("an answer counts as open until it ends or the worker leaves", async () => {
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  let cancelled = 0;
  const { proxy, call } = setup({
    answer: () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start: (controller) => void streams.push(controller),
          cancel: () => void cancelled++,
        }),
      ),
  });
  const first = await call();
  const second = await call();
  expect(proxy.openStreams).toBe(2);
  streams[0]?.enqueue(new TextEncoder().encode("hi"));
  streams[0]?.close();
  expect(await first?.text()).toBe("hi");
  expect(proxy.openStreams).toBe(1);
  await second?.body?.cancel();
  expect(proxy.openStreams).toBe(0);
  expect(cancelled).toBe(1);
});
