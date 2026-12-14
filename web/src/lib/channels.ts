/**
 * Settings → Telegram, Slack and WhatsApp: a channel's bot or account, its
 * pairings and its chat bindings (bff/src/channels/). What applies when: approvals and route removal are
 * re-read by the gateway per inbound message and apply at once; account saves
 * (tokens, `enabled`, the agent the channel speaks for) apply when the supervise wrapper
 * restarts the gateway on the file change
 * (docker/channel-gateway-supervise.sh), within seconds.
 *
 * All three channels speak the same five routes — only the id in the path differs —
 * so the verbs are shared and the types say where they differ: Slack has no
 * pairing, so it has no pending list to fetch or approve, and its account names
 * an agent because the gateway refuses every chat until it has one. WhatsApp has
 * no token at all: what it has instead is a device link the BFF reads off disk, so
 * its status carries `linked`, `meId` and `linkReason` and its save can carry the
 * consent that lets the agent answer as the operator's own number.
 */

export interface TelegramAccount {
  accountId: string;
  displayName: string | null;
  enabled: boolean;
  dmPolicy: "pairing" | "allowlist" | "open";
  groupMode: string;
  /** Last four characters of the bot token; the token itself never arrives. */
  tokenTail: string | null;
  updatedAt: string | null;
}

export interface SlackAccount {
  accountId: string;
  displayName: string | null;
  enabled: boolean;
  /** `open` or `allowlist` — Slack has no pairing. */
  dmPolicy: string;
  /** The member ids allowed to start a chat, when the policy is `allowlist`. */
  allowedUsers: string[];
  /** Null only on an account made outside this screen; until it has one, no chat answers. */
  agentId: string | null;
  /** Last four of each token; neither token itself ever arrives. */
  appTokenTail: string | null;
  botTokenTail: string | null;
  updatedAt: string | null;
}

export interface WhatsAppAccount {
  accountId: string;
  enabled: boolean;
  dmPolicy: "pairing" | "allowlist" | "open";
  /** Numbers or full JIDs under `allowlist`, as WhatsApp writes them. */
  allowedUsers: string[];
  /** Required — upstream answers every chat "not connected to an agent" without one. */
  agentId: string | null;
  /** True means every reply lands in the operator's own Message Yourself chat. */
  selfChatMode: boolean;
  /** `disabled` | `mention` | `open` — WhatsApp's own three, not Telegram's. */
  groupMode: string;
  updatedAt: string | null;
}

export interface TelegramRoute {
  chatId: string;
  /**
   * The thread or topic a route belongs to, when it does: upstream keys a route by
   * chat *and* thread, so one channel can hold several conversations under one chat
   * id — a row is that pair, not the chat alone.
   */
  threadId: string | null;
  agentId: string | null;
  conversationId: string | null;
  enabled: boolean;
}

export interface TelegramPending {
  code: string;
  senderId: string;
  senderName: string | null;
  chatId: string;
  expiresAt: string | null;
}

export interface TelegramStatus {
  configured: boolean;
  account: TelegramAccount | null;
  routes: TelegramRoute[];
  /** Unexpired only — the BFF drops the rest. */
  pending: TelegramPending[];
}

export interface SlackStatus {
  configured: boolean;
  account: SlackAccount | null;
  routes: TelegramRoute[];
  /** Always empty: Slack mints no pairing codes. */
  pending: TelegramPending[];
}

/** WhatsApp mints the same pairing records Telegram's gateway does — same shape, different sender. */
export type WhatsAppPending = TelegramPending;

export interface WhatsAppStatus {
  configured: boolean;
  account: WhatsAppAccount | null;
  routes: TelegramRoute[];
  /** WhatsApp mints codes like Telegram — your own number included. */
  pending: TelegramPending[];
  /**
   * A device is linked on this machine, read from the credential record. It is a
   * file, not a socket: it says nothing about whether the gateway is live.
   */
  linked: boolean;
  /** `me.id` from that record, a JID like `15550100@s.whatsapp.net`; else null. */
  meId: string | null;
  /** Why it is not linked — only `unpaired` is fixed by scanning a QR. */
  linkReason?: "unpaired" | "no-mount";
}

export interface TelegramAccountUpdate {
  token?: string;
  enabled?: boolean;
  dmPolicy?: TelegramAccount["dmPolicy"];
  displayName?: string | null;
}

export interface SlackAccountUpdate {
  appToken?: string;
  botToken?: string;
  enabled?: boolean;
  /** Required on every save — the gateway refuses every chat without it. */
  agentId?: string;
  dmPolicy?: "open" | "allowlist";
  allowedUsers?: string[];
}

export interface WhatsAppAccountUpdate {
  enabled?: boolean;
  /** Required on every save — upstream refuses every chat without it. */
  agentId?: string;
  dmPolicy?: WhatsAppAccount["dmPolicy"];
  allowedUsers?: string[];
  groupMode?: string;
  selfChatMode?: boolean;
  /**
   * Required in the same body as `selfChatMode: false`. The BFF refuses the pair
   * apart, so the screen cannot answer as your own number by accident.
   */
  confirmSendAsMyNumber?: boolean;
}

/** The three channels this app can configure; the profile tokens name them. */
export type ChannelName = "telegram" | "slack" | "whatsapp";

async function ok(response: Response): Promise<Response> {
  if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
  return response;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  return (await ok(await fetch(url, init))).json() as Promise<T>;
}

export async function fetchTelegramStatus(): Promise<TelegramStatus> {
  return requestJson<TelegramStatus>("/api/channels/telegram");
}

export async function fetchSlackStatus(): Promise<SlackStatus> {
  return requestJson<SlackStatus>("/api/channels/slack");
}

export async function saveTelegramAccount(update: TelegramAccountUpdate): Promise<TelegramAccount> {
  const body = await requestJson<{ account: TelegramAccount }>("/api/channels/telegram/account", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
  });
  return body.account;
}

export async function saveSlackAccount(update: SlackAccountUpdate): Promise<SlackAccount> {
  const body = await requestJson<{ account: SlackAccount }>("/api/channels/slack/account", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
  });
  return body.account;
}

export async function fetchWhatsAppStatus(): Promise<WhatsAppStatus> {
  return requestJson<WhatsAppStatus>("/api/channels/whatsapp");
}

export async function saveWhatsAppAccount(update: WhatsAppAccountUpdate): Promise<WhatsAppAccount> {
  const body = await requestJson<{ account: WhatsAppAccount }>("/api/channels/whatsapp/account", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
  });
  return body.account;
}

export async function approveTelegramPairing(
  code: string,
  agentId: string,
  conversationId: string,
): Promise<{ notified: boolean }> {
  const body = await requestJson<{ notified?: boolean }>(
    "/api/channels/telegram/pairings/approve",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, agentId, conversationId }),
    },
  );
  return { notified: body.notified === true };
}

export async function ignoreTelegramPairing(code: string): Promise<void> {
  await ok(
    await fetch(`/api/channels/telegram/pairings?code=${encodeURIComponent(code)}`, {
      method: "DELETE",
    }),
  );
}

/**
 * Approve a WhatsApp pairing. Shaped like Telegram's, and the answer is honest at
 * `notified: false` always: there is no bot API to notice them with, so the paired
 * chat finds out by speaking.
 */
export async function approveWhatsAppPairing(
  code: string,
  agentId: string,
  conversationId: string,
): Promise<{ notified: boolean }> {
  const body = await requestJson<{ notified?: boolean }>(
    "/api/channels/whatsapp/pairings/approve",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, agentId, conversationId }),
    },
  );
  return { notified: body.notified === true };
}

export async function ignoreWhatsAppPairing(code: string): Promise<void> {
  await ok(
    await fetch(`/api/channels/whatsapp/pairings?code=${encodeURIComponent(code)}`, {
      method: "DELETE",
    }),
  );
}

/**
 * Unbind a chat, or one thread of one. Every channel takes the same verb; the thread
 * is named only when the row is a thread, because a bare chat id means "every
 * conversation this chat has".
 */
export async function removeChannelRoute(
  channel: ChannelName,
  chatId: string,
  threadId: string | null = null,
): Promise<void> {
  const query = `chatId=${encodeURIComponent(chatId)}${
    threadId ? `&threadId=${encodeURIComponent(threadId)}` : ""
  }`;
  await ok(await fetch(`/api/channels/${channel}/routes?${query}`, { method: "DELETE" }));
}

/** @deprecated use `removeChannelRoute("telegram", chatId, threadId)`. */
export async function removeTelegramRoute(
  chatId: string,
  threadId: string | null = null,
): Promise<void> {
  await removeChannelRoute("telegram", chatId, threadId);
}

/** "expires in 11 min" — the code's own clock, worded before it lapses. */
export function describeExpiry(expiresAt: string | null): string | null {
  if (!expiresAt) return null;
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const minutes = Math.floor(ms / 60_000);
  return minutes >= 1 ? `expires in ${minutes} min` : "expires in seconds";
}

/** The sender's display name, falling back to its numeric Telegram id. */
export function senderLabel(pending: { senderName: string | null; senderId: string }): string {
  const name = pending.senderName?.trim();
  if (name && name !== pending.senderId) return name;
  return `Chat ${pending.senderId}`;
}
