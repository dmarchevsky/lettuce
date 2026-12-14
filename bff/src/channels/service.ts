/**
 * Settings → Telegram and Settings → Slack: the operations each channel's section
 * performs, over whatever file
 * access the caller provides — in the BFF, `read_file` / `write_file` on the
 * one permanent upstream connection (the same `codexIo`), because the state
 * files are `/root/.letta` files the browser cannot reach. Kept apart from
 * `routes.ts` so each is testable alone; the on-disk shapes live in `state.ts`.
 *
 * Every write is a read-merge-write of the whole file: the gateway also
 * writes `pairing.yaml` (a stranger messaging the bot creates a pending), so
 * the merge window is real but tiny and last-writer-wins inside each process;
 * the worst case is a lost pairing code, which the sender regenerates by
 * messaging again.
 */

/**
 * The channel operations the Settings screen performs, over whatever file access
 * the caller provides — in the BFF, `read_file` / `write_file` on the one
 * permanent upstream connection (the same `codexIo`), because the state files are
 * `/root/.letta` files the browser cannot reach. Kept apart from `routes.ts` so
 * each is testable alone; the on-disk shapes live in `state.ts`.
 *
 * Every write is a read-merge-write of the whole file: the gateway also writes
 * `pairing.yaml` (a stranger messaging the bot creates a pending), so the merge
 * window is real but tiny and last-writer-wins inside each process; the worst case
 * is a lost pairing code, which the sender regenerates by messaging again.
 *
 * Telegram, Slack and WhatsApp differ in exactly three things here: which entry of
 * `accounts.json` is theirs, that Slack has no pairing at all (upstream lets an
 * unlisted Slack sender through a pairing policy rather than minting a code), and
 * that WhatsApp's credential is a linked device on disk rather than a token in the
 * record — which is why its status carries a link read from `link.ts` instead of a
 * token tail. Everything else — lenient read, clone-and-patch, refuse a torn file —
 * is one code path per verb, parameterized by the channel id.
 */

import { randomUUID } from "node:crypto";
import { readWhatsAppLink, type WhatsAppLinkIo, whatsappLinkIo } from "./link.ts";
import {
  accountView,
  type ChannelId,
  channelPaths,
  createSlackAccount,
  createTelegramAccount,
  createWhatsAppAccount,
  DEFAULT_DM_POLICY,
  DEFAULT_SLACK_DM_POLICY,
  DEFAULT_WHATSAPP_GROUP_MODE,
  DEFAULT_WHATSAPP_SELF_CHAT_MODE,
  DM_POLICIES,
  type DmPolicy,
  findSlackAccount,
  findTelegramAccount,
  findWhatsAppAccount,
  LEGACY_MIGRATED_ACCOUNT_ID,
  patchSlackAccount,
  patchTelegramAccount,
  patchWhatsAppAccount,
  pendingIsExpired,
  presentButUnparseable,
  type RawEntry,
  readChannelFiles,
  renderAccounts,
  renderPairing,
  renderRoutes,
  SLACK_DM_POLICIES,
  type SlackAccountSummary,
  type SlackDmPolicy,
  slackAccountView,
  type TelegramAccountSummary,
  type TelegramPendingSummary,
  type TelegramRouteSummary,
  toPublicAccount,
  toPublicPending,
  toPublicRoute,
  toPublicSlackAccount,
  toPublicWhatsAppAccount,
  WHATSAPP_GROUP_MODES,
  type WhatsAppAccountSummary,
  type WhatsAppGroupMode,
  whatsappAccountView,
} from "./state.ts";

export interface ChannelsIo {
  /** File contents, or null when the file does not exist. Throws on any other failure. */
  read(path: string): Promise<string | null>;
  write(path: string, content: string): Promise<void>;
}

/** A body the settings screen got wrong (missing token on create, bad token shape…). */
export class InvalidTelegramRequestError extends Error {}
/** A pairing code that is not pending (unknown, already consumed, or expired). */
export class TelegramPairingNotFoundError extends Error {}
/**
 * A state file is present but corrupt. Reading leniently is fine (empty
 * store); overwriting a torn file with a rebuilt one would destroy a stored
 * account, so every write path refuses first — the operator repairs by hand.
 */
export class TelegramStateCorruptError extends Error {}

/** Telegram bot tokens are `<bot id>:<secret>`; everything else is a paste error. */
const BOT_TOKEN_PATTERN = /^\d{4,}:[A-Za-z0-9_-]{20,}$/;

export interface ChannelStatus {
  configured: boolean;
  /** The telegram, slack or whatsapp summary; the caller knows which channel it asked for. */
  account: TelegramAccountSummary | SlackAccountSummary | WhatsAppAccountSummary | null;
  routes: TelegramRouteSummary[];
  /** Unexpired only — the BFF drops the rest. Always empty for a channel that cannot pair. */
  pending: TelegramPendingSummary[];
  /**
   * WhatsApp only, and always present for it: the device-link read
   * (`link.ts`). Absent for the two token channels rather than `false`, because
   * "no device linked" is a claim only a channel with linked devices can make.
   */
  linked?: boolean;
  /** `me.id` from the credential record, or null. Never anything else from it. */
  meId?: string | null;
  /**
   * Why it is not linked: `"unpaired"` (nobody has scanned the QR) or `"no-mount"`
   * (the record is not reachable from this container). Only the first is fixed by
   * linking, so the pane words the two differently.
   */
  linkReason?: "unpaired" | "no-mount";
}

/** What the settings screen shows for one channel. Expired pendings are not listed. */
export async function loadChannelStatus(
  io: ChannelsIo,
  channel: ChannelId,
  nowMs = Date.now(),
  /** Injectable so a test can stand a mount in or out; the real one is this container's fs. */
  linkIo: WhatsAppLinkIo = whatsappLinkIo,
): Promise<ChannelStatus> {
  const { accounts, routes, pairing } = await readChannelFiles(io, channel);
  const account =
    channel === "telegram"
      ? findTelegramAccount(accounts)
      : channel === "slack"
        ? findSlackAccount(accounts)
        : findWhatsAppAccount(accounts);
  const summary =
    account === null
      ? null
      : channel === "telegram"
        ? toPublicAccount(account)
        : channel === "slack"
          ? toPublicSlackAccount(account)
          : toPublicWhatsAppAccount(account);
  const status: ChannelStatus = {
    configured: account !== null,
    account: summary,
    routes: routes
      .map(toPublicRoute)
      .filter((route): route is TelegramRouteSummary => route !== null),
    // Slack mints no codes, so it has no pending list to show.
    pending:
      channel === "telegram" || channel === "whatsapp"
        ? pairing.pending
            .filter((entry) => !pendingIsExpired(entry, nowMs))
            .map(toPublicPending)
            .filter((pending): pending is TelegramPendingSummary => pending !== null)
        : [],
  };
  if (channel !== "whatsapp") return status;
  // The link is a file read in the BFF's own container, so an account with no
  // account id (a foreign entry, none of ours) is simply not linked.
  const link = await readWhatsAppLink(
    linkIo,
    account === null ? null : whatsappAccountView(account).accountId,
  );
  return { ...status, linked: link.linked, meId: link.meId, linkReason: link.reason };
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Upstream mints codes uppercase and compares case-sensitively; inputs are uppercased. */
function upper(text: string | null): string | null {
  return text ? text.toUpperCase() : null;
}

function entryAccountId(entry: RawEntry): string {
  return textOrNull(entry.accountId) ?? LEGACY_MIGRATED_ACCOUNT_ID;
}

function assertParseable(what: string, text: string | null): void {
  if (presentButUnparseable(text)) {
    throw new TelegramStateCorruptError(
      `${what} exists but is not valid JSON — refusing to overwrite it; repair or remove it by hand (\`letta channels status\` inside the gateway container reads the rest).`,
    );
  }
}

/**
 * Create-or-update the one telegram account. First save creates the uuid
 * account upstream's wizard would have made (token required then); later
 * saves clone-and-patch it, so unknown fields, other array entries and the
 * stored token all survive an omitted field. Returns the browser-facing
 * summary — the token is written, never echoed.
 */
export async function saveTelegramAccount(
  io: ChannelsIo,
  body: unknown,
  nowMs = Date.now(),
): Promise<TelegramAccountSummary> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new InvalidTelegramRequestError("Expected a JSON object");
  }
  const input = body as Record<string, unknown>;
  if ("token" in input && input.token !== null && input.token !== "") {
    if (typeof input.token !== "string" || !BOT_TOKEN_PATTERN.test(input.token.trim())) {
      throw new InvalidTelegramRequestError(
        "Bot token must look like <digits>:<secret>, as @BotFather issues it",
      );
    }
  }
  if ("enabled" in input && typeof input.enabled !== "boolean") {
    throw new InvalidTelegramRequestError("enabled must be true or false");
  }
  if (
    "dmPolicy" in input &&
    !(DM_POLICIES as readonly string[]).includes(input.dmPolicy as string)
  ) {
    throw new InvalidTelegramRequestError(`dmPolicy must be one of: ${DM_POLICIES.join(", ")}`);
  }
  if (
    "displayName" in input &&
    input.displayName !== null &&
    typeof input.displayName !== "string"
  ) {
    throw new InvalidTelegramRequestError("displayName must be text");
  }

  const { accounts, raw } = await readChannelFiles(io, "telegram");
  assertParseable("accounts.json", raw.accounts);
  const existing = findTelegramAccount(accounts);
  const storedToken = existing ? accountView(existing).token : null;
  // Write-only field: present-and-nonempty replaces, absent or empty keeps
  // whatever is stored — same contract as the Codex `apiKey`.
  const token = textOrNull(input.token) ?? storedToken;
  if (!existing && !token) {
    throw new InvalidTelegramRequestError("A bot token is required to configure Telegram");
  }
  const now = new Date(nowMs).toISOString();
  const displayName = textOrNull(input.displayName);
  // A fresh account starts enabled; a stored one keeps its switch unless the
  // body says otherwise.
  const enabled =
    "enabled" in input ? (input.enabled as boolean) : existing ? existing.enabled === true : true;
  const dmPolicy =
    "dmPolicy" in input ? (input.dmPolicy as TelegramAccountSummary["dmPolicy"]) : null;

  if (!existing) {
    const created = createTelegramAccount(randomUUID(), token as string, displayName, now);
    if (dmPolicy !== null) created.dmPolicy = dmPolicy;
    accounts.push(created);
    await io.write(channelPaths("telegram").accounts, renderAccounts(accounts));
    return toPublicAccount(created);
  }

  patchTelegramAccount(existing, {
    token: textOrNull(input.token),
    enabled,
    // `dmPolicy` in the body was validated above; absent keeps the stored one.
    dmPolicy: dmPolicy ?? accountView(existing).dmPolicy,
    displayName,
    now,
  });
  await io.write(channelPaths("telegram").accounts, renderAccounts(accounts));
  return toPublicAccount(existing);
}

/**
 * Approve a pairing, mirroring upstream's `completePairing`: consume the
 * pending entry (append the approved user) *and* add-or-replace the route for
 * its chat, both of which the gateway re-reads live — no restart needed.
 *
 * Parameterized by channel because both channels that pair use the same two
 * files and the same entry shape (`pairing.ts:createPairingCode` is channel-agnostic;
 * a WhatsApp `chatId` is a JID, which is only a different string). The caller has
 * already refused a channel that does not pair.
 */
export async function approvePairing(
  io: ChannelsIo,
  channel: ChannelId,
  body: unknown,
  nowMs = Date.now(),
): Promise<{ route: TelegramRouteSummary }> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new InvalidTelegramRequestError("Expected a JSON object");
  }
  const input = body as Record<string, unknown>;
  const code = textOrNull(input.code);
  const agentId = textOrNull(input.agentId);
  const conversationId = textOrNull(input.conversationId);
  if (!code || !agentId || !conversationId) {
    throw new InvalidTelegramRequestError("code, agentId and conversationId are required");
  }

  const { routes, pairing, raw } = await readChannelFiles(io, channel);
  assertParseable("pairing.yaml", raw.pairing);
  assertParseable("routing.json", raw.routing);
  const now = new Date(nowMs).toISOString();
  const wanted = upper(code);
  const pendingIndex = pairing.pending.findIndex(
    (entry) => upper(textOrNull(entry.code)) === wanted,
  );
  if (pendingIndex < 0) throw new TelegramPairingNotFoundError("No such pending pairing");
  const pending = pairing.pending[pendingIndex] as RawEntry;
  if (pendingIsExpired(pending, nowMs)) {
    throw new TelegramPairingNotFoundError("This pairing code has expired");
  }
  const chatId = textOrNull(pending.chatId);
  const senderId = textOrNull(pending.senderId);
  if (!chatId || !senderId) {
    throw new TelegramPairingNotFoundError("This pairing entry has no chat or sender to route");
  }
  const accountId = textOrNull(pending.accountId) ?? LEGACY_MIGRATED_ACCOUNT_ID;

  pairing.pending.splice(pendingIndex, 1);
  // Upstream's `consumePairingCode` skips a duplicate (accountId, senderId);
  // a sender re-pairing after a TTL must not leave a second row.
  if (
    !pairing.approved.some(
      (entry) => entryAccountId(entry) === accountId && textOrNull(entry.senderId) === senderId,
    )
  ) {
    pairing.approved.push({
      accountId,
      senderId,
      ...(typeof pending.senderName === "string" ? { senderName: pending.senderName } : {}),
      approvedAt: now,
    });
  }

  // Upstream keys routes by (accountId, chatId): a stale row from another
  // account must keep standing (upstream would have added a second row), and
  // the row we re-point is the one the gateway resolves for THIS account.
  let route = routes.find(
    (entry) => entry.chatId === chatId && entryAccountId(entry) === accountId,
  );
  if (route) {
    // Re-route: keep whatever else the row carried (its own `enabled`,
    // `createdAt`, …) and move only where messages go.
    route.agentId = agentId;
    route.conversationId = conversationId;
    route.updatedAt = now;
  } else {
    route = {
      accountId,
      chatId,
      chatType: "direct",
      threadId: null,
      agentId,
      conversationId,
      enabled: true,
      outboundEnabled: true,
      createdAt: now,
      updatedAt: now,
    };
    routes.push(route);
  }

  // pairing first: an approved user with no route yet is harmless for one
  // inbound message, while a route with no approved user would answer a
  // stranger whose pending entry still stands.
  const paths = channelPaths(channel);
  await io.write(paths.pairing, renderPairing(pairing));
  await io.write(paths.routing, renderRoutes(routes));

  const shown = toPublicRoute(route);
  if (!shown) throw new Error("route without a chat id cannot be listed");
  return { route: shown };
}

export interface PairingBindingNames {
  agent: string | null;
  conversation: string | null;
}

/**
 * The notice is one short line, and it names what the chat just connected to
 * — “who am I talking to” is the whole question a paired user has. Names
 * that could not be resolved fall back to the generic line: a plain notice
 * beats no notice.
 */
export function pairingOutcomeText(binding: PairingBindingNames | null): string {
  const agent = binding?.agent ?? null;
  const conversation = binding?.conversation ?? null;
  if (agent && conversation) return `✅ Paired with ${agent} · ${conversation}`;
  if (agent) return `✅ Paired with ${agent}`;
  if (conversation) return `✅ Paired with ${conversation}`;
  return "✅ Pairing approved — send a message and your agent will answer.";
}

/**
 * Tell a chat its pairing was approved. Upstream never does this —
 * `bindChannelPairing` only writes the files, so the approved user finds out
 * only by speaking first. The BFF has the token and the Bot API has a verb,
 * so approving from Settings pushes the outcome to the chat that earned it.
 * Best effort in every way: it never throws — the pairing is already real on
 * disk — and a network that fails quietly just means the user learns by
 * messaging. The token is read here and sent nowhere but api.telegram.org.
 */
export async function notifyPairingApproved(
  io: ChannelsIo,
  chatId: string,
  binding: PairingBindingNames | null = null,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const { accounts } = await readChannelFiles(io, "telegram");
    const account = findTelegramAccount(accounts);
    const token = account ? accountView(account).token : null;
    // A disabled bot cannot speak: its account is off, and saying so silently
    // is honest — the approve itself already stood.
    if (!account || !token || account.enabled !== true) return false;
    const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: pairingOutcomeText(binding),
      }),
      // The pairing already stands on disk; a hanging Telegram must not hang
      // the request on top of it.
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok;
  } catch {
    // Everything here is courtesy: the file read rides the one upstream
    // connection and can fail; the network can fail; Telegram can refuse. A
    // pairing written a moment ago is real whatever happens to this notice.
    return false;
  }
}

/** Ignore a pending code. False when no pending entry carried it (→ 404). */
export async function dropPending(
  io: ChannelsIo,
  channel: ChannelId,
  code: string,
): Promise<boolean> {
  const { pairing, raw } = await readChannelFiles(io, channel);
  assertParseable("pairing.yaml", raw.pairing);
  const wanted = upper(code.trim());
  const kept = pairing.pending.filter((entry) => upper(textOrNull(entry.code)) !== wanted);
  if (kept.length === pairing.pending.length) return false;
  await io.write(
    channelPaths(channel).pairing,
    renderPairing({ pending: kept, approved: pairing.approved }),
  );
  return true;
}

/** Remove every route for a chat — the gateway re-reads routing.json per message. False → 404. */
export async function dropRoutes(
  io: ChannelsIo,
  channel: ChannelId,
  chatId: string,
  threadId: string | null = null,
): Promise<boolean> {
  const { routes, raw } = await readChannelFiles(io, channel);
  assertParseable("routing.json", raw.routing);
  // A chat with threads is several routes: naming a thread unbinds that one
  // conversation and leaves the chat's others answering; naming no thread is
  // "this chat", which is what the Telegram screen has always meant.
  const sameRow = (entry: RawEntry) =>
    entry.chatId === chatId && (threadId === null || entry.threadId === threadId);
  const kept = routes.filter((entry) => !sameRow(entry));
  if (kept.length === routes.length) return false;
  await io.write(channelPaths(channel).routing, renderRoutes(kept));
  return true;
}

/**
 * Create-or-update the one Slack app. Same contract as the Telegram half — a
 * read-merge-write, and neither token is ever echoed back.
 *
 * Two rules are upstream's, not ours: every save must name the agent the app
 * speaks for, because the gateway refuses every chat until it has one
 * (`registry-routes.ts` `ensureSlackRoute`), and the policy is only ever `open` or
 * `allowlist`, because Slack has no pairing.
 */
export async function saveSlackAccount(
  io: ChannelsIo,
  body: unknown,
  nowMs = Date.now(),
): Promise<SlackAccountSummary> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new InvalidTelegramRequestError("Expected a JSON object");
  }
  const input = body as Record<string, unknown>;
  // Write-only like the Telegram token: absent or empty keeps what is stored, so
  // a policy change cannot lose a token. Present-and-wrong-shape is a 400.
  const token = (key: string, prefix: string, label: string): string | null => {
    const value = textOrNull(input[key]);
    if (value === null) return null;
    if (!value.startsWith(prefix)) throw new InvalidTelegramRequestError(label);
    return value;
  };
  const appToken = token(
    "appToken",
    "xapp-",
    "The app token is the one Slack issues as xapp-…, for Socket Mode",
  );
  const botToken = token(
    "botToken",
    "xoxb-",
    "The bot token is the one Slack issues as xoxb-…, once the app is installed",
  );
  if ("enabled" in input && typeof input.enabled !== "boolean") {
    throw new InvalidTelegramRequestError("enabled must be true or false");
  }
  const agentId = textOrNull(input.agentId);
  if (!agentId) {
    throw new InvalidTelegramRequestError(
      "Choose which agent this Slack app speaks for — until it has one, every chat it hears is refused",
    );
  }
  const policy = textOrNull(input.dmPolicy);
  if (policy !== null && !(SLACK_DM_POLICIES as readonly string[]).includes(policy)) {
    throw new InvalidTelegramRequestError(
      `Slack has no pairing, so dmPolicy is ${SLACK_DM_POLICIES.join(" or ")}`,
    );
  }
  let allowedUsers: string[] | null = null;
  if (input.allowedUsers !== undefined) {
    if (
      !Array.isArray(input.allowedUsers) ||
      input.allowedUsers.some((v) => typeof v !== "string")
    ) {
      throw new InvalidTelegramRequestError("allowedUsers must be a list of Slack member ids");
    }
    allowedUsers = (input.allowedUsers as string[])
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
  }

  const { accounts, raw } = await readChannelFiles(io, "slack");
  assertParseable("accounts.json", raw.accounts);
  const existing = findSlackAccount(accounts);
  const now = new Date(nowMs).toISOString();
  const view = existing ? slackAccountView(existing) : null;

  if (!existing) {
    if (!appToken || !botToken) {
      throw new InvalidTelegramRequestError(
        "Both tokens are needed to connect a Slack app: the app token (xapp-…) and the bot token (xoxb-…)",
      );
    }
    const created = createSlackAccount({
      accountId: randomUUID(),
      appToken,
      botToken,
      agentId,
      dmPolicy: (policy as SlackDmPolicy | null) ?? DEFAULT_SLACK_DM_POLICY,
      allowedUsers: allowedUsers ?? [],
      displayName: null,
      now,
    });
    accounts.push(created);
    await io.write(channelPaths("slack").accounts, renderAccounts(accounts));
    return toPublicSlackAccount(created);
  }

  patchSlackAccount(existing, {
    appToken,
    botToken,
    enabled: "enabled" in input ? (input.enabled as boolean) : existing.enabled === true,
    agentId,
    dmPolicy:
      (policy as SlackDmPolicy | null) ??
      ((SLACK_DM_POLICIES as readonly string[]).includes(view?.dmPolicy ?? "")
        ? (view?.dmPolicy as SlackDmPolicy)
        : DEFAULT_SLACK_DM_POLICY),
    allowedUsers: allowedUsers ?? view?.allowedUsers ?? [],
    displayName: null,
    now,
  });
  await io.write(channelPaths("slack").accounts, renderAccounts(accounts));
  return toPublicSlackAccount(existing);
}

/**
 * Create-or-update the one WhatsApp account — the account a linked device will
 * later be routed through. There is nothing to paste here (the credential is a
 * scanned device, see `link.ts`), so the save is a policy save, and two rules are
 * upstream's rather than ours:
 *
 * - Every save must name the agent the account speaks for. Without one the
 *   gateway answers every chat with "This WhatsApp account isn't connected to a
 *   Letta agent yet…" (`registry-routes.ts:428-437`), so a mute bot is the
 *   alternative to asking. A patch that names none keeps the stored one, because a
 *   stored id the screen still shows as stale is the operator's to fix, not ours to
 *   clear (LET-37's rule for Slack, restated so the two panes cannot drift).
 * - Turning self-chat off means replies leave as messages the operator sent, in
 *   front of whoever they write to. Upstream gates that behind an
 *   "I understand" prompt (`whatsapp/setup.ts:53-59`); ours is the same act in the
 *   same save — `confirmSendAsMyNumber: true` in the body, or the save is refused.
 *   A create never needs it: self-chat is the default upstream's wizard writes.
 */
/**
 * The whole validation surface of a WhatsApp save, kept apart so the refusal rules
 * are readable one per field. Every field is optional — absent means "keep what is
 * stored" — and `null` here means exactly that, never "clear it": the record has no
 * field the screen may clear. `confirmSendAsMyNumber` is read and dropped: it is
 * the save's consent, never part of the account, so it never reaches the file.
 */
function readWhatsAppSaveBody(body: unknown): {
  enabled: boolean | undefined;
  dmPolicy: DmPolicy | null;
  allowedUsers: string[] | null;
  groupMode: WhatsAppGroupMode | null;
  selfChatMode: boolean | undefined;
  agentId: string | null;
} {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new InvalidTelegramRequestError("Expected a JSON object");
  }
  const input = body as Record<string, unknown>;
  if ("enabled" in input && typeof input.enabled !== "boolean") {
    throw new InvalidTelegramRequestError("enabled must be true or false");
  }
  const dmPolicy = textOrNull(input.dmPolicy);
  if (dmPolicy !== null && !(DM_POLICIES as readonly string[]).includes(dmPolicy)) {
    throw new InvalidTelegramRequestError(`dmPolicy must be one of: ${DM_POLICIES.join(", ")}`);
  }
  let allowedUsers: string[] | null = null;
  if (input.allowedUsers !== undefined) {
    if (
      !Array.isArray(input.allowedUsers) ||
      input.allowedUsers.some((v) => typeof v !== "string")
    ) {
      throw new InvalidTelegramRequestError(
        "allowedUsers must be a list of phone numbers or JIDs, as WhatsApp writes them",
      );
    }
    // Trimmed as typed: `whatsappAllowedUsersIncludes` matches numbers and the `*`
    // wildcard, so tidying beyond the spaces a paste brings is not ours to do.
    allowedUsers = (input.allowedUsers as string[])
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
  }
  const groupMode = textOrNull(input.groupMode);
  if (groupMode !== null && !(WHATSAPP_GROUP_MODES as readonly string[]).includes(groupMode)) {
    throw new InvalidTelegramRequestError(
      `groupMode must be one of: ${WHATSAPP_GROUP_MODES.join(", ")}`,
    );
  }
  const selfChatMode =
    "selfChatMode" in input && input.selfChatMode !== undefined ? input.selfChatMode : undefined;
  if (selfChatMode !== undefined && typeof selfChatMode !== "boolean") {
    throw new InvalidTelegramRequestError("selfChatMode must be true or false");
  }
  if (selfChatMode === false && input.confirmSendAsMyNumber !== true) {
    throw new InvalidTelegramRequestError(
      "Answering as your own number sends every reply as a message you sent, in front of whoever you write to — press the confirm in this same save to do it",
    );
  }
  return {
    enabled: "enabled" in input ? (input.enabled as boolean) : undefined,
    dmPolicy: dmPolicy as DmPolicy | null,
    allowedUsers,
    groupMode: groupMode as WhatsAppGroupMode | null,
    selfChatMode: selfChatMode as boolean | undefined,
    agentId: textOrNull(input.agentId),
  };
}

export async function saveWhatsAppAccount(
  io: ChannelsIo,
  body: unknown,
  nowMs = Date.now(),
): Promise<WhatsAppAccountSummary> {
  const input = readWhatsAppSaveBody(body);
  const { accounts, raw } = await readChannelFiles(io, "whatsapp");
  assertParseable("accounts.json", raw.accounts);
  const existing = findWhatsAppAccount(accounts);
  const view = existing ? whatsappAccountView(existing) : null;
  // A create must name the agent; a patch without one keeps the stored one — and
  // a stored nothing is still nothing to route with, so it is refused too.
  const routedAgent = input.agentId ?? view?.agentId;
  if (!routedAgent) {
    throw new InvalidTelegramRequestError(
      "Choose which agent this WhatsApp account speaks for — until it has one, every chat it hears is refused",
    );
  }
  const now = new Date(nowMs).toISOString();

  if (!existing) {
    const created = createWhatsAppAccount({
      accountId: randomUUID(),
      agentId: routedAgent,
      dmPolicy: input.dmPolicy ?? DEFAULT_DM_POLICY,
      allowedUsers: input.allowedUsers ?? [],
      // The wizard's own default: nothing is ever sent as the operator's number
      // until a save says so and confirms it.
      selfChatMode: input.selfChatMode ?? DEFAULT_WHATSAPP_SELF_CHAT_MODE,
      groupMode: input.groupMode ?? DEFAULT_WHATSAPP_GROUP_MODE,
      now,
    });
    accounts.push(created);
    await io.write(channelPaths("whatsapp").accounts, renderAccounts(accounts));
    return toPublicWhatsAppAccount(created);
  }

  patchWhatsAppAccount(existing, {
    enabled: input.enabled ?? existing.enabled === true,
    agentId: routedAgent,
    // Every fallback below is the stored value — the view always answers with
    // something (an unreadable value already fell back to upstream's default), so
    // a save that names one field cannot lose the others.
    dmPolicy: input.dmPolicy ?? view?.dmPolicy ?? DEFAULT_DM_POLICY,
    allowedUsers: input.allowedUsers ?? view?.allowedUsers ?? [],
    selfChatMode: input.selfChatMode ?? view?.selfChatMode ?? DEFAULT_WHATSAPP_SELF_CHAT_MODE,
    groupMode: input.groupMode ?? view?.groupMode ?? DEFAULT_WHATSAPP_GROUP_MODE,
    now,
  });
  await io.write(channelPaths("whatsapp").accounts, renderAccounts(accounts));
  return toPublicWhatsAppAccount(existing);
}
