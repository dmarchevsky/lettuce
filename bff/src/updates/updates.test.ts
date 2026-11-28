import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import type { RouteEnv } from "../route-env.ts";
import { compareReleaseTags, parseReleaseTag, stripBuildMetadata, UpdateChecker } from "./check.ts";
import { registerUpdatesRoutes } from "./routes.ts";
import {
  applyUpdateSettingsUpdate,
  DEFAULT_UPDATE_SETTINGS,
  InvalidUpdateSettingsError,
  parseStoredUpdateSettings,
  UpdateSettingsStore,
} from "./settings.ts";

describe("release tags", () => {
  test("build metadata is not a newer or older release", () => {
    expect(stripBuildMetadata("v0.51.1-letta_0.34.70+e41026bd")).toBe("v0.51.1-letta_0.34.70");
    expect(stripBuildMetadata("v0.51.1-letta_0.34.70")).toBe("v0.51.1-letta_0.34.70");
    // A deploy-manager build that could not name its commit still names its tag.
    expect(stripBuildMetadata("v0.51.1-letta_0.34.70+unknown")).toBe("v0.51.1-letta_0.34.70");
  });

  test("a tag parses into the numbers a comparison needs", () => {
    expect(parseReleaseTag("v0.51.1-letta_0.34.70")).toEqual({
      core: [0, 51, 1],
      letta: [0, 34, 70],
    });
    expect(parseReleaseTag("v0.51.1-letta_0.34.70+e41026bd")).not.toBeNull();
    expect(parseReleaseTag("dev")).toBeNull();
    expect(parseReleaseTag("0.51.1")).toBeNull();
    // Not semver-prerelease-legalese: the underscore is why the ordering is ours.
    expect(parseReleaseTag("v0.51.1-rc1")).toBeNull();
  });

  test("comparison is numeric, not string", () => {
    expect(compareReleaseTags("v0.51.1-letta_0.34.70", "v0.51.1-letta_0.34.70")).toBe(0);
    expect(compareReleaseTags("v0.51.1-letta_0.34.70", "v0.51.2-letta_0.34.70")).toBe(-1);
    expect(compareReleaseTags("v0.51.9-letta_0.34.70", "v0.51.10-letta_0.34.70")).toBe(-1);
    expect(compareReleaseTags("v0.9.0-letta_0.34.1", "v0.51.1-letta_0.34.70")).toBe(-1);
    expect(compareReleaseTags("v0.52.0-letta_0.34.70", "v0.51.1-letta_0.34.70")).toBe(1);
    // The pin only breaks a tie.
    expect(compareReleaseTags("v1.0.0-letta_0.34.1", "v1.0.0-letta_0.35.0")).toBe(-1);
  });

  test("an unknown tag compares to nothing", () => {
    expect(compareReleaseTags("dev", "v0.51.1-letta_0.34.70")).toBeNull();
    expect(compareReleaseTags("v0.51.1-letta_0.34.70", "nonsense")).toBeNull();
  });
});

describe("the checker", () => {
  const RUNNING = "v0.51.1-letta_0.34.70+e41026bd";

  /** A `fetch` that answers what it is told and counts how often it was asked. */
  function stub(reply: () => unknown, clock: { now: number }, status = 200) {
    const calls: number[] = [];
    const fetchImpl = (async () => {
      calls.push(clock.now);
      const body = reply();
      if (body instanceof Error) throw body;
      return Response.json(body, { status });
    }) as unknown as typeof fetch;
    return { fetchImpl, calls };
  }

  const release = (tag: string) => ({ tag_name: tag, html_url: `https://gh/${tag}` });

  test("a newer release is `available`, with its page", async () => {
    const clock = { now: 1_000 };
    const checker = new UpdateChecker({
      runningVersion: RUNNING,
      fetchImpl: stub(() => release("v0.52.0-letta_0.34.70"), clock).fetchImpl,
      now: () => clock.now,
    });
    const status = await checker.status({ enabled: true });
    expect(status.state).toBe("available");
    expect(status.latest).toBe("v0.52.0-letta_0.34.70");
    expect(status.url).toBe("https://gh/v0.52.0-letta_0.34.70");
    expect(status.tag).toBe("v0.51.1-letta_0.34.70");
    expect(status.checked_at).toBe(new Date(1_000).toISOString());
  });

  test("the same release is `current`, and a build ahead of the newest is not behind", async () => {
    const clock = { now: 1_000 };
    const checker = new UpdateChecker({
      runningVersion: RUNNING,
      fetchImpl: stub(() => release("v0.51.1-letta_0.34.70"), clock).fetchImpl,
      now: () => clock.now,
    });
    expect((await checker.status({ enabled: true })).state).toBe("current");

    const ahead = new UpdateChecker({
      runningVersion: "v0.99.0-letta_0.34.70",
      fetchImpl: stub(() => release("v0.51.1-letta_0.34.70"), clock).fetchImpl,
      now: () => clock.now,
    });
    expect((await ahead.status({ enabled: true })).state).toBe("current");
  });

  test("a version with no tag never asks GitHub", async () => {
    const clock = { now: 1_000 };
    const { fetchImpl, calls } = stub(() => release("v0.52.0-letta_0.34.70"), clock);
    const checker = new UpdateChecker({ runningVersion: "dev", fetchImpl, now: () => clock.now });
    const status = await checker.status({ enabled: true });
    expect(status.state).toBe("development");
    expect(status.tag).toBeNull();
    expect(calls).toHaveLength(0);
  });

  test("off means off: no request, and the switch is reported", async () => {
    const clock = { now: 1_000 };
    const { fetchImpl, calls } = stub(() => release("v0.52.0-letta_0.34.70"), clock);
    const checker = new UpdateChecker({ runningVersion: RUNNING, fetchImpl, now: () => clock.now });
    const status = await checker.status({ enabled: false });
    expect(status.state).toBe("off");
    expect(status.enabled).toBe(false);
    expect(calls).toHaveLength(0);
  });

  test("a read within the TTL is answered from the cache", async () => {
    const clock = { now: 1_000 };
    const { fetchImpl, calls } = stub(() => release("v0.52.0-letta_0.34.70"), clock);
    const checker = new UpdateChecker({
      runningVersion: RUNNING,
      fetchImpl,
      now: () => clock.now,
      ttlMs: 60_000,
      manualMinIntervalMs: 10,
    });
    await checker.status({ enabled: true });
    clock.now += 59_000;
    expect((await checker.status({ enabled: true })).latest).toBe("v0.52.0-letta_0.34.70");
    expect(calls).toHaveLength(1);
    clock.now += 2_000;
    await checker.status({ enabled: true });
    expect(calls).toHaveLength(2);
  });

  test("two reads in flight ask once", async () => {
    const clock = { now: 1_000 };
    const { fetchImpl, calls } = stub(() => release("v0.52.0-letta_0.34.70"), clock);
    const checker = new UpdateChecker({ runningVersion: RUNNING, fetchImpl, now: () => clock.now });
    const [a, b] = await Promise.all([
      checker.status({ enabled: true }),
      checker.status({ enabled: true }),
    ]);
    expect(a.state).toBe("available");
    expect(b.state).toBe("available");
    expect(calls).toHaveLength(1);
  });

  test("`Check now` beats the TTL but not the throttle", async () => {
    const clock = { now: 1_000 };
    const { fetchImpl, calls } = stub(() => release("v0.52.0-letta_0.34.70"), clock);
    const checker = new UpdateChecker({
      runningVersion: RUNNING,
      fetchImpl,
      now: () => clock.now,
      ttlMs: 60_000,
      manualMinIntervalMs: 30_000,
    });
    await checker.status({ enabled: true });
    clock.now += 1_000;
    await checker.status({ enabled: true, force: true });
    expect(calls).toHaveLength(1); // too soon: the cached answer is handed back
    clock.now += 30_000;
    await checker.status({ enabled: true, force: true });
    expect(calls).toHaveLength(2);
  });

  test("a failed ask is a state, not a crash, and keeps the release it last saw", async () => {
    const clock = { now: 1_000 };
    let mode: "ok" | "503" | "throw" = "ok";
    const checker = new UpdateChecker({
      runningVersion: RUNNING,
      now: () => clock.now,
      ttlMs: 1,
      manualMinIntervalMs: 0,
      fetchImpl: (async () =>
        mode === "throw"
          ? (() => {
              throw new Error("getaddrinfo ENOTFOUND api.github.com");
            })()
          : Response.json(mode === "ok" ? release("v0.52.0-letta_0.34.70") : {}, {
              status: mode === "503" ? 503 : 200,
            })) as unknown as typeof fetch,
    });
    await checker.status({ enabled: true });

    mode = "503";
    clock.now += 10_000;
    const failed = await checker.status({ enabled: true });
    expect(failed.state).toBe("unreachable");
    expect(failed.error).toContain("503");
    expect(failed.latest).toBe("v0.52.0-letta_0.34.70");

    mode = "throw";
    clock.now += 10_000;
    const gone = await checker.status({ enabled: true });
    expect(gone.state).toBe("unreachable");
    expect(gone.error).toContain("ENOTFOUND");
  });

  test("an answer that names nothing usable is `unknown`, never a false `up to date`", async () => {
    const clock = { now: 1_000 };
    const checker = new UpdateChecker({
      runningVersion: RUNNING,
      fetchImpl: stub(() => ({ message: "Not Found" }), clock).fetchImpl,
      now: () => clock.now,
    });
    expect((await checker.status({ enabled: true })).state).toBe("unknown");
  });
});

describe("the switch", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "updates-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("a missing or broken file means the default: ask", () => {
    expect(parseStoredUpdateSettings(null)).toEqual(DEFAULT_UPDATE_SETTINGS);
    expect(parseStoredUpdateSettings("{").checkEnabled).toBe(true);
    expect(parseStoredUpdateSettings('{"checkEnabled":"yes"}').checkEnabled).toBe(true);
    expect(parseStoredUpdateSettings('{"checkEnabled":false}').checkEnabled).toBe(false);
  });

  test("only the switch is the browser's to set", () => {
    expect(() => applyUpdateSettingsUpdate(DEFAULT_UPDATE_SETTINGS, null)).toThrow(
      InvalidUpdateSettingsError,
    );
    expect(() => applyUpdateSettingsUpdate(DEFAULT_UPDATE_SETTINGS, { enabled: true })).toThrow(
      InvalidUpdateSettingsError,
    );
    expect(applyUpdateSettingsUpdate(DEFAULT_UPDATE_SETTINGS, { checkEnabled: false })).toEqual({
      checkEnabled: false,
    });
  });

  test("the store round-trips, so off survives a restart", async () => {
    const file = join(dir, "update-settings.json");
    const store = new UpdateSettingsStore(file);
    expect(await store.checkEnabled()).toBe(true);
    await store.save({ checkEnabled: false });
    expect(new UpdateSettingsStore(file) && (await store.checkEnabled())).toBe(false);
  });
});

describe("the routes", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "updates-routes-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function app(options: { release: string; throws?: boolean }) {
    const calls: number[] = [];
    const clock = { now: 1_000 };
    const settings = new UpdateSettingsStore(join(dir, "update-settings.json"));
    const checker = new UpdateChecker({
      runningVersion: "v0.51.1-letta_0.34.70",
      now: () => clock.now,
      ttlMs: 60_000,
      manualMinIntervalMs: 30_000,
      fetchImpl: (async () => {
        calls.push(clock.now);
        if (options.throws) throw new Error("no route to host");
        return Response.json({
          tag_name: options.release,
          html_url: `https://gh/${options.release}`,
        });
      }) as unknown as typeof fetch,
    });
    const hono = new Hono<RouteEnv>();
    registerUpdatesRoutes(hono, { checker, settings });
    return { hono, calls, settings, clock };
  }

  /** Ask the app and read the body back: JSON when it answered with a status, text when it refused. */
  async function ask(hono: Hono<RouteEnv>, path: string, init?: RequestInit) {
    const response = await hono.request(path, init);
    const text = await response.text();
    return {
      status: response.status,
      body: response.headers.get("content-type")?.includes("json")
        ? (JSON.parse(text) as Record<string, unknown>)
        : text,
    };
  }

  test("GET reports, POST re-checks, PUT switches — and each is the same shape", async () => {
    const { hono } = app({ release: "v0.52.0-letta_0.34.70" });
    expect((await ask(hono, "/api/updates")).body).toMatchObject({
      state: "available",
      enabled: true,
    });
    expect((await ask(hono, "/api/updates/check", { method: "POST" })).body).toMatchObject({
      state: "available",
    });
    expect(
      (
        await ask(hono, "/api/updates/settings", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ checkEnabled: false }),
        })
      ).body,
    ).toMatchObject({ state: "off", enabled: false });

    // Off is off: the cached answer is not served any more.
    expect((await ask(hono, "/api/updates")).body).toMatchObject({ state: "off" });
  });

  test("a body that is not the switch is refused, not ignored", async () => {
    const { hono } = app({ release: "v0.52.0-letta_0.34.70" });
    const bad = await ask(hono, "/api/updates/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ checkEnabled: "sometimes" }),
    });
    expect(bad.status).toBe(400);
    expect(bad.body).toContain("checkEnabled");
    expect((await ask(hono, "/api/updates")).body).toMatchObject({ enabled: true });
  });

  test("a GitHub that never answers cannot hang the route", async () => {
    const { hono } = app({ release: "v0.52.0-letta_0.34.70", throws: true });
    expect((await ask(hono, "/api/updates")).body).toMatchObject({ state: "unreachable" });
  });
});
