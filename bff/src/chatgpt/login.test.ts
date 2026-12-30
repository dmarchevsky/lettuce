import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ChatGptLogin,
  createLoginFileIo,
  type LoginIo,
  SignInNeededError,
  type StoredLogin,
} from "./login.ts";

const NOW = Date.UTC(2026, 11, 29);
const jwt = (claims: object) =>
  `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s${Math.random()}`;
const access = (minutes: number) => jwt({ exp: Math.floor(NOW / 1000) + minutes * 60 });

function memoryIo(initial: StoredLogin | null = null) {
  const state = { login: initial, writes: 0 };
  const io: LoginIo = {
    read: async () => state.login,
    write: async (login) => {
      state.writes++;
      state.login = login;
    },
    clear: async () => {
      state.login = null;
    },
  };
  return { io, state };
}

const stored = (over: Partial<StoredLogin> = {}): StoredLogin => ({
  accessToken: access(60),
  refreshToken: "refresh-1",
  accountId: "acct",
  email: "me@example.com",
  plan: "plus",
  rejected: false,
  ...over,
});

type Call = { url: string; body: string };

function setup(
  options: {
    login?: StoredLogin | null;
    answer?: (call: Call, n: number) => Response | Promise<Response>;
  } = {},
) {
  const { io, state } = memoryIo(options.login ?? null);
  const calls: Call[] = [];
  const logs: string[] = [];
  let now = NOW;
  const login = new ChatGptLogin({
    io,
    log: (message) => logs.push(message),
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    fetch: async (url, init) => {
      const call = { url, body: String(init?.body) };
      calls.push(call);
      return (await options.answer?.(call, calls.length)) ?? new Response("{}", { status: 500 });
    },
  });
  return { login, state, calls, logs };
}

/** Until the background sign-in has ended, one way or the other. */
async function ended(login: ChatGptLogin) {
  for (let i = 0; i < 200 && (await login.status()).state === "waiting"; i++) await Bun.sleep(1);
  return login.status();
}

/** Until a background step reached its point, bounded by one loose ceiling. */
async function settled(condition: () => boolean) {
  for (let i = 0; i < 200 && !condition(); i++) await Bun.sleep(1);
  if (!condition()) throw new Error("The background step never reached the point.");
}

const code = () => Response.json({ device_auth_id: "dev", user_code: "ABCD-1234", interval: "5" });

describe("signing in", () => {
  test("shows the code, waits for approval, and stores the login", async () => {
    let polls = 0;
    const { login, state, calls } = setup({
      answer: ({ url }) => {
        if (url.endsWith("/deviceauth/usercode")) return code();
        if (url.endsWith("/deviceauth/token")) {
          polls++;
          // Not approved yet is a 403 or a 404, not an error.
          if (polls < 3) return new Response("{}", { status: polls === 1 ? 403 : 404 });
          return Response.json({
            authorization_code: "the-code",
            code_verifier: "ver",
            code_challenge: "ch",
          });
        }
        return Response.json({
          access_token: access(60),
          refresh_token: "refresh-1",
          id_token: jwt({
            email: "me@example.com",
            "https://api.openai.com/auth": {
              chatgpt_account_id: "acct",
              chatgpt_plan_type: "plus",
            },
          }),
        });
      },
    });
    expect(await login.start()).toEqual({
      state: "waiting",
      url: "https://auth.openai.com/codex/device",
      code: "ABCD-1234",
      expiresAt: new Date(NOW + 15 * 60_000).toISOString(),
    });
    expect(await ended(login)).toEqual({
      state: "signed_in",
      email: "me@example.com",
      plan: "plus",
    });
    expect(state.login).toMatchObject({ refreshToken: "refresh-1", accountId: "acct" });
    const exchange = new URLSearchParams(calls.at(-1)?.body);
    expect(Object.fromEntries(exchange)).toMatchObject({
      grant_type: "authorization_code",
      code: "the-code",
      code_verifier: "ver",
      redirect_uri: "https://auth.openai.com/deviceauth/callback",
    });
  });

  test("a code nobody approves ends with a reason", async () => {
    const { login, state } = setup({
      answer: ({ url }) =>
        url.endsWith("/usercode") ? code() : new Response("{}", { status: 403 }),
    });
    await login.start();
    expect(await ended(login)).toMatchObject({
      state: "signed_out",
      error: expect.stringContaining("expired"),
    });
    expect(state.login).toBeNull();
  });

  test("cancelling stores nothing, even when the approval arrives afterwards", async () => {
    const approval = Promise.withResolvers<Response>();
    const { login, state } = setup({
      answer: ({ url }) => (url.endsWith("/usercode") ? code() : approval.promise),
    });
    await login.start();
    login.cancel();
    approval.resolve(Response.json({ authorization_code: "c", code_verifier: "v" }));
    await Bun.sleep(5);
    expect(await login.status()).toEqual({ state: "signed_out", error: null });
    expect(state.login).toBeNull();
  });

  const approved = (n: string) =>
    Response.json({
      access_token: access(60),
      refresh_token: n,
      id_token: jwt({ email: "a@b.c" }),
    });

  test("a passing outage while the user is approving does not end the sign-in", async () => {
    let polls = 0;
    const { login, state } = setup({
      answer: ({ url }) => {
        if (url.endsWith("/usercode")) return code();
        if (url.endsWith("/oauth/token")) return approved("refresh-new");
        polls++;
        if (polls === 1) return new Response("bad gateway", { status: 502 });
        if (polls === 2) throw new Error("connection reset");
        if (polls === 3) return new Response("slow down", { status: 429 });
        return Response.json({ authorization_code: "c", code_verifier: "v" });
      },
    });
    await login.start();
    expect(await ended(login)).toMatchObject({ state: "signed_in" });
    expect(polls).toBe(4);
    expect(state.login?.refreshToken).toBe("refresh-new");
  });

  test("a definite refusal ends it at once", async () => {
    const { login, calls } = setup({
      answer: ({ url }) =>
        url.endsWith("/usercode") ? code() : new Response("{}", { status: 400 }),
    });
    await login.start();
    expect(await ended(login)).toMatchObject({
      state: "signed_out",
      error: expect.stringContaining("400"),
    });
    expect(calls).toHaveLength(2);
  });

  test("signing in again and failing says why, while the old login is still shown", async () => {
    const { login } = setup({
      login: stored({ rejected: true }),
      answer: ({ url }) =>
        url.endsWith("/usercode") ? code() : new Response("{}", { status: 400 }),
    });
    expect(await login.status()).toMatchObject({ state: "expired", error: null });
    await login.start();
    expect(await ended(login)).toMatchObject({
      state: "expired",
      error: expect.stringContaining("400"),
    });
  });

  /** A sign-in whose store write is held open, to act while it is half done. */
  async function signInMidWrite() {
    const writing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const { io, state } = memoryIo();
    const calls: Call[] = [];
    const login = new ChatGptLogin({
      io: {
        ...io,
        write: async (next) => {
          writing.resolve();
          await release.promise;
          await io.write(next);
        },
      },
      log: () => {},
      now: () => NOW,
      fetch: async (url, init) => {
        calls.push({ url, body: String(init?.body) });
        if (url.endsWith("/usercode")) return code();
        if (url.endsWith("/oauth/token")) return approved("refresh-new");
        if (url.endsWith("/revoke")) return new Response("{}");
        return Response.json({ authorization_code: "c", code_verifier: "v" });
      },
    });
    await login.start();
    await writing.promise;
    return { login, state, calls, release: release.resolve };
  }

  test("signing out while a sign-in is being stored leaves nothing, and ends that login", async () => {
    const { login, state, calls, release } = await signInMidWrite();
    const out = login.signOut();
    release();
    await out;
    await Bun.sleep(5);
    expect(state.login).toBeNull();
    expect(await login.status()).toEqual({ state: "signed_out", error: null });
    expect(calls.find((c) => c.url.endsWith("/revoke"))?.body).toContain("refresh-new");
  });

  test("cancelling too late reports the login that was stored", async () => {
    const { login, release } = await signInMidWrite();
    login.cancel();
    const status = login.status();
    release();
    expect(await status).toMatchObject({ state: "signed_in" });
  });

  test("a refused device login says where to allow it", async () => {
    const { login } = setup({ answer: () => new Response("{}", { status: 404 }) });
    await expect(login.start()).rejects.toThrow("security settings");
  });
});

describe("credentials", () => {
  test("a valid login is used as it is", async () => {
    const { login, calls, state } = setup({ login: stored() });
    expect(await login.credentials()).toEqual(state.login as StoredLogin);
    expect(calls).toEqual([]);
  });

  test("parallel workers share one renewal, and its refresh token is kept", async () => {
    const old = stored({ accessToken: access(1) });
    const fresh = access(60);
    const { login, calls, state } = setup({
      login: old,
      answer: async () => {
        await Bun.sleep(5);
        return Response.json({ access_token: fresh, refresh_token: "refresh-2" });
      },
    });
    const all = await Promise.all([1, 2, 3, 4].map(() => login.credentials()));
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "")).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: "refresh-1",
    });
    expect(new Set(all.map((l) => l.accessToken))).toEqual(new Set([fresh]));
    expect(state.login).toMatchObject({ refreshToken: "refresh-2", accountId: "acct" });
  });

  test("a refused token somebody already renewed is not renewed again", async () => {
    const { login, calls } = setup({ login: stored() });
    await login.credentials("an-older-access-token");
    expect(calls).toEqual([]);
  });

  test("a rejected renewal needs a new sign-in and is not tried again", async () => {
    const { login, calls, state } = setup({
      login: stored({ accessToken: access(-1) }),
      answer: () => Response.json({ error: { code: "refresh_token_reused" } }, { status: 401 }),
    });
    await expect(login.credentials()).rejects.toBeInstanceOf(SignInNeededError);
    await expect(login.credentials()).rejects.toBeInstanceOf(SignInNeededError);
    expect(calls).toHaveLength(1);
    expect(state.login?.rejected).toBe(true);
    expect(await login.status()).toMatchObject({ state: "expired" });
    expect(await login.ready()).toBe(false);
  });

  test("an outage at OpenAI does not cost the login", async () => {
    const { login, state } = setup({
      login: stored({ accessToken: access(-1) }),
      answer: () => new Response("busy", { status: 503 }),
    });
    const failure = await login.credentials().catch((error) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(SignInNeededError);
    expect(state.login).toMatchObject({ rejected: false, refreshToken: "refresh-1" });
  });
});

describe("while OpenAI cannot renew", () => {
  const nearlyOver = () => stored({ accessToken: access(4) });
  const busy = () => new Response("busy", { status: 503 });

  test("a token that still works is used, and OpenAI is not asked every time", async () => {
    const old = nearlyOver();
    const { login, calls, logs } = setup({ login: old, answer: busy });
    expect((await login.credentials()).accessToken).toBe(old.accessToken);
    expect((await login.credentials()).accessToken).toBe(old.accessToken);
    expect(calls).toHaveLength(1);
    expect(logs.join()).toContain("503");
  });

  test("a token ChatGPT just refused is not handed out again", async () => {
    const old = nearlyOver();
    const { login } = setup({ login: old, answer: busy });
    await expect(login.credentials(old.accessToken)).rejects.toThrow("503");
  });
});

describe("signing out", () => {
  test("does not wait for OpenAI", async () => {
    const { login, state } = setup({
      login: stored(),
      answer: () => Promise.withResolvers<Response>().promise,
    });
    const answered = await Promise.race([
      login.signOut().then(() => true),
      Bun.sleep(200).then(() => false),
    ]);
    expect(answered).toBe(true);
    expect(state.login).toBeNull();
  });

  test("ends the login a renewal has just replaced", async () => {
    const held = Promise.withResolvers<Response>();
    const { login, calls } = setup({
      login: stored({ accessToken: access(-1) }),
      answer: ({ url }) => (url.endsWith("/revoke") ? new Response("{}") : held.promise),
    });
    const renewal = login.credentials();
    await settled(() => calls.some((c) => c.url.endsWith("/oauth/token")));
    await login.signOut();
    held.resolve(Response.json({ access_token: access(60), refresh_token: "refresh-2" }));
    await renewal;
    await settled(() => calls.some((c) => c.url.endsWith("/revoke")));
    expect(calls.find((c) => c.url.endsWith("/revoke"))?.body).toContain("refresh-2");
  });

  test("forgets the login even when OpenAI cannot be reached", async () => {
    const { login, state, calls } = setup({
      login: stored(),
      answer: () => {
        throw new Error("offline");
      },
    });
    await login.signOut();
    expect(state.login).toBeNull();
    expect(calls[0]?.url).toEndWith("/oauth/revoke");
    await expect(login.credentials()).rejects.toBeInstanceOf(SignInNeededError);
  });

  test("a renewal under way cannot bring the login back", async () => {
    const held = Promise.withResolvers<Response>();
    const { login, state, calls } = setup({
      login: stored({ accessToken: access(-1) }),
      answer: ({ url }) => (url.endsWith("/revoke") ? new Response("{}") : held.promise),
    });
    const renewal = login.credentials();
    await settled(() => calls.some((c) => c.url.endsWith("/oauth/token")));
    await login.signOut();
    held.resolve(Response.json({ access_token: access(60), refresh_token: "refresh-2" }));
    await renewal;
    expect(state.login).toBeNull();
  });
});

test("idle waits for a renewal under way to be stored, and for nothing otherwise", async () => {
  const held = Promise.withResolvers<Response>();
  const { login, state, calls } = setup({
    login: stored({ accessToken: access(-1) }),
    answer: () => held.promise,
  });
  await login.idle();
  const renewal = login.credentials();
  await settled(() => calls.length > 0);
  let idle = false;
  const waiting = login.idle().then(() => {
    idle = true;
  });
  await Bun.sleep(5);
  expect(idle).toBe(false);
  held.resolve(Response.json({ access_token: access(60), refresh_token: "refresh-2" }));
  await waiting;
  expect(state.login?.refreshToken).toBe("refresh-2");
  await renewal;
});

test("no log line or status carries a token", async () => {
  const secrets = stored({ accessToken: `${access(-1)}SECRET`, refreshToken: "SECRET-refresh" });
  const { login, logs } = setup({
    login: secrets,
    answer: () => Response.json({ error: "invalid_grant", echo: "SECRET" }, { status: 400 }),
  });
  const failure = await login.credentials().catch((error: Error) => error.message);
  await login.signOut();
  expect(logs.length).toBeGreaterThan(0);
  expect(`${logs.join()}${failure}${JSON.stringify(await login.status())}`).not.toContain("SECRET");
});

test("the file is private, replaced whole, and leaves nothing beside it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-login-"));
  try {
    const io = createLoginFileIo(dir);
    expect(await io.read()).toBeNull();
    await io.write(stored());
    const next = stored({ refreshToken: "refresh-2" });
    await io.write(next);
    expect(await io.read()).toEqual(next);
    expect((await stat(join(dir, "codex-chatgpt.json"))).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(["codex-chatgpt.json"]);
    await io.clear();
    expect(await io.read()).toBeNull();
  } finally {
    await rm(dir, { recursive: true });
  }
});
