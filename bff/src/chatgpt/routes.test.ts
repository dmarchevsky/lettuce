/** The sign-in over the real routes, with a fake ChatGPT: what a browser is told, and who may ask. */
import { expect, test } from "bun:test";
import { Hono } from "hono";
import type { RouteEnv } from "../route-env.ts";
import { ChatGptLogin, type StoredLogin } from "./login.ts";
import { type ChatGptRouteDeps, registerChatGptRoutes } from "./routes.ts";

const LOGIN: StoredLogin = {
  accessToken: "SECRET-access-token",
  refreshToken: "SECRET-refresh-token",
  accountId: "SECRET-account",
  email: "you@example.com",
  plan: "plus",
  rejected: false,
};

function setup(over: Partial<ChatGptRouteDeps> & { login?: never; stored?: StoredLogin } = {}) {
  let stored = over.stored ?? null;
  const asked: string[] = [];
  const login = new ChatGptLogin({
    log: () => {},
    fetch: async (url) => {
      asked.push(new URL(url).pathname);
      return url.includes("usercode")
        ? Response.json({ device_auth_id: "SECRET-device", user_code: "AB-12", interval: "5" })
        : new Response("{}", { status: url.includes("deviceauth") ? 403 : 200 });
    },
    io: {
      read: async () => stored,
      write: async (next) => {
        stored = next;
      },
      clear: async () => {
        stored = null;
      },
    },
  });
  const app = new Hono<RouteEnv>();
  registerChatGptRoutes(app, {
    writable: true,
    usedBy: async () => ({ mainModel: true, codexWorkers: false }),
    agentsLeft: async () => 2,
    isReady: () => true,
    readUsage: async () => {
      throw new Error("not asked for");
    },
    ...over,
    login,
  });
  const call = async (method: string, path: string) => {
    const response = await app.request(path, { method });
    return { status: response.status, text: await response.text() };
  };
  return { call, asked, stored: () => stored };
}

const EVERY_CHANGE = [
  ["POST", "/api/chatgpt/login"],
  ["DELETE", "/api/chatgpt/login"],
  ["DELETE", "/api/chatgpt"],
] as const;

test("no sign-in answer carries a token", async () => {
  const f = setup({ stored: LOGIN });
  const extra = { writable: true, usedBy: { mainModel: true, codexWorkers: false } };
  const status = await f.call("GET", "/api/chatgpt");
  expect(JSON.parse(status.text)).toEqual({
    state: "signed_in",
    email: "you@example.com",
    plan: "plus",
    ...extra,
  });
  const out = await f.call("DELETE", "/api/chatgpt");
  expect(JSON.parse(out.text)).toEqual({ state: "signed_out", error: null, ...extra });
  expect(f.stored()).toBeNull();
  const started = await f.call("POST", "/api/chatgpt/login");
  expect(JSON.parse(started.text)).toMatchObject({ state: "waiting", code: "AB-12" });
  const cancelled = await f.call("DELETE", "/api/chatgpt/login");
  expect(JSON.parse(cancelled.text)).toEqual({ state: "signed_out", error: null, ...extra });
  expect(status.text + out.text + started.text + cancelled.text).not.toContain("SECRET");
});

test("with nobody signing in, the login can be seen and not touched", async () => {
  const f = setup({ stored: LOGIN, writable: false });
  for (const [method, path] of EVERY_CHANGE) {
    const answer = await f.call(method, path);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("SIGNIN=password");
  }
  expect(f.asked).toEqual([]);
  expect(f.stored()).not.toBeNull();
  expect(JSON.parse((await f.call("GET", "/api/chatgpt")).text)).toMatchObject({
    state: "signed_in",
    writable: false,
  });
});

test("a plan nobody is signed in to says how many agents are still on it", async () => {
  const read = async (over: Parameters<typeof setup>[0]) =>
    JSON.parse((await setup(over).call("GET", "/api/chatgpt")).text);
  expect(await read({})).toMatchObject({ state: "signed_out", agentsLeft: 2 });
  expect(await read({ stored: { ...LOGIN, rejected: true } })).toMatchObject({ agentsLeft: 2 });
  // Nothing to say while it works, or while it is no provider.
  expect(await read({ stored: LOGIN })).not.toHaveProperty("agentsLeft");
  expect(
    await read({ usedBy: async () => ({ mainModel: false, codexWorkers: true }) }),
  ).not.toHaveProperty("agentsLeft");
});

test("usage is upstream's answer, or upstream's reason", async () => {
  const usage = {
    providerName: "chatgpt-plus-pro",
    fetchedAt: "2026-12-30T00:00:00.000Z",
    summary: "",
    primary: { label: "5h", usedPercent: 12, windowDurationMins: 300, resetsAt: null },
    secondary: null,
    additional: [],
  };
  const ok = setup({ readUsage: async () => usage });
  expect(JSON.parse((await ok.call("GET", "/api/chatgpt/usage")).text)).toEqual({ usage });
  const failing = setup({
    readUsage: async () => {
      throw new Error("rate limited");
    },
  });
  expect(await failing.call("GET", "/api/chatgpt/usage")).toEqual({
    status: 502,
    text: "rate limited",
  });
});

test("usage is not asked for when the plan is no provider or the app-server is away", async () => {
  const off = setup({ usedBy: async () => ({ mainModel: false, codexWorkers: true }) });
  expect((await off.call("GET", "/api/chatgpt/usage")).status).toBe(404);
  const away = setup({ isReady: () => false });
  expect((await away.call("GET", "/api/chatgpt/usage")).status).toBe(503);
});
