/**
 * Subscription mode over the real routes, with an in-memory Codex home and a fake
 * ChatGPT: what is written where agents can read, what a browser is told, and what
 * the `codex` profile token still switches off.
 */
import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import type { RouteEnv } from "../route-env.ts";
import { ChatGptLogin, type StoredLogin } from "./chatgpt/login.ts";
import { codexProxyBaseUrl } from "./chatgpt/proxy.ts";
import { createProxySwitch } from "./chatgpt/switch.ts";
import { registerCodexRoutes } from "./routes.ts";
import { type CodexFileIo, reapplyCodexSettings } from "./service.ts";
import { CODEX_AUTH_PATH, CODEX_CONFIG_PATH, CODEX_SETTINGS_PATH } from "./settings.ts";

const ACCESS = "SECRET-access-token";
const REFRESH = "SECRET-refresh-token";
const PROXY = codexProxyBaseUrl(3000);

const login = (over: Partial<StoredLogin> = {}): StoredLogin => ({
  accessToken: ACCESS,
  refreshToken: REFRESH,
  accountId: "SECRET-account",
  email: "you@example.com",
  plan: "plus",
  rejected: false,
  ...over,
});

function setup(
  options: { login?: StoredLogin | null; codexEnabled?: boolean; signedInByUser?: boolean } = {},
) {
  const files = new Map<string, string>();
  const io: CodexFileIo = {
    read: async (path) => files.get(path) ?? null,
    write: async (path, content) => void files.set(path, content),
    listFiles: async () => null,
  };
  let stored = options.login ?? null;
  const asked: string[] = [];
  const chatgpt = new ChatGptLogin({
    log: () => {},
    fetch: async (url) => {
      asked.push(new URL(url).pathname);
      if (url.includes("usercode")) {
        return Response.json({
          device_auth_id: "SECRET-device",
          user_code: "AB-12",
          interval: "5",
        });
      }
      return new Response("{}", { status: url.includes("deviceauth") ? 403 : 200 });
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
  let on = false;
  const switched: boolean[] = [];
  const proxySwitch = {
    isOn: async () => on,
    set: async (next: boolean) => {
      switched.push(next);
      on = next;
    },
  };
  const app = new Hono<RouteEnv>();
  registerCodexRoutes(app, {
    isReady: () => true,
    codexEnabled: options.codexEnabled ?? true,
    planWritable: options.signedInByUser ?? true,
    io,
    login: chatgpt,
    proxyBaseUrl: PROXY,
    proxySwitch,
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await app.request(path, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, text: await response.text() };
  };
  return { files, io, proxySwitch, switched, chatgpt, asked, call, stored: () => stored };
}

const everyFile = (files: Map<string, string>) => [...files.values()].join("\n");

test("workers cannot be allowed on the subscription before signing in", async () => {
  const f = setup();
  const answer = await f.call("PUT", "/api/codex/settings", {
    enabled: true,
    mode: "subscription",
  });
  expect(answer).toEqual({
    status: 400,
    text: "Sign in to ChatGPT before enabling Codex workers",
  });
  expect(f.files.size).toBe(0);
});

test("a subscription save points Codex at the proxy and writes no token", async () => {
  const f = setup({ login: login() });
  const answer = await f.call("PUT", "/api/codex/settings", {
    enabled: true,
    mode: "subscription",
  });
  expect(answer.status).toBe(200);
  expect(f.files.get(CODEX_CONFIG_PATH)).toContain(PROXY);
  expect(everyFile(f.files) + answer.text).not.toContain("SECRET");
});

test("switching to the subscription and back loses nothing", async () => {
  const f = setup({ login: login() });
  const endpoint = {
    enabled: true,
    baseUrl: "http://192.0.2.10:8080/v1",
    model: "qwen3-coder",
    apiKey: "my-endpoint-key",
    contextWindow: 65536,
  };
  await f.call("PUT", "/api/codex/settings", endpoint);
  const before = f.files.get(CODEX_CONFIG_PATH) as string;
  await f.call("PUT", "/api/codex/settings", { mode: "subscription", subscriptionModel: "gpt-x" });
  expect(f.files.get(CODEX_CONFIG_PATH)).not.toBe(before);
  await f.call("PUT", "/api/codex/settings", { mode: "endpoint" });
  expect(f.files.get(CODEX_CONFIG_PATH)).toBe(before);
  expect(JSON.parse(f.files.get(CODEX_SETTINGS_PATH) as string).subscriptionModel).toBe("gpt-x");
});

test("a reconnect re-renders the same subscription files", async () => {
  const f = setup({ login: login() });
  await f.call("PUT", "/api/codex/settings", { enabled: true, mode: "subscription" });
  const before = new Map(f.files);
  expect(await reapplyCodexSettings(f.io, { profileEnabled: true, proxyBaseUrl: PROXY })).toBe(
    true,
  );
  expect(f.files).toEqual(before);
});

test("dropping the profile switches subscription workers off and keeps the choice", async () => {
  const f = setup({ login: login() });
  await f.call("PUT", "/api/codex/settings", { enabled: true, mode: "subscription" });
  await reapplyCodexSettings(f.io, { profileEnabled: false, proxyBaseUrl: PROXY });
  expect(JSON.parse(f.files.get(CODEX_SETTINGS_PATH) as string)).toMatchObject({
    enabled: false,
    mode: "subscription",
  });
  expect(f.files.has(CODEX_AUTH_PATH)).toBe(true);
});

test("the sign-in routes answer 404 with the profile off, and reach nobody", async () => {
  const f = setup({ login: login(), codexEnabled: false });
  for (const [method, path] of [
    ["GET", "/api/codex/chatgpt"],
    ["POST", "/api/codex/chatgpt/login"],
    ["DELETE", "/api/codex/chatgpt/login"],
    ["DELETE", "/api/codex/chatgpt"],
  ] as const) {
    expect((await f.call(method, path)).status).toBe(404);
  }
  expect(f.asked).toEqual([]);
  expect(f.stored()).not.toBeNull();
});

test("no sign-in answer carries a token", async () => {
  const f = setup({ login: login() });
  const status = await f.call("GET", "/api/codex/chatgpt");
  expect(JSON.parse(status.text)).toEqual({
    state: "signed_in",
    email: "you@example.com",
    plan: "plus",
    writable: true,
  });
  const out = await f.call("DELETE", "/api/codex/chatgpt");
  expect(JSON.parse(out.text)).toEqual({ state: "signed_out", error: null, writable: true });
  expect(f.stored()).toBeNull();

  const started = await f.call("POST", "/api/codex/chatgpt/login");
  expect(JSON.parse(started.text)).toMatchObject({ state: "waiting", code: "AB-12" });
  const cancelled = await f.call("DELETE", "/api/codex/chatgpt/login");
  expect(JSON.parse(cancelled.text)).toEqual({
    state: "signed_out",
    error: null,
    writable: true,
  });
  expect(status.text + out.text + started.text + cancelled.text).not.toContain("SECRET");
});

test("with nobody signing in, nothing can put workers on the plan or touch the login", async () => {
  const f = setup({ login: login(), signedInByUser: false });
  const put = (body: unknown) => f.call("PUT", "/api/codex/settings", body);
  for (const answer of [
    await put({ enabled: true, mode: "subscription" }),
    await f.call("POST", "/api/codex/chatgpt/login"),
    await f.call("DELETE", "/api/codex/chatgpt/login"),
    await f.call("DELETE", "/api/codex/chatgpt"),
  ]) {
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("SIGNIN=password");
  }
  expect(f.files.size).toBe(0);
  expect(f.asked).toEqual([]);
  expect(f.stored()).not.toBeNull();
  expect(await f.proxySwitch.isOn()).toBe(false);
  expect(JSON.parse((await f.call("GET", "/api/codex/chatgpt")).text)).toMatchObject({
    state: "signed_in",
    writable: false,
  });
});

test("with nobody signing in, an endpoint still saves and workers can still be stopped", async () => {
  const f = setup({ login: login(), signedInByUser: false });
  await f.proxySwitch.set(true);
  const put = (body: unknown) => f.call("PUT", "/api/codex/settings", body);
  expect((await put({ enabled: false, mode: "subscription" })).status).toBe(200);
  expect(await f.proxySwitch.isOn()).toBe(false);
  const endpoint = { baseUrl: "http://192.0.2.10:8080/v1", model: "m" };
  expect((await put({ enabled: true, mode: "endpoint", ...endpoint })).status).toBe(200);
});

test("the proxy opens only for enabled subscription workers", async () => {
  const f = setup({ login: login() });
  const put = (body: unknown) => f.call("PUT", "/api/codex/settings", body);
  await put({ enabled: false, mode: "subscription" });
  expect(await f.proxySwitch.isOn()).toBe(false);
  await put({ enabled: true });
  expect(await f.proxySwitch.isOn()).toBe(true);
  await put({ enabled: false });
  expect(await f.proxySwitch.isOn()).toBe(false);
  await put({ enabled: true });
  await put({ mode: "endpoint", baseUrl: "http://192.0.2.10:8080/v1", model: "m" });
  expect(await f.proxySwitch.isOn()).toBe(false);
});

test("an agent editing the settings file cannot open the proxy", async () => {
  const f = setup({ login: login() });
  await f.call("PUT", "/api/codex/settings", { enabled: true, mode: "subscription" });
  const opened = f.files.get(CODEX_SETTINGS_PATH) as string;
  await f.call("PUT", "/api/codex/settings", { enabled: false });
  f.files.set(CODEX_SETTINGS_PATH, opened);
  await reapplyCodexSettings(f.io, { profileEnabled: true, proxyBaseUrl: PROXY });
  expect(await f.proxySwitch.isOn()).toBe(false);
  // The screen shows workers as off too: that is what they are, and ticking them on is the way back.
  const shown = JSON.parse((await f.call("GET", "/api/codex/settings")).text);
  expect(shown.settings).toMatchObject({ enabled: false, mode: "subscription" });
});

test("a save that fails leaves the proxy shut", async () => {
  const f = setup({ login: login() });
  await f.call("PUT", "/api/codex/settings", { enabled: true, mode: "subscription" });
  f.io.write = async () => {
    throw new Error("disk full");
  };
  expect((await f.call("PUT", "/api/codex/settings", { enabled: false })).status).toBe(502);
  expect(await f.proxySwitch.isOn()).toBe(false);
});

test("the switch is a private file, off when missing or unreadable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-switch-"));
  try {
    const proxySwitch = createProxySwitch(dir);
    expect(await proxySwitch.isOn()).toBe(false);
    await proxySwitch.set(true);
    expect(await createProxySwitch(dir).isOn()).toBe(true);
    const [name, ...rest] = await readdir(dir);
    expect(rest).toEqual([]);
    expect((await stat(join(dir, name as string))).mode & 0o777).toBe(0o600);
    await writeFile(join(dir, name as string), "{ broken");
    expect(await proxySwitch.isOn()).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a save that keeps workers on the subscription never shuts the proxy", async () => {
  const f = setup({ login: login() });
  await f.call("PUT", "/api/codex/settings", { enabled: true, mode: "subscription" });
  await f.call("PUT", "/api/codex/settings", { subscriptionModel: "gpt-x" });
  expect((await f.call("PUT", "/api/codex/settings", { subscriptionModel: 7 })).status).toBe(400);
  expect(f.switched).not.toContain(false);
  expect(await f.proxySwitch.isOn()).toBe(true);
});
