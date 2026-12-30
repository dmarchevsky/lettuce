import { describe, expect, test } from "bun:test";
import { ChatGptLogin, SignInNeededError, type StoredLogin } from "./login.ts";
import { type ChatGptOAuthConfig, ChatGptProviderSync } from "./provider-sync.ts";

const START = Date.UTC(2026, 11, 30);
const DAY = 24 * 60 * 60_000;

/** The real login over a fake OpenAI, wired to the sync the way `index.ts` does it. */
function setup(options: { on?: boolean; signedIn?: boolean; accountId?: string | null } = {}) {
  const f = {
    now: START,
    on: options.on ?? true,
    ready: true,
    /** Set to make the next pushes fail. */
    connectError: null as string | null,
    disconnectError: null as string | null,
    /** Set to make a push land and then report a failure, as a timeout does. */
    landsThenFails: false,
    /** Whether the app-server holds the connection. */
    connected: false,
    /** ChatGPT answers 401 to this token. */
    refusedToken: null as string | null,
    /** How long an issued token lives. */
    lifetime: 10 * DAY,
    switchFails: false,
    /** How often agents were moved off the plan's models. */
    movedOff: 0,
    renewal: "ok" as "ok" | "refused" | "down",
    renewals: 0,
    logs: [] as string[],
    /** Everything the app-server was told, in order. */
    sent: [] as (ChatGptOAuthConfig | "disconnect")[],
  };
  const issued = () =>
    `h.${Buffer.from(JSON.stringify({ exp: (f.now + f.lifetime) / 1000 })).toString("base64url")}.SECRET${f.renewals}`;
  const account = options.accountId === undefined ? "acct" : options.accountId;
  const fresh = (): StoredLogin => ({
    accessToken: issued(),
    refreshToken: "SECRET-refresh",
    accountId: account,
    email: "you@example.com",
    plan: "plus",
    rejected: false,
  });
  let stored: StoredLogin | null = options.signedIn === false ? null : fresh();
  const login = new ChatGptLogin({
    log: (message) => f.logs.push(message),
    now: () => f.now,
    io: {
      read: async () => stored,
      write: async (next) => {
        stored = next;
      },
      clear: async () => {
        stored = null;
      },
    },
    fetch: async (url) => {
      if (url.endsWith("/usercode")) {
        return Response.json({ device_auth_id: "d", user_code: "AB-12", interval: "5" });
      }
      if (url.endsWith("/deviceauth/token")) {
        return Response.json({ authorization_code: "c", code_verifier: "v" });
      }
      if (url.endsWith("/revoke")) return new Response("{}");
      if (f.renewal === "down") return new Response("busy", { status: 503 });
      if (f.renewal === "refused")
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      f.renewals++;
      // A loop here would never let the test's own timers run: end it so it can fail.
      if (f.renewals > 20) return new Response("runaway", { status: 503 });
      return Response.json({
        access_token: issued(),
        refresh_token: "SECRET-refresh-next",
        id_token: `h.${Buffer.from(
          JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct" } }),
        ).toString("base64url")}.SECRET-id`,
      });
    },
    onChange: () => sync.settle(),
  });
  const sync = new ChatGptProviderSync({
    login,
    enabled: {
      isOn: async () => f.on,
      set: async (on) => {
        if (f.switchFails) throw new Error("disk full");
        f.on = on;
      },
    },
    isReady: () => f.ready,
    connect: async (config) => {
      if (f.connectError) throw new Error(f.connectError);
      f.sent.push(config);
      f.connected = true;
      if (f.landsThenFails) throw new Error("timed out after landing");
    },
    isConnected: async () => f.connected,
    tokenRefused: async () => f.refusedToken !== null && stored?.accessToken === f.refusedToken,
    disconnect: async () => {
      if (f.disconnectError) throw new Error(f.disconnectError);
      f.sent.push("disconnect");
      f.connected = false;
    },
    onDisconnected: async () => {
      f.movedOff++;
    },
    log: (message) => f.logs.push(message),
  });
  /** Every background pass queued so far has ended. */
  const settled = async () => {
    for (let i = 0; i < 5; i++) {
      await Bun.sleep(1);
      await sync.reconcile().catch(() => {});
    }
  };
  return { f, login, sync, settled, token: () => stored?.accessToken };
}

const pushed = (sent: (ChatGptOAuthConfig | "disconnect")[]) =>
  sent.map((entry) => (entry === "disconnect" ? entry : entry.access_token));

describe("what the app-server is given", () => {
  test("the access token, its account and its real expiry, and nothing to renew it with", async () => {
    const { f, sync, token } = setup();
    await sync.reconcile();
    expect(f.sent).toEqual([
      {
        access_token: token() as string,
        id_token: expect.any(String),
        account_id: "acct",
        expires_at: START + 10 * DAY,
      },
    ]);
    expect(JSON.stringify(f.sent)).not.toContain("SECRET-refresh");
    expect(JSON.stringify(f.sent)).not.toContain("refresh_token");
  });

  test("the real id token never leaves, and no token is logged", async () => {
    const { f, login, settled } = setup({ signedIn: false });
    await login.start();
    await settled();
    expect(f.sent).toHaveLength(1);
    expect(JSON.stringify(f.sent)).not.toContain("SECRET-id");
    expect(f.logs.join()).not.toContain("SECRET");
  });

  test("a login that names no account is refused with a reason, not sent", async () => {
    const { f, sync } = setup({ on: false, accountId: null });
    await expect(sync.enable()).rejects.toThrow("account");
    expect(f.sent).toEqual([]);
    expect(f.on).toBe(false);
  });
});

describe("when it runs", () => {
  test("on every app-server connect, whatever the last one was given", async () => {
    const { f, sync, settled } = setup();
    sync.reconnected();
    await settled();
    expect(f.sent).toHaveLength(1);
    sync.reconnected();
    await settled();
    expect(f.sent).toHaveLength(2);
  });

  test("after a sign-in and after a sign-out", async () => {
    const { f, login, settled, token } = setup({ signedIn: false });
    await login.start();
    await settled();
    expect(pushed(f.sent)).toEqual([token() as string]);
    await login.signOut();
    await settled();
    expect(f.sent.at(-1)).toBe("disconnect");
    expect(f.on).toBe(true);
    expect(f.movedOff).toBe(1);
  });

  test("after a renewal a Codex worker caused", async () => {
    const { f, login, sync, settled, token } = setup();
    await sync.reconcile();
    const old = token() as string;
    await login.credentials(old);
    await settled();
    expect(token()).not.toBe(old);
    expect(pushed(f.sent)).toEqual([old, token() as string]);
  });

  test("when the provider is added and removed", async () => {
    const { f, sync } = setup({ on: false });
    await sync.enable();
    expect(f.on).toBe(true);
    await sync.disable();
    expect(f.on).toBe(false);
    expect(f.sent).toHaveLength(2);
    expect(f.sent.at(-1)).toBe("disconnect");
    expect(f.movedOff).toBe(1);
  });

  test("an unchanged token is not sent again", async () => {
    const { f, sync } = setup();
    await sync.reconcile();
    await sync.reconcile();
    expect(f.sent).toHaveLength(1);
  });

  test("not while the app-server is away; the next connect catches up", async () => {
    const { f, sync, settled } = setup();
    f.ready = false;
    await sync.reconcile();
    expect(f.sent).toEqual([]);
    f.ready = true;
    sync.reconnected();
    await settled();
    expect(f.sent).toHaveLength(1);
  });
});

describe("off", () => {
  test("does nothing at all, so a connection made with letta connect is left alone", async () => {
    const { f, login, sync, settled } = setup({ on: false });
    sync.reconnected();
    await login.signOut();
    await settled();
    expect(f.sent).toEqual([]);
  });

  test("adding it without a sign-in asks for one and stays off", async () => {
    const { f, sync } = setup({ on: false, signedIn: false });
    await expect(sync.enable()).rejects.toBeInstanceOf(SignInNeededError);
    expect(f.on).toBe(false);
  });

  test("a failed connect leaves it off, and a failed disconnect leaves it on", async () => {
    const { f, sync } = setup({ on: false });
    f.connectError = "no";
    await expect(sync.enable()).rejects.toThrow("no");
    expect(f.on).toBe(false);
    f.connectError = null;
    await sync.enable();
    f.disconnectError = "still there";
    await expect(sync.disable()).rejects.toThrow("still there");
    expect(f.on).toBe(true);
  });
});

describe("getting back in step", () => {
  test("a connection that disappeared is made again with the same token", async () => {
    const { f, sync } = setup();
    await sync.reconcile();
    f.connected = false;
    await sync.reconcile();
    expect(f.sent).toHaveLength(2);
    expect(f.connected).toBe(true);
  });

  test("a disconnect that landed and then failed is undone by the next check", async () => {
    const { f, sync } = setup();
    await sync.reconcile();
    f.disconnectError = "timed out";
    f.connected = false;
    await expect(sync.disable()).rejects.toThrow("timed out");
    await sync.reconcile();
    expect(f.on).toBe(true);
    expect(f.connected).toBe(true);
  });

  test("an add that landed and then failed takes the token back out", async () => {
    const { f, sync } = setup({ on: false });
    f.landsThenFails = true;
    await expect(sync.enable()).rejects.toThrow("after landing");
    expect(f.connected).toBe(false);
    expect(f.on).toBe(false);
  });

  test("an add that cannot be stored sends nothing", async () => {
    const { f, sync } = setup({ on: false });
    f.switchFails = true;
    await expect(sync.enable()).rejects.toThrow("disk full");
    expect(f.sent).toEqual([]);
  });

  test("a token that can be neither used nor taken back stays listed, so it can be removed", async () => {
    const { f, sync } = setup({ on: false });
    f.landsThenFails = true;
    f.disconnectError = "away";
    await expect(sync.enable()).rejects.toThrow("Disconnect");
    expect(f.on).toBe(true);
  });

  test("a token ChatGPT refuses early is replaced by the hourly check", async () => {
    const { f, sync, settled, token } = setup();
    await sync.reconcile();
    f.refusedToken = token() as string;
    await sync.check();
    await settled();
    expect(f.renewals).toBe(1);
    expect(pushed(f.sent)).toEqual([f.refusedToken, token() as string]);
  });

  test("a login ChatGPT ended is disconnected by the hourly check", async () => {
    const { f, login, sync, settled, token } = setup();
    await sync.reconcile();
    f.refusedToken = token() as string;
    f.renewal = "refused";
    await sync.check();
    await settled();
    expect(f.sent.at(-1)).toBe("disconnect");
    expect((await login.status()).state).toBe("expired");
  });

  test("an accepted token is left alone by the hourly check", async () => {
    const { f, sync } = setup();
    await sync.check();
    await sync.check();
    expect(f.renewals).toBe(0);
    expect(f.sent).toHaveLength(1);
  });
});

describe("renewing early", () => {
  test("tokens that never live two days are renewed once a check, not in a loop", async () => {
    const { f, sync, settled } = setup();
    f.lifetime = DAY;
    f.now = START + 9 * DAY;
    await sync.reconcile();
    await settled();
    expect(f.renewals).toBe(1);
    f.now += 60 * 60_000;
    sync.settle();
    await settled();
    expect(f.renewals).toBe(2);
  });

  test("a renewal that brings no usable token is not repeated at once", async () => {
    const { f, sync } = setup();
    f.lifetime = -DAY;
    f.now = START + 11 * DAY;
    await sync.reconcile().catch(() => {});
    // Not `settled()`: its own passes would each renew a token that is over.
    await Bun.sleep(30);
    expect(f.renewals).toBe(1);
  });

  test("not before the token is 8 days old, and at once when it is", async () => {
    const { f, sync, settled } = setup();
    await sync.reconcile();
    f.now = START + 8 * DAY - 60_000;
    await sync.reconcile();
    expect(f.renewals).toBe(0);
    f.now = START + 8 * DAY + 60_000;
    await sync.reconcile();
    await settled();
    expect(f.renewals).toBe(1);
    expect(f.sent).toHaveLength(2);
    expect(f.sent.at(-1)).toMatchObject({ expires_at: f.now + 10 * DAY });
  });

  test("while OpenAI is down the working token stays, and the next check renews", async () => {
    const { f, sync } = setup();
    await sync.reconcile();
    f.now = START + 9 * DAY;
    f.renewal = "down";
    await sync.reconcile();
    expect(f.sent).toHaveLength(1);
    f.renewal = "ok";
    f.now += 60 * 60_000;
    await sync.reconcile();
    expect(f.sent).toHaveLength(2);
  });

  test("a refused renewal disconnects, once", async () => {
    const { f, sync, settled } = setup();
    await sync.reconcile();
    f.now = START + 9 * DAY;
    f.renewal = "refused";
    await sync.reconcile();
    await settled();
    expect(pushed(f.sent).filter((entry) => entry === "disconnect")).toHaveLength(1);
  });

  test("a push that failed is tried again on the next check", async () => {
    const { f, sync, settled } = setup();
    f.connectError = "timed out";
    sync.settle();
    await Bun.sleep(5);
    expect(f.logs.join()).toContain("timed out");
    f.connectError = null;
    await settled();
    expect(f.sent).toHaveLength(1);
  });
});
