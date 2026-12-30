/**
 * The ChatGPT plan as a main-model provider: keeps the app-server's own ChatGPT
 * connection equal to the login the BFF holds (`login.ts`).
 *
 * The app-server gets the access token and nothing it could renew it with. A
 * refresh token works once, and the BFF owns this one. That has two costs, both
 * accepted: the token sits in the app-server's provider store, where agent shells
 * can read it, and the app-server cannot renew it. It tries to once five minutes
 * are left and fails the turn, so the BFF renews days earlier
 * (docs/upstream-notes.md#chatgpt-plan-provider).
 */

import { errorMessage } from "../errors.ts";
import { accessTokenExpiry, type ChatGptLogin, SignInNeededError } from "./login.ts";
import type { PlanSwitch } from "./switch.ts";

/** Upstream's id for the connection, and the prefix its models are handled under. */
export const CHATGPT_CONNECTION = "openai-codex-oauth";
export const CHATGPT_HANDLE_PREFIX = "openai-codex";

/** Upstream refuses a connection without an id token, and never reads the one it is given. */
const PLACEHOLDER_ID_TOKEN = "lettuce-keeps-the-id-token";

/**
 * Renew with this much life left. A token lives 10 days, so this is at 8 days old,
 * which is when Codex renews, and a BFF that is down for two days costs nothing.
 */
export const RENEW_BEFORE_MS = 2 * 24 * 60 * 60_000;

/** `connect_provider`'s `oauth_config`. No `refresh_token`: see the header. */
export interface ChatGptOAuthConfig {
  access_token: string;
  id_token: string;
  account_id: string;
  expires_at: number;
}

export interface ChatGptProviderSyncDeps {
  login: Pick<ChatGptLogin, "credentials">;
  /** "Use as a main model". */
  enabled: PlanSwitch;
  isReady: () => boolean;
  /** Both on the app-server's local target; they throw with what upstream said. */
  connect: (config: ChatGptOAuthConfig) => Promise<void>;
  disconnect: () => Promise<void>;
  /** Whether the app-server holds the connection right now; true when it cannot be asked. */
  isConnected: () => Promise<boolean>;
  /** Whether ChatGPT itself refuses the token the app-server holds, whatever its expiry says. */
  tokenRefused: () => Promise<boolean>;
  /** The plan's models are gone: agents on one have to move to the default. */
  onDisconnected: () => Promise<void>;
  log: (message: string) => void;
}

export class ChatGptProviderSync {
  /** The token this app-server connection was given; null for none, undefined when unknown. */
  private held: string | null | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: ChatGptProviderSyncDeps) {}

  /** One at a time: a sign-out must not land between a push's read and its send. */
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => {});
    return run;
  }

  isOn(): Promise<boolean> {
    return this.deps.enabled.isOn();
  }

  /**
   * Make the app-server's connection match the login, renewing it when due. Off
   * does nothing: `disable` has already disconnected, and a connection somebody
   * made with `letta connect` on the app-server is not ours to remove.
   */
  reconcile(): Promise<void> {
    return this.align();
  }

  /**
   * The hourly pass. A token can stop working long before it expires (a changed
   * password, a sign-out everywhere), and then only ChatGPT knows.
   */
  async check(): Promise<void> {
    await this.reconcile();
    if (!this.held || !this.deps.isReady()) return;
    if (await this.deps.tokenRefused()) await this.replaceRefused();
  }

  /** ChatGPT refused the token the app-server holds: renew it, or disconnect a login that is over. */
  replaceRefused(): Promise<void> {
    return this.align(this.held ?? undefined);
  }

  private align(refused?: string): Promise<void> {
    return this.serial(async () => {
      // Not connected: the next connect runs this again.
      if (!this.deps.isReady() || !(await this.deps.enabled.isOn())) return;
      try {
        await this.push(refused);
      } catch (error) {
        if (!(error instanceof SignInNeededError)) throw error;
        if (this.held !== null) await this.disconnect();
      }
    });
  }

  /** `reconcile`, or another pass, for a caller nobody waits on. The next trigger tries again. */
  settle(pass = this.reconcile()): void {
    void pass.catch((error) =>
      this.deps.log(`ChatGPT plan: could not update the app-server: ${errorMessage(error)}`),
    );
  }

  /** A new app-server connection: what it holds is unknown. */
  reconnected(): void {
    this.held = undefined;
    this.settle();
  }

  /**
   * Throws `SignInNeededError` when there is no login to use. The switch goes on
   * first and comes off again on a failure, so the app-server never holds a token
   * that nothing here renews or takes back.
   */
  enable(): Promise<void> {
    return this.serial(async () => {
      this.held = null;
      await this.deps.enabled.set(true);
      try {
        await this.push();
      } catch (error) {
        // Sent and failed: it may have landed all the same.
        if (this.held !== null) {
          await this.disconnect().catch(() => {
            throw new Error(
              `${errorMessage(error)}. The app-server may hold the sign-in all the same, so the plan stays in the list: use Disconnect there.`,
            );
          });
        }
        await this.deps.enabled.set(false);
        throw error;
      }
    });
  }

  /** Disconnects first, so a failure leaves the provider listed and the user can retry. */
  disable(): Promise<void> {
    return this.serial(async () => {
      await this.disconnect();
      await this.deps.enabled.set(false);
    });
  }

  private async disconnect(): Promise<void> {
    // Unknown until it answers, like a push.
    this.held = undefined;
    await this.deps.disconnect();
    this.held = null;
    await this.deps.onDisconnected();
  }

  private async push(refused?: string): Promise<void> {
    const { accessToken, accountId } = await this.deps.login.credentials(refused, RENEW_BEFORE_MS);
    if (accessToken === this.held && (await this.deps.isConnected())) return;
    const expiresAt = accessTokenExpiry(accessToken);
    if (!accountId || expiresAt === null) {
      throw new Error("ChatGPT's sign-in did not name an account and an expiry, which it needs");
    }
    // Unknown until it answers: a push that times out may still have landed.
    this.held = undefined;
    await this.deps.connect({
      access_token: accessToken,
      id_token: PLACEHOLDER_ID_TOKEN,
      account_id: accountId,
      expires_at: expiresAt,
    });
    this.held = accessToken;
    this.deps.log(
      `ChatGPT plan: the app-server's token is good until ${new Date(expiresAt).toISOString()}`,
    );
  }
}
