/**
 * The one ChatGPT login, held where no agent can read it. Two things run on it:
 * Codex workers in subscription mode (`codex/chatgpt/proxy.ts`), and the ChatGPT
 * plan as a main-model provider (`provider-sync.ts`).
 *
 * Codex's own device login (`codex login --device-auth`), run by the BFF: the
 * user opens a link on any device and types a one-time code. Endpoints, client
 * id and payloads are Codex's (`codex-rs/login/src/device_code_auth.rs`,
 * `server.rs`, `auth/manager.rs`, `auth/revoke.rs` at 0.180.0) — re-check them
 * when a Codex bump makes sign-in or renewal fail.
 *
 * The login lives on the `bff-auth` volume, never under `LETTA_STATE_DIR`, which
 * agent shells mount read-write as uid 0. Codex is handed a placeholder and its
 * proxy adds the real token on the way out; the app-server is handed the access
 * token and never the refresh token.
 *
 * **One owner.** A refresh token works once: the answer carries its replacement,
 * and presenting the old one again ends the login. So nothing else may hold this
 * grant, every renewal goes through the one in-flight promise in `renew`, and the
 * replacement is on disk before anyone uses it. Reads and writes of the file go
 * through one queue (`exclusive`), so a sign-out and a sign-in cannot interleave.
 */

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { readIfPresent, writePrivate } from "./private-file.ts";

export const CHATGPT_ISSUER = "https://auth.openai.com";
/** Codex's public OAuth client. Not a secret: it ships in the CLI. */
export const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
/** How long OpenAI honours a one-time code. */
export const DEVICE_CODE_TTL_MS = 15 * 60_000;
/** Renew this long before the access token expires, unless the caller needs longer. */
const RENEW_BEFORE_MS = 5 * 60_000;
/**
 * After a renewal, failed or not, how long a token that still works is used before
 * asking again. Without it a token that is due the moment it is issued would be
 * renewed in a loop: each renewal sets off the next through `onChange`.
 */
const RENEW_RETRY_MS = 30_000;
const REQUEST_TIMEOUT_MS = 45_000;
/** Below the 10 s after which Bun drops a browser request that has had no answer. */
const START_TIMEOUT_MS = 8_000;

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface StoredLogin {
  accessToken: string;
  refreshToken: string;
  accountId: string | null;
  email: string | null;
  plan: string | null;
  /** OpenAI refused to renew it: only a new sign-in helps. */
  rejected: boolean;
}

/** What a browser may know. Never a token. */
export type LoginStatus =
  | { state: "signed_out"; error: string | null }
  | { state: "waiting"; url: string; code: string; expiresAt: string }
  | { state: "signed_in"; email: string | null; plan: string | null }
  /** `error`: why the last attempt to sign in again failed. */
  | { state: "expired"; email: string | null; plan: string | null; error: string | null };

/** No usable login: the user has to act, so retrying is pointless. */
export class SignInNeededError extends Error {}

export interface LoginIo {
  read(): Promise<StoredLogin | null>;
  write(login: StoredLogin): Promise<void>;
  clear(): Promise<void>;
}

export function createLoginFileIo(dir: string): LoginIo {
  const file = join(dir, "codex-chatgpt.json");
  return {
    async read() {
      const json = await readIfPresent(file);
      return json === null ? null : parseStoredLogin(json);
    },
    write: (login) => writePrivate(file, `${JSON.stringify(login)}\n`),
    clear: () => rm(file, { force: true }),
  };
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

export function parseStoredLogin(json: string): StoredLogin | null {
  let raw: Record<string, unknown>;
  try {
    raw = record(JSON.parse(json));
  } catch {
    return null;
  }
  const accessToken = text(raw.accessToken);
  const refreshToken = text(raw.refreshToken);
  if (!accessToken || !refreshToken) return null;
  return {
    accessToken,
    refreshToken,
    accountId: text(raw.accountId),
    email: text(raw.email),
    plan: text(raw.plan),
    rejected: raw.rejected === true,
  };
}

/** A JWT's payload, unverified: it came straight from the issuer over TLS. */
function claimsOf(jwt: string | null): Record<string, unknown> {
  try {
    return record(JSON.parse(Buffer.from(jwt?.split(".")[1] ?? "", "base64url").toString("utf8")));
  } catch {
    return {};
  }
}

/** When an access token stops working (epoch ms), or null when it does not say. */
export function accessTokenExpiry(accessToken: string): number | null {
  const exp = claimsOf(accessToken).exp;
  return typeof exp === "number" ? exp * 1000 : null;
}

/** OpenAI's error code, from either envelope it uses. Never the body itself, which may echo a token. */
async function errorCode(response: Response): Promise<string | null> {
  const body = record(await response.json().catch(() => null));
  return text(body.error) ?? text(record(body.error).code) ?? text(body.code);
}

/** What the poll and the usercode request share. */
interface PendingLogin {
  url: string;
  code: string;
  expiresAt: number;
  cancel: AbortController;
}

export interface ChatGptLoginDeps {
  io: LoginIo;
  log: (message: string) => void;
  fetch?: Fetch;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The stored login just changed: signed in, renewed, refused or signed out. */
  onChange?: () => void;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

export class ChatGptLogin {
  private readonly io: LoginIo;
  private readonly log: (message: string) => void;
  private readonly fetch: Fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly onChange: () => void;
  private pending: PendingLogin | null = null;
  private lastError: string | null = null;
  private renewing: Promise<StoredLogin> | null = null;
  /** Bumped by sign-in and sign-out, so a renewal that was under way cannot write over either. */
  private generation = 0;
  /** Not before this time is a token that still works renewed again. */
  private renewAfter = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: ChatGptLoginDeps) {
    this.io = deps.io;
    this.log = deps.log;
    this.fetch = deps.fetch ?? ((input, init) => fetch(input, init));
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? abortableSleep;
    this.onChange = deps.onChange ?? (() => {});
  }

  /** Run `task` after every store access already under way. */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => {});
    return run;
  }

  private stored(): Promise<StoredLogin | null> {
    return this.exclusive(() => this.io.read());
  }

  /** Once no renewal is under way: OpenAI has spent the old token, so its answer must reach the disk. */
  async idle(): Promise<void> {
    while (this.renewing) await this.renewing.catch(() => {});
    await this.queue;
  }

  async status(): Promise<LoginStatus> {
    if (this.pending) {
      const { url, code, expiresAt } = this.pending;
      return { state: "waiting", url, code, expiresAt: new Date(expiresAt).toISOString() };
    }
    const login = await this.stored();
    if (!login) return { state: "signed_out", error: this.lastError };
    const { email, plan } = login;
    return login.rejected
      ? { state: "expired", email, plan, error: this.lastError }
      : { state: "signed_in", email, plan };
  }

  /** Whether anything can run on it — what enabling subscription mode checks. */
  async ready(): Promise<boolean> {
    const login = await this.stored();
    return login !== null && !login.rejected;
  }

  private post(url: string, body: Record<string, string>, signal?: AbortSignal, form = false) {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    return this.fetch(url, {
      method: "POST",
      headers: {
        "content-type": form ? "application/x-www-form-urlencoded" : "application/json",
      },
      body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  }

  /** Ask for a one-time code and wait for its approval in the background. Replaces a pending one. */
  async start(): Promise<LoginStatus> {
    this.cancel();
    this.lastError = null;
    const response = await this.post(
      `${CHATGPT_ISSUER}/api/accounts/deviceauth/usercode`,
      { client_id: CODEX_CLIENT_ID },
      AbortSignal.timeout(START_TIMEOUT_MS),
    ).catch(() => {
      throw new Error("ChatGPT did not answer the sign-in request. Try again.");
    });
    if (!response.ok) {
      throw new Error(
        response.status === 404
          ? "ChatGPT refused a device sign-in. Turn on device code login in ChatGPT's security settings, then try again."
          : `ChatGPT answered HTTP ${response.status} to the sign-in request`,
      );
    }
    const body = record(await response.json());
    const deviceId = text(body.device_auth_id);
    const code = text(body.user_code) ?? text(body.usercode);
    if (!deviceId || !code) throw new Error("ChatGPT's sign-in answer had no code in it");
    // Two clicks can both get here; the later one owns the screen.
    this.cancel();
    const pending: PendingLogin = {
      url: `${CHATGPT_ISSUER}/codex/device`,
      code,
      expiresAt: this.now() + DEVICE_CODE_TTL_MS,
      cancel: new AbortController(),
    };
    this.pending = pending;
    const intervalMs = Math.max(Number(body.interval) || 5, 1) * 1000;
    void this.finish(pending, deviceId, intervalMs)
      .catch((error) => {
        if (pending.cancel.signal.aborted) return;
        this.lastError = error instanceof Error ? error.message : String(error);
        this.log(`ChatGPT sign-in failed: ${this.lastError}`);
      })
      .finally(() => {
        if (this.pending === pending) this.pending = null;
      });
    return this.status();
  }

  cancel(): void {
    this.pending?.cancel.abort();
    this.pending = null;
  }

  private async finish(pending: PendingLogin, deviceId: string, intervalMs: number): Promise<void> {
    const { signal } = pending.cancel;
    let grant: Record<string, unknown> | null = null;
    while (!grant) {
      // Unreachable, busy or down: the code is still good, so ask again.
      const response = await this.post(
        `${CHATGPT_ISSUER}/api/accounts/deviceauth/token`,
        { device_auth_id: deviceId, user_code: pending.code },
        signal,
      ).catch(() => null);
      signal.throwIfAborted();
      if (response?.ok) {
        grant = record(await response.json());
        break;
      }
      await response?.body?.cancel();
      const status = response?.status ?? 0;
      // 403 and 404 are both "not approved yet".
      if (status >= 400 && status < 500 && ![403, 404, 408, 429].includes(status)) {
        throw new Error(`ChatGPT answered HTTP ${status} while waiting for approval`);
      }
      if (this.now() + intervalMs >= pending.expiresAt) {
        throw new Error("The code expired before it was approved. Start again.");
      }
      await this.sleep(intervalMs, signal);
      signal.throwIfAborted();
    }
    const response = await this.post(
      `${CHATGPT_ISSUER}/oauth/token`,
      {
        grant_type: "authorization_code",
        client_id: CODEX_CLIENT_ID,
        code: text(grant.authorization_code) ?? "",
        code_verifier: text(grant.code_verifier) ?? "",
        redirect_uri: `${CHATGPT_ISSUER}/deviceauth/callback`,
      },
      signal,
      true,
    );
    if (!response.ok) {
      throw new Error(`ChatGPT answered HTTP ${response.status} while finishing the sign-in`);
    }
    const body = record(await response.json());
    const accessToken = text(body.access_token);
    const refreshToken = text(body.refresh_token);
    if (!accessToken || !refreshToken) throw new Error("ChatGPT's answer had no login in it");
    const claims = claimsOf(text(body.id_token));
    const auth = record(claims["https://api.openai.com/auth"]);
    await this.exclusive(async () => {
      signal.throwIfAborted();
      this.generation++;
      this.renewAfter = 0;
      await this.io.write({
        accessToken,
        refreshToken,
        accountId: text(auth.chatgpt_account_id),
        email: text(claims.email),
        plan: text(auth.chatgpt_plan_type),
        rejected: false,
      });
    });
    this.log("Signed in to ChatGPT");
    this.onChange();
  }

  /** Forget the login here at once, and end it at OpenAI in the background. */
  async signOut(): Promise<void> {
    this.cancel();
    this.lastError = null;
    this.generation++;
    const renewing = this.renewing;
    const login = await this.exclusive(async () => {
      const current = await this.io.read();
      await this.io.clear();
      return current;
    });
    if (login) void this.revoke(login, renewing);
    this.onChange();
  }

  /** `renewing`: a renewal under way at sign-out, whose replacement is then the token to end. */
  private async revoke(login: StoredLogin, renewing: Promise<StoredLogin> | null): Promise<void> {
    const { refreshToken } = (await renewing?.catch(() => null)) ?? login;
    try {
      const response = await this.post(`${CHATGPT_ISSUER}/oauth/revoke`, {
        token: refreshToken,
        token_type_hint: "refresh_token",
        client_id: CODEX_CLIENT_ID,
      });
      await response.body?.cancel();
      if (!response.ok) this.log(`ChatGPT sign-out: revoke answered HTTP ${response.status}`);
    } catch {
      this.log("ChatGPT sign-out: could not reach OpenAI to revoke the login");
    }
  }

  /**
   * A login good for a request now. `refused` is an access token ChatGPT just
   * answered 401 to: if it is still the stored one it is renewed, and if another
   * worker already renewed it, that result is used. When OpenAI cannot renew for
   * the moment, a token that still works is used as it is. `renewBeforeMs` is how
   * much life the caller needs it to have left.
   */
  async credentials(refused?: string, renewBeforeMs = RENEW_BEFORE_MS): Promise<StoredLogin> {
    const login = await this.stored();
    if (!login) {
      throw new SignInNeededError(`Not signed in to ChatGPT. ${WHERE}`);
    }
    if (login.rejected) throw signInAgain();
    const expiry = accessTokenExpiry(login.accessToken) ?? Number.POSITIVE_INFINITY;
    const works = login.accessToken !== refused && expiry > this.now();
    const due = expiry - this.now() < renewBeforeMs && this.now() >= this.renewAfter;
    // The queue makes this safe: a renewal stores its result only after the read
    // above, so it is still `renewing` here and its spent token is not reused.
    if (!this.renewing) {
      if (works && !due) return login;
      this.renewing = this.renew(login).finally(() => {
        this.renewing = null;
      });
    }
    try {
      return await this.renewing;
    } catch (error) {
      if (!works || error instanceof SignInNeededError) throw error;
      this.renewAfter = this.now() + RENEW_RETRY_MS;
      this.log(`${error instanceof Error ? error.message : error}; using the current token`);
      return login;
    }
  }

  private async renew(login: StoredLogin): Promise<StoredLogin> {
    const generation = this.generation;
    const response = await this.post(`${CHATGPT_ISSUER}/oauth/token`, {
      client_id: CODEX_CLIENT_ID,
      grant_type: "refresh_token",
      refresh_token: login.refreshToken,
    });
    if (!response.ok) {
      const code = await errorCode(response);
      const permanent =
        response.status === 401 || code === "invalid_grant" || code?.startsWith("refresh_token_");
      if (!permanent) throw new Error(`Renewing the ChatGPT login: HTTP ${response.status}`);
      this.log(`ChatGPT refused to renew the login (${code ?? response.status})`);
      await this.replace(generation, { ...login, rejected: true });
      throw signInAgain();
    }
    const body = record(await response.json());
    const next: StoredLogin = {
      ...login,
      accessToken: text(body.access_token) ?? login.accessToken,
      refreshToken: text(body.refresh_token) ?? login.refreshToken,
    };
    this.renewAfter = this.now() + RENEW_RETRY_MS;
    // One that is already over is worth storing for its refresh token, and no news.
    const usable = (accessTokenExpiry(next.accessToken) ?? Number.POSITIVE_INFINITY) > this.now();
    await this.replace(generation, next, usable);
    return next;
  }

  /** Store a renewal's outcome, unless a sign-in or sign-out has overtaken it. */
  private async replace(generation: number, login: StoredLogin, tell = true): Promise<void> {
    const current = await this.exclusive(async () => {
      if (generation !== this.generation) return false;
      await this.io.write(login);
      return true;
    });
    if (current && tell) this.onChange();
  }
}

const WHERE = "Sign in under Settings → Codex workers or Settings → Providers & models.";

function signInAgain(): SignInNeededError {
  return new SignInNeededError(`The ChatGPT sign-in is no longer valid. ${WHERE}`);
}
