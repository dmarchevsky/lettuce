/**
 * The five Telegram routes over an in-memory `/root/.letta` — the same shape
 * of test the provider routes use (a bare Hono app, no server, no upstream):
 * the io is a Map, so the assertions land on what would actually be written
 * to disk, which is exactly where the token-masking and merge contracts bite.
 */

import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { registerChannelRoutes } from "./routes.ts";
import { type ChannelsIo, notifyPairingApproved, pairingOutcomeText } from "./service.ts";
import {
  channelPaths,
  TELEGRAM_ACCOUNTS_PATH,
  TELEGRAM_PAIRING_PATH,
  TELEGRAM_ROUTING_PATH,
} from "./state.ts";

type TestEnv = { Variables: { session?: unknown } };

describe("pairingOutcomeText", () => {
  test("names what resolved, falls back one step at a time", () => {
    expect(pairingOutcomeText({ agent: "Memo", conversation: "Daily log" })).toBe(
      "✅ Paired with Memo · Daily log",
    );
    expect(pairingOutcomeText({ agent: "Memo", conversation: null })).toBe("✅ Paired with Memo");
    expect(pairingOutcomeText({ agent: null, conversation: "Daily log" })).toBe(
      "✅ Paired with Daily log",
    );
    expect(pairingOutcomeText(null)).toBe(
      "✅ Pairing approved — send a message and your agent will answer.",
    );
  });
});

const ACCOUNTS_FIXTURE = {
  accounts: [
    {
      channel: "telegram",
      accountId: "acct-1",
      enabled: true,
      token: "987654321:AAStoredSecretValue_wxyz0123",
      dmPolicy: "pairing",
      allowedUsers: [],
      binding: { agentId: null, conversationId: null },
      group_mode: "open",
      transcribe_voice: false,
      rich_private_chat_default: true,
      inbound_debounce_ms: 0,
      createdAt: "2026-09-01T10:00:00.000Z",
      updatedAt: "2026-09-01T10:00:00.000Z",
    },
    // Another channel's entry: ours must never disturb it.
    { channel: "discord", accountId: "d1", token: "discord-secret" },
  ],
};

const ROUTING_FIXTURE = {
  routes: [
    {
      accountId: "acct-1",
      chatId: "555111",
      chatType: "direct",
      threadId: null,
      agentId: "agent_old",
      conversationId: "conv_old",
      enabled: true,
      outboundEnabled: true,
      createdAt: "2026-09-01T10:00:00.000Z",
      updatedAt: "2026-09-01T10:00:00.000Z",
    },
    {
      accountId: "acct-1",
      chatId: "777222",
      chatType: "direct",
      threadId: null,
      agentId: "agent_a",
      conversationId: "conv_a",
      enabled: false,
      outboundEnabled: true,
      createdAt: "2026-09-01T10:00:00.000Z",
    },
  ],
};

const LIVE_PENDING = {
  accountId: "acct-1",
  code: "K7QX2M",
  senderId: "555111",
  senderName: "Ada",
  chatId: "555111",
  createdAt: "2026-09-03T10:00:00.000Z",
  expiresAt: "2099-01-01T00:00:00.000Z",
};
const EXPIRED_PENDING = { ...LIVE_PENDING, code: "OLDCODE", expiresAt: "2020-01-01T00:00:00.000Z" };

const WHATSAPP = channelPaths("whatsapp");

/** An account shaped the way upstream's writer shapes one, agent already chosen. */
const WHATSAPP_ACCOUNT = {
  channel: "whatsapp",
  accountId: "9c36c9f9-0000-4000-8000-000000000001",
  enabled: true,
  dmPolicy: "pairing",
  allowedUsers: [],
  agentId: "agent-probe",
  selfChatMode: true,
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
  allowed_groups: [],
  group_mode: "disabled",
  mention_patterns: [],
  attachment_mime_types: [],
  attachment_allowed_recipients: [],
  attachment_allowed_paths: [],
  transcribe_voice: false,
  download_media: false,
};

/** A pairing a stranger's number minted: same store, a JID where Telegram has digits. */
const WHATSAPP_PENDING = {
  accountId: WHATSAPP_ACCOUNT.accountId,
  code: "WA7QXM",
  senderId: "15550100@s.whatsapp.net",
  senderName: "Ada",
  chatId: "15550100@s.whatsapp.net",
  createdAt: "2026-11-03T10:00:00.000Z",
  expiresAt: "2099-01-01T00:00:00.000Z",
};

function setup(
  options: {
    files?: Record<string, unknown>;
    enabled?: boolean;
    /** Whether the `slack` token is on for this deployment. */
    slackEnabled?: boolean;
    /** Whether the `whatsapp` token is on for this deployment. */
    whatsappEnabled?: boolean;
    /**
     * Whether this container can see the WhatsApp session mount (default true, and
     * a mount holding no `creds.json`, i.e. unpaired). A test that wants the other
     * answer says so — the suite must not learn the link state from where it runs.
     */
    whatsappMount?: "unpaired" | "none";
    ready?: boolean;
    /** The Bot API call; default throws so no test can ever reach the network. */
    send?: typeof fetch;
    bindingNames?: (
      agentId: string,
      conversationId: string,
    ) => Promise<{ agent: string | null; conversation: string | null }>;
  } = {},
) {
  const store = new Map<string, string>();
  for (const [path, value] of Object.entries(options.files ?? {})) {
    store.set(path, JSON.stringify(value, null, 2));
  }
  const reads: string[] = [];
  const io: ChannelsIo = {
    async read(path) {
      reads.push(path);
      return store.get(path) ?? null;
    },
    async write(path, content) {
      store.set(path, content);
    },
  };
  const app = new Hono<TestEnv>();
  registerChannelRoutes(app, {
    isReady: () => options.ready ?? true,
    channelEnabled: (channel) =>
      channel === "telegram"
        ? (options.enabled ?? true)
        : channel === "slack"
          ? (options.slackEnabled ?? true)
          : (options.whatsappEnabled ?? true),
    io,
    linkIo: {
      async read() {
        return null;
      },
      async mounted() {
        return (options.whatsappMount ?? "unpaired") === "unpaired";
      },
    },
    send:
      options.send ??
      ((async () => {
        throw new Error("no network in tests");
      }) as unknown as typeof fetch),
    bindingNames: options.bindingNames,
  });
  const disk = (path: string): Record<string, unknown> | null => {
    const text = store.get(path);
    return text === undefined ? null : (JSON.parse(text) as Record<string, unknown>);
  };
  return { app, store, reads, io, disk };
}

function send(app: Hono<TestEnv>, method: string, path: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("GET /api/channels/telegram", () => {
  test("an empty state dir is an unconfigured screen, not an error", async () => {
    const { app } = setup();
    const response = await send(app, "GET", "/api/channels/telegram");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      configured: false,
      account: null,
      routes: [],
      pending: [],
    });
  });

  test("corrupt files read as the empty store", async () => {
    const { app } = setup({
      files: {
        [TELEGRAM_ACCOUNTS_PATH]: "not json at all",
        [TELEGRAM_ROUTING_PATH]: "{oops",
        [TELEGRAM_PAIRING_PATH]: "",
      },
    });
    expect(await (await send(app, "GET", "/api/channels/telegram")).json()).toEqual({
      configured: false,
      account: null,
      routes: [],
      pending: [],
    });
  });

  test("the status lists account, routes and live pendings — and never the token", async () => {
    const { app } = setup({
      files: {
        [TELEGRAM_ACCOUNTS_PATH]: ACCOUNTS_FIXTURE,
        [TELEGRAM_ROUTING_PATH]: ROUTING_FIXTURE,
        [TELEGRAM_PAIRING_PATH]: { pending: [LIVE_PENDING, EXPIRED_PENDING], approved: [] },
      },
    });
    const response = await send(app, "GET", "/api/channels/telegram");
    const json = (await response.json()) as {
      configured: boolean;
      account: Record<string, unknown>;
      routes: unknown[];
      pending: unknown[];
    };
    expect(json.configured).toBe(true);
    expect(json.account).toEqual({
      accountId: "acct-1",
      displayName: null,
      enabled: true,
      dmPolicy: "pairing",
      groupMode: "open",
      tokenTail: "0123",
      updatedAt: "2026-09-01T10:00:00.000Z",
    });
    expect(json.routes).toEqual([
      {
        chatId: "555111",
        threadId: null,
        agentId: "agent_old",
        conversationId: "conv_old",
        enabled: true,
      },
      {
        chatId: "777222",
        threadId: null,
        agentId: "agent_a",
        conversationId: "conv_a",
        enabled: false,
      },
    ]);
    // Only the unexpired pending is listed.
    expect(json.pending).toEqual([
      {
        code: "K7QX2M",
        senderId: "555111",
        senderName: "Ada",
        chatId: "555111",
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
    ]);
    const text = JSON.stringify(json);
    expect(text).not.toContain("AAStoredSecretValue");
    expect(text).not.toContain("discord-secret");
  });
});

describe("PUT /api/channels/telegram/account", () => {
  test("create requires a token", async () => {
    const { app, store } = setup();
    expect((await send(app, "PUT", "/api/channels/telegram/account", {})).status).toBe(400);
    expect((await send(app, "PUT", "/api/channels/telegram/account", null)).status).toBe(400);
    expect(store.size).toBe(0);
  });

  test("a create with a valid token writes the exact on-disk shape", async () => {
    const { app, disk } = setup();
    const response = await send(app, "PUT", "/api/channels/telegram/account", {
      token: "123456789:AAExampleTokenValue-abcdefghij",
    });
    expect(response.status).toBe(200);
    const { account } = (await response.json()) as { account: Record<string, unknown> };
    expect(account.tokenTail).toBe("ghij");
    expect(account.enabled).toBe(true);
    expect(account.dmPolicy).toBe("pairing");
    expect(account.accountId).toMatch(/^[0-9a-f-]{36}$/);
    const onDisk = disk(TELEGRAM_ACCOUNTS_PATH);
    expect(onDisk).not.toBeNull();
    const entry = (onDisk!.accounts as Record<string, unknown>[])[0]!;
    expect(entry.channel).toBe("telegram");
    expect(entry.token).toBe("123456789:AAExampleTokenValue-abcdefghij");
    expect(entry.allowedUsers).toEqual([]);
    expect(entry.binding).toEqual({ agentId: null, conversationId: null });
    // Mapped fields in snake_case, the rest in camel — upstream's write shape.
    expect(entry.group_mode).toBe("open");
    expect(entry.transcribe_voice).toBe(false);
    expect(entry.rich_private_chat_default).toBe(true);
    expect(entry.inbound_debounce_ms).toBe(0);
    expect(entry.groupMode).toBeUndefined();
    expect(entry.createdAt).toBe(entry.updatedAt);
  });

  test("a bad token shape, a non-boolean switch and a bogus policy are 400s", async () => {
    const { app, store } = setup();
    const bad = [
      { token: "not-a-bot-token" },
      { token: "12:short" },
      { token: 42 },
      { token: "123456789:AAExampleTokenValue-abcdefghij", enabled: "yes" },
      { token: "123456789:AAExampleTokenValue-abcdefghij", dmPolicy: "yolo" },
      { token: "123456789:AAExampleTokenValue-abcdefghij", displayName: 7 },
    ];
    for (const body of bad) {
      expect((await send(app, "PUT", "/api/channels/telegram/account", body)).status).toBe(400);
    }
    expect(store.size).toBe(0);
  });

  test("an update keeps the stored token, unknown fields and the other channel's entry", async () => {
    const { app, disk } = setup({ files: { [TELEGRAM_ACCOUNTS_PATH]: ACCOUNTS_FIXTURE } });
    const response = await send(app, "PUT", "/api/channels/telegram/account", {
      enabled: false,
      dmPolicy: "open",
    });
    expect(response.status).toBe(200);
    const accounts = disk(TELEGRAM_ACCOUNTS_PATH)!.accounts as Record<string, unknown>[];
    expect(accounts).toHaveLength(2);
    expect(accounts[1]).toEqual(ACCOUNTS_FIXTURE.accounts[1]);
    const telegram = accounts[0]!;
    expect(telegram.token).toBe(ACCOUNTS_FIXTURE.accounts[0]!.token);
    expect(telegram.enabled).toBe(false);
    expect(telegram.dmPolicy).toBe("open");
    expect(telegram.group_mode).toBe("open");
    expect(telegram.updatedAt).not.toBe("2026-09-01T10:00:00.000Z");
    expect(telegram.createdAt).toBe("2026-09-01T10:00:00.000Z");
    // The response masks the token exactly like the status route.
    const body = JSON.stringify(await response.json());
    expect(body).not.toContain("AAStoredSecretValue");
    expect(body).toContain('"tokenTail":"0123"');
  });

  test("a resend of the same token is accepted and changes nothing secret", async () => {
    const { app, disk } = setup({ files: { [TELEGRAM_ACCOUNTS_PATH]: ACCOUNTS_FIXTURE } });
    const response = await send(app, "PUT", "/api/channels/telegram/account", {
      token: ACCOUNTS_FIXTURE.accounts[0]!.token,
    });
    expect(response.status).toBe(200);
    const accounts = disk(TELEGRAM_ACCOUNTS_PATH)!.accounts as Record<string, unknown>[];
    expect(accounts[0]!.token).toBe(ACCOUNTS_FIXTURE.accounts[0]!.token);
  });
});

describe("POST /api/channels/telegram/pairings/approve", () => {
  const approve = (app: Hono<TestEnv>, body: unknown) =>
    send(app, "POST", "/api/channels/telegram/pairings/approve", body);

  test("a lowercase code approves the pending entry upstream minted uppercase", async () => {
    const { app, disk } = setup({
      files: {
        [TELEGRAM_PAIRING_PATH]: {
          pending: [
            { code: "AB12CD", senderId: "9", chatId: "11", expiresAt: "2099-01-01T00:00:00.000Z" },
          ],
          approved: [],
        },
      },
    });
    const response = await send(app, "POST", "/api/channels/telegram/pairings/approve", {
      code: "ab12cd",
      agentId: "a1",
      conversationId: "c1",
    });
    expect(response.status).toBe(200);
    expect(disk(TELEGRAM_PAIRING_PATH)).toEqual({
      pending: [],
      approved: [
        { accountId: "__legacy_migrated__", senderId: "9", approvedAt: expect.any(String) },
      ],
    });
  });

  test("re-approving a sender leaves one approved row — upstream skips the duplicate", async () => {
    const { app, disk } = setup({
      files: {
        [TELEGRAM_PAIRING_PATH]: {
          pending: [
            { code: "AB12CD", senderId: "9", chatId: "11", expiresAt: "2099-01-01T00:00:00.000Z" },
          ],
          approved: [{ accountId: "__legacy_migrated__", senderId: "9", approvedAt: "earlier" }],
        },
        [TELEGRAM_ROUTING_PATH]: { routes: [] },
      },
    });
    const response = await send(app, "POST", "/api/channels/telegram/pairings/approve", {
      code: "AB12CD",
      agentId: "a1",
      conversationId: "c1",
    });
    expect(response.status).toBe(200);
    const approved = disk(TELEGRAM_PAIRING_PATH)!["approved"] as Record<string, unknown>[];
    expect(approved).toHaveLength(1);
    expect(approved[0]?.approvedAt).toBe("earlier");
  });

  test("a stale route from another account keeps standing; approval adds the row THIS account resolves", async () => {
    const { app, disk } = setup({
      files: {
        [TELEGRAM_PAIRING_PATH]: {
          pending: [
            {
              code: "AB12CD",
              senderId: "9",
              chatId: "11",
              accountId: "acct-2",
              expiresAt: "2099-01-01T00:00:00.000Z",
            },
          ],
          approved: [],
        },
        [TELEGRAM_ROUTING_PATH]: {
          routes: [
            {
              accountId: "acct-1",
              chatId: "11",
              agentId: "old-agent",
              conversationId: "old-conv",
              enabled: true,
            },
          ],
        },
      },
    });
    const response = await send(app, "POST", "/api/channels/telegram/pairings/approve", {
      code: "AB12CD",
      agentId: "a1",
      conversationId: "c1",
    });
    expect(response.status).toBe(200);
    const routes = disk(TELEGRAM_ROUTING_PATH)!.routes as Record<string, unknown>[];
    expect(routes).toHaveLength(2);
    expect(routes[0]).toMatchObject({ accountId: "acct-1", agentId: "old-agent" });
    expect(routes[1]).toMatchObject({
      accountId: "acct-2",
      chatId: "11",
      agentId: "a1",
      conversationId: "c1",
    });
  });

  test("a present-but-corrupt accounts.json is refused, never written over", async () => {
    const { app, store } = setup();
    store.set(TELEGRAM_ACCOUNTS_PATH, '{ "accounts": [\n  broken');
    const response = await send(app, "PUT", "/api/channels/telegram/account", {
      token: "987654321:AAStoredSecretValue_wxyz0123",
    });
    expect(response.status).toBe(502);
    expect(await response.text()).toMatch(/not valid JSON/);
    expect(store.get(TELEGRAM_ACCOUNTS_PATH)).toBe('{ "accounts": [\n  broken');
  });

  test("it consumes the pending, appends the approved user, and adds the route", async () => {
    const { app, disk } = setup({
      files: {
        [TELEGRAM_ACCOUNTS_PATH]: ACCOUNTS_FIXTURE,
        [TELEGRAM_ROUTING_PATH]: { routes: [] },
        [TELEGRAM_PAIRING_PATH]: { pending: [LIVE_PENDING], approved: [] },
      },
    });
    const response = await approve(app, {
      code: "K7QX2M",
      agentId: "agent_home",
      conversationId: "conv_home",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      route: {
        chatId: "555111",
        threadId: null,
        agentId: "agent_home",
        conversationId: "conv_home",
        enabled: true,
      },
      // The setup stub cannot reach the Bot API, and saying so is the point.
      notified: false,
    });
    const pairing = disk(TELEGRAM_PAIRING_PATH)! as {
      pending: unknown[];
      approved: Record<string, unknown>[];
    };
    expect(pairing.pending).toEqual([]);
    expect(pairing.approved[0]).toMatchObject({
      accountId: "acct-1",
      senderId: "555111",
      senderName: "Ada",
    });
    expect(typeof pairing.approved[0]!.approvedAt).toBe("string");
    const routes = (disk(TELEGRAM_ROUTING_PATH)! as { routes: Record<string, unknown>[] }).routes;
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({
      accountId: "acct-1",
      chatId: "555111",
      chatType: "direct",
      threadId: null,
      agentId: "agent_home",
      conversationId: "conv_home",
      enabled: true,
      outboundEnabled: true,
    });
    expect(routes[0]!.createdAt).toBe(routes[0]!.updatedAt);
  });

  test("a pending without an accountId routes to the legacy-migrated account", async () => {
    const { app, disk } = setup({
      files: {
        [TELEGRAM_PAIRING_PATH]: {
          pending: [{ ...LIVE_PENDING, accountId: undefined }],
          approved: [],
        },
      },
    });
    expect((await approve(app, { code: "K7QX2M", agentId: "a", conversationId: "c" })).status).toBe(
      200,
    );
    const routes = (disk(TELEGRAM_ROUTING_PATH)! as { routes: Record<string, unknown>[] }).routes;
    expect(routes[0]!.accountId).toBe("__legacy_migrated__");
  });

  test("an existing route for the chat is re-pointed, not duplicated, and keeps its own fields", async () => {
    const { app, disk } = setup({
      files: {
        [TELEGRAM_ROUTING_PATH]: ROUTING_FIXTURE,
        [TELEGRAM_PAIRING_PATH]: { pending: [LIVE_PENDING], approved: [] },
      },
    });
    expect(
      (await approve(app, { code: "K7QX2M", agentId: "a2", conversationId: "c2" })).status,
    ).toBe(200);
    const routing = (disk(TELEGRAM_ROUTING_PATH)! as { routes: Record<string, unknown>[] }).routes;
    expect(routing).toHaveLength(2);
    const reRouted = routing.find((r) => r.chatId === "555111")!;
    expect(reRouted.agentId).toBe("a2");
    expect(reRouted.conversationId).toBe("c2");
    expect(reRouted.createdAt).toBe("2026-09-01T10:00:00.000Z");
  });

  test("approve tells the chat through the Bot API — and says whether it landed", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const { app } = setup({
      files: {
        [TELEGRAM_ACCOUNTS_PATH]: ACCOUNTS_FIXTURE,
        [TELEGRAM_PAIRING_PATH]: { pending: [LIVE_PENDING], approved: [] },
        [TELEGRAM_ROUTING_PATH]: { routes: [] },
      },
      send: (async (url: unknown, init: { body: string }) => {
        calls.push({ url: String(url), body: JSON.parse(init.body) });
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch,
    });
    const response = await send(app, "POST", "/api/channels/telegram/pairings/approve", {
      code: "K7QX2M",
      agentId: "a1",
      conversationId: "c1",
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { notified: boolean }).notified).toBe(true);
    expect(calls).toHaveLength(1);
    // The stored token rides to api.telegram.org and to the response body:
    // the payload is chat + text, nothing else.
    expect(calls[0]!.url).toContain("api.telegram.org");
    expect(calls[0]!.body.chat_id).toBe("555111");
    expect(JSON.stringify(calls[0]!.body)).not.toContain("AAStoredSecretValue");
  });

  test("the notice names the agent and conversation it could resolve", async () => {
    let text = "";
    const { app } = setup({
      files: {
        [TELEGRAM_ACCOUNTS_PATH]: ACCOUNTS_FIXTURE,
        [TELEGRAM_PAIRING_PATH]: { pending: [LIVE_PENDING], approved: [] },
        [TELEGRAM_ROUTING_PATH]: { routes: [] },
      },
      bindingNames: async () => ({ agent: "Memo", conversation: "Daily log" }),
      send: (async (_url: unknown, init: { body: string }) => {
        text = (JSON.parse(init.body) as { text: string }).text;
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch,
    });
    const response = await send(app, "POST", "/api/channels/telegram/pairings/approve", {
      code: "K7QX2M",
      agentId: "agent_home",
      conversationId: "conv_home",
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { notified: boolean }).notified).toBe(true);
    expect(text).toBe("✅ Paired with Memo · Daily log");
  });

  test("a disabled account or a missing one says not-notified, never worse", async () => {
    const disabled = structuredClone(ACCOUNTS_FIXTURE) as {
      accounts: Record<string, unknown>[];
    };
    disabled.accounts[0]!.enabled = false;
    const cases: Record<string, Record<string, unknown>>[] = [
      { [TELEGRAM_ACCOUNTS_PATH]: disabled },
      // No telegram account at all — only another channel's entry.
      { [TELEGRAM_ACCOUNTS_PATH]: { accounts: [{ channel: "discord", accountId: "d1" }] } },
    ];
    for (const files of cases) {
      const { app } = setup({
        files: {
          ...files,
          [TELEGRAM_PAIRING_PATH]: { pending: [LIVE_PENDING], approved: [] },
          [TELEGRAM_ROUTING_PATH]: { routes: [] },
        },
      });
      const response = await send(app, "POST", "/api/channels/telegram/pairings/approve", {
        code: "K7QX2M",
        agentId: "a1",
        conversationId: "c1",
      });
      expect(response.status).toBe(200);
      expect(((await response.json()) as { notified: boolean }).notified).toBe(false);
    }
    // A read that throws inside the notice (the file channel rides the one
    // upstream connection and can die) is the same story: the approve already
    // wrote its files; the notice failing must not answer 502.
    const hostile: ChannelsIo = {
      async read() {
        throw new Error("channel died");
      },
      async write() {},
    };
    expect(await notifyPairingApproved(hostile, "555111", null, fetch)).toBe(false);
  });

  test("a name lookup that throws cannot fail the approve either", async () => {
    const { app } = setup({
      files: {
        [TELEGRAM_ACCOUNTS_PATH]: ACCOUNTS_FIXTURE,
        [TELEGRAM_PAIRING_PATH]: { pending: [LIVE_PENDING], approved: [] },
        [TELEGRAM_ROUTING_PATH]: { routes: [] },
      },
      bindingNames: (async () => {
        throw new Error("upstream went away");
      }) as unknown as (
        a: string,
        c: string,
      ) => Promise<{
        agent: string | null;
        conversation: string | null;
      }>,
      send: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
    });
    const response = await send(app, "POST", "/api/channels/telegram/pairings/approve", {
      code: "K7QX2M",
      agentId: "a1",
      conversationId: "c1",
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { notified: boolean }).notified).toBe(true);
  });

  test("an approve still stands when the notice cannot be delivered", async () => {
    const { app, disk } = setup({
      files: {
        [TELEGRAM_ACCOUNTS_PATH]: ACCOUNTS_FIXTURE,
        [TELEGRAM_PAIRING_PATH]: { pending: [LIVE_PENDING], approved: [] },
        [TELEGRAM_ROUTING_PATH]: { routes: [] },
      },
      send: (async () => {
        throw new Error("telegram unreachable");
      }) as unknown as typeof fetch,
    });
    const response = await send(app, "POST", "/api/channels/telegram/pairings/approve", {
      code: "K7QX2M",
      agentId: "a1",
      conversationId: "c1",
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { notified: boolean }).notified).toBe(false);
    // The pairing itself moved on disk regardless of the notice.
    expect(disk(TELEGRAM_PAIRING_PATH)!.pending).toEqual([]);
    expect(disk(TELEGRAM_ROUTING_PATH)!.routes).toHaveLength(1);
  });

  test("an unknown or expired code is a 404; a missing field is a 400; nothing moves", async () => {
    const { app, store } = setup({
      files: {
        [TELEGRAM_PAIRING_PATH]: { pending: [EXPIRED_PENDING], approved: [] },
      },
    });
    expect((await approve(app, { code: "NOPE", agentId: "a", conversationId: "c" })).status).toBe(
      404,
    );
    expect(
      (await approve(app, { code: "OLDCODE", agentId: "a", conversationId: "c" })).status,
    ).toBe(404);
    expect((await approve(app, { code: "OLDCODE" })).status).toBe(400);
    expect(store.get(TELEGRAM_PAIRING_PATH)).toContain("OLDCODE");
    expect(store.has(TELEGRAM_ROUTING_PATH)).toBe(false);
  });
});

describe("DELETE /api/channels/telegram/pairings", () => {
  test("a known code is dropped from pending; the approved list survives", async () => {
    const { app, disk } = setup({
      files: {
        [TELEGRAM_PAIRING_PATH]: {
          pending: [LIVE_PENDING, EXPIRED_PENDING],
          approved: [{ accountId: "acct-1", senderId: "1", approvedAt: "x" }],
        },
      },
    });
    const response = await send(app, "DELETE", "/api/channels/telegram/pairings?code=K7QX2M");
    expect(response.status).toBe(200);
    const pairing = disk(TELEGRAM_PAIRING_PATH)! as { pending: { code: string }[] };
    expect(pairing.pending.map((p) => p.code)).toEqual(["OLDCODE"]);
  });

  test("an unknown code is 404, a missing code is 400", async () => {
    const { app, store } = setup({
      files: { [TELEGRAM_PAIRING_PATH]: { pending: [LIVE_PENDING], approved: [] } },
    });
    expect((await send(app, "DELETE", "/api/channels/telegram/pairings?code=ZZZ")).status).toBe(
      404,
    );
    expect((await send(app, "DELETE", "/api/channels/telegram/pairings")).status).toBe(400);
    expect(store.get(TELEGRAM_PAIRING_PATH)).toContain("K7QX2M");
  });
});

describe("DELETE /api/channels/telegram/routes", () => {
  test("every row for the chat goes, the others stay", async () => {
    const { app, disk } = setup({ files: { [TELEGRAM_ROUTING_PATH]: ROUTING_FIXTURE } });
    const response = await send(app, "DELETE", "/api/channels/telegram/routes?chatId=555111");
    expect(response.status).toBe(200);
    const routes = (disk(TELEGRAM_ROUTING_PATH)! as { routes: Record<string, unknown>[] }).routes;
    expect(routes.map((r) => r.chatId)).toEqual(["777222"]);
  });

  test("an unknown chat is 404, a missing chatId is 400", async () => {
    const { app, store } = setup({ files: { [TELEGRAM_ROUTING_PATH]: ROUTING_FIXTURE } });
    expect((await send(app, "DELETE", "/api/channels/telegram/routes?chatId=999")).status).toBe(
      404,
    );
    expect((await send(app, "DELETE", "/api/channels/telegram/routes")).status).toBe(400);
    expect(store.get(TELEGRAM_ROUTING_PATH)).toContain("555111");
  });
});

describe("the feature tokens gate each channel on its own", () => {
  const calls: [string, string][] = [
    ["GET", "/api/channels/telegram"],
    ["PUT", "/api/channels/telegram/account"],
    ["POST", "/api/channels/telegram/pairings/approve"],
    ["DELETE", "/api/channels/telegram/pairings?code=K7QX2M"],
    ["DELETE", "/api/channels/telegram/routes?chatId=555111"],
  ];
  const whatsappCalls: [string, string][] = [
    ["GET", "/api/channels/whatsapp"],
    ["PUT", "/api/channels/whatsapp/account"],
    ["POST", "/api/channels/whatsapp/pairings/approve"],
    ["DELETE", "/api/channels/whatsapp/pairings?code=K7QX2M"],
    ["DELETE", "/api/channels/whatsapp/routes?chatId=15550100%40s.whatsapp.net"],
  ];

  test("404 on every route while the telegram token is off", async () => {
    const { app, store } = setup({
      enabled: false,
      files: { [TELEGRAM_ACCOUNTS_PATH]: ACCOUNTS_FIXTURE },
    });
    for (const [method, path] of calls) {
      expect((await send(app, method, path)).status, `${method} ${path}`).toBe(404);
    }
    // Gated routes must not even reach the files.
    expect(store.size).toBe(1);
  });

  test("404 on every whatsapp route while the whatsapp token is off", async () => {
    // The token is the whole on switch: a host that runs no WhatsApp gets 404s in
    // the words that name the token, and the two channels it does run keep
    // answering — one gateway is not one channel.
    const { app, reads } = setup({
      whatsappEnabled: false,
      files: {
        [WHATSAPP.accounts]: { accounts: [WHATSAPP_ACCOUNT] },
        [TELEGRAM_ACCOUNTS_PATH]: ACCOUNTS_FIXTURE,
        [channelPaths("slack").accounts]: {
          accounts: [{ channel: "slack", accountId: "s1", botToken: "xoxb-1-2-x", agentId: "a" }],
        },
      },
    });
    for (const [method, path] of whatsappCalls) {
      const response = await send(app, method, path);
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(await response.text()).toContain("WhatsApp is off: COMPOSE_PROFILES");
    }
    expect(reads).toEqual([]);

    expect((await send(app, "GET", "/api/channels/telegram")).status).toBe(200);
    expect((await send(app, "GET", "/api/channels/slack")).status).toBe(200);
  });
});

describe("the upstream connection gates every route", () => {
  const every: [string, string][] = [
    ["GET", "/api/channels/telegram"],
    ["PUT", "/api/channels/telegram/account"],
    ["POST", "/api/channels/telegram/pairings/approve"],
    ["DELETE", "/api/channels/telegram/pairings?code=K7QX2M"],
    ["DELETE", "/api/channels/telegram/routes?chatId=555111"],
    ["GET", "/api/channels/whatsapp"],
  ];

  test("503 on every route while the app-server is not connected", async () => {
    const { app } = setup({ ready: false });
    for (const [method, path] of every) {
      expect((await send(app, method, path)).status, `${method} ${path}`).toBe(503);
    }
  });
});

describe("upstream read capacity", () => {
  /**
   * app-server admits two concurrent `read_file` commands per connection and
   * refuses a third with "File read capacity reached". The three state files used
   * to be asked for in parallel, so that refusal — not a missing file, not a torn
   * one — was what Settings → Telegram answered with: a 502, every load.
   */
  function cappedSetup(cap: number) {
    const store: Record<string, string> = {
      [TELEGRAM_ACCOUNTS_PATH]: JSON.stringify(ACCOUNTS_FIXTURE, null, 2),
    };
    let active = 0;
    const io: ChannelsIo = {
      async read(path) {
        if (active >= cap) throw new Error("File read capacity reached");
        active++;
        await new Promise((resolve) => setTimeout(resolve, 2));
        const out = store[path] ?? null;
        await new Promise((resolve) => setTimeout(resolve, 0));
        active--;
        return out;
      },
      async write(path, content) {
        store[path] = content;
      },
    };
    const app = new Hono<TestEnv>();
    registerChannelRoutes(app, {
      isReady: () => true,
      channelEnabled: () => true,
      io,
      send: (async () => {
        throw new Error("no network in tests");
      }) as unknown as typeof fetch,
    });
    return app;
  }

  test("the pane answers from a capped upstream instead of failing", async () => {
    // Upstream's own limit: three parallel reads would be the third and get refused.
    const res = await cappedSetup(2).request("/api/channels/telegram");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ configured: true });

    // And stricter still: one slot, i.e. whatever else holds the socket, the pane
    // cannot collide with it — its three reads never need more than one at a time.
    expect((await cappedSetup(1).request("/api/channels/telegram")).status).toBe(200);
  });
});

/**
 * The WhatsApp half of the same five routes. Three things are WhatsApp's own and
 * are what these tests exist for: the status line reports a device link the BFF can
 * only read from a file (`link.ts`), `selfChatMode: false` is refused without the
 * save's own consent, and pairing is real here — so the routes answer it and then
 * stop, because the chat notice on the Telegram path is a Telegram API call.
 */
describe("the whatsapp routes", () => {
  test("the status carries the account, its link state and its pending codes", async () => {
    const { app } = setup({
      files: {
        [WHATSAPP.accounts]: { accounts: [WHATSAPP_ACCOUNT] },
        [WHATSAPP.pairing]: { pending: [WHATSAPP_PENDING], approved: [] },
      },
    });
    const response = await send(app, "GET", "/api/channels/whatsapp");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      configured: true,
      account: {
        accountId: WHATSAPP_ACCOUNT.accountId,
        enabled: true,
        dmPolicy: "pairing",
        allowedUsers: [],
        agentId: "agent-probe",
        selfChatMode: true,
        groupMode: "disabled",
        updatedAt: WHATSAPP_ACCOUNT.updatedAt,
      },
      routes: [],
      pending: [
        {
          code: "WA7QXM",
          senderId: "15550100@s.whatsapp.net",
          senderName: "Ada",
          chatId: "15550100@s.whatsapp.net",
          expiresAt: "2099-01-01T00:00:00.000Z",
        },
      ],
      // The mount is there and holds nothing for this account: the shape a QR scan
      // fixes, and it is a fact of the injected mount, not of where the suite runs.
      linked: false,
      meId: null,
      linkReason: "unpaired",
    });
  });

  test("a session mount this container cannot see is named as that, not as an error", async () => {
    // The other half of the pane's two answers: nothing to link is "unpaired" and
    // scanning fixes it; an unreachable mount is compose's fault and scanning fixes
    // nothing, so the route must be able to tell them apart at all.
    const { app } = setup({
      whatsappMount: "none",
      files: { [WHATSAPP.accounts]: { accounts: [WHATSAPP_ACCOUNT] } },
    });
    const body = (await (await send(app, "GET", "/api/channels/whatsapp")).json()) as {
      linked: boolean;
      linkReason: string;
    };
    expect(body.linked).toBe(false);
    expect(body.linkReason).toBe("no-mount");
  });

  test("an empty state is an unconfigured screen with the link fields still present", async () => {
    const { app } = setup();
    expect(await (await send(app, "GET", "/api/channels/whatsapp")).json()).toEqual({
      configured: false,
      account: null,
      routes: [],
      pending: [],
      // No account, so nothing to look a link up for: "unpaired", and no claim about
      // the mount, which this host may well have.
      linked: false,
      meId: null,
      linkReason: "unpaired",
    });
  });

  test("creating an account is refused until it names the agent it speaks for", async () => {
    const { app, store } = setup();
    const missing = await send(app, "PUT", "/api/channels/whatsapp/account", {
      dmPolicy: "pairing",
    });
    expect(missing.status).toBe(400);
    // Not a missing-field complaint: without an agent the gateway refuses every chat.
    expect(await missing.text()).toContain("every chat it hears is refused");

    const created = await send(app, "PUT", "/api/channels/whatsapp/account", {
      agentId: "agent-probe",
      dmPolicy: "pairing",
      groupMode: "disabled",
    });
    expect(created.status).toBe(200);
    const entry = (disk0(store, WHATSAPP.accounts).accounts as Record<string, unknown>[])[0]!;
    expect(entry.agentId).toBe("agent-probe");
    expect(entry.selfChatMode).toBe(true);
    expect(entry.group_mode).toBe("disabled");
    expect(entry.groupMode).toBeUndefined();
  });

  test("speaking as the operator's own number needs the confirm in the same save", async () => {
    const { app, store } = setup({
      files: { [WHATSAPP.accounts]: { accounts: [WHATSAPP_ACCOUNT] } },
    });
    const refused = await send(app, "PUT", "/api/channels/whatsapp/account", {
      agentId: "agent-probe",
      selfChatMode: false,
    });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("as a message you sent");
    // Nothing moved: a half-read consent is no consent.
    expect(
      (disk0(store, WHATSAPP.accounts).accounts as Record<string, unknown>[])[0]!.selfChatMode,
    ).toBe(true);

    const confirmed = await send(app, "PUT", "/api/channels/whatsapp/account", {
      agentId: "agent-probe",
      selfChatMode: false,
      confirmSendAsMyNumber: true,
    });
    expect(confirmed.status).toBe(200);
    const entry = (disk0(store, WHATSAPP.accounts).accounts as Record<string, unknown>[])[0]!;
    expect(entry.selfChatMode).toBe(false);
    // The consent is the save's, never the account's: it must not reach the file.
    expect(entry.confirmSendAsMyNumber).toBeUndefined();
    expect(JSON.stringify(entry)).not.toContain("confirmSendAsMyNumber");

    // And back on again with no confirm, because self-chat is the safe direction.
    expect(
      (
        await send(app, "PUT", "/api/channels/whatsapp/account", {
          agentId: "agent-probe",
          selfChatMode: true,
        })
      ).status,
    ).toBe(200);
    expect(
      (disk0(store, WHATSAPP.accounts).accounts as Record<string, unknown>[])[0]!.selfChatMode,
    ).toBe(true);
  });

  test("a save that names no agent keeps the stored one, and a bogus mode is a 400", async () => {
    const { app, store } = setup({
      files: { [WHATSAPP.accounts]: { accounts: [WHATSAPP_ACCOUNT] } },
    });
    const response = await send(app, "PUT", "/api/channels/whatsapp/account", {
      dmPolicy: "allowlist",
      allowedUsers: [" 15550100 ", "15550199@s.whatsapp.net"],
    });
    expect(response.status).toBe(200);
    const entry = (disk0(store, WHATSAPP.accounts).accounts as Record<string, unknown>[])[0]!;
    expect(entry.agentId).toBe("agent-probe");
    expect(entry.dmPolicy).toBe("allowlist");
    expect(entry.allowedUsers).toEqual(["15550100", "15550199@s.whatsapp.net"]);
    // The keys this save did not name kept their values, in the writer's spellings.
    expect(entry.group_mode).toBe("disabled");
    expect(entry.updatedAt).not.toBe(WHATSAPP_ACCOUNT.updatedAt);
    expect(entry.createdAt).toBe(WHATSAPP_ACCOUNT.createdAt);

    for (const body of [
      { agentId: "a", dmPolicy: "yolo" },
      { agentId: "a", groupMode: "loud" },
      { agentId: "a", allowedUsers: "15550100" },
      { agentId: "a", selfChatMode: "yes" },
      { agentId: "a", enabled: "yes" },
    ]) {
      expect((await send(app, "PUT", "/api/channels/whatsapp/account", body)).status).toBe(400);
    }
  });

  test("approving a whatsapp pairing writes the route and posts no chat notice", async () => {
    const calls: string[] = [];
    const { app, disk } = setup({
      files: {
        [WHATSAPP.accounts]: { accounts: [WHATSAPP_ACCOUNT] },
        [WHATSAPP.pairing]: { pending: [WHATSAPP_PENDING], approved: [] },
        [WHATSAPP.routing]: { routes: [] },
        // A telegram account with a token, so a wrong branch would reach the Bot API.
        [TELEGRAM_ACCOUNTS_PATH]: ACCOUNTS_FIXTURE,
        [TELEGRAM_PAIRING_PATH]: { pending: [LIVE_PENDING], approved: [] },
      },
      send: (async (url: unknown) => {
        calls.push(String(url));
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch,
      bindingNames: async () => ({ agent: "Memo", conversation: "Daily log" }),
    });

    const response = await send(app, "POST", "/api/channels/whatsapp/pairings/approve", {
      code: "wa7qxm",
      agentId: "agent_home",
      conversationId: "conv_home",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      route: {
        chatId: "15550100@s.whatsapp.net",
        threadId: null,
        agentId: "agent_home",
        conversationId: "conv_home",
        enabled: true,
      },
      // There is no notice to deliver: `notifyPairingApproved` posts to the Telegram
      // Bot API with a bot token. The approval itself is the whole event.
      notified: false,
    });
    expect(calls).toEqual([]);

    const pairing = disk(WHATSAPP.pairing)! as { pending: unknown[]; approved: unknown[] };
    expect(pairing.pending).toEqual([]);
    expect(pairing.approved).toEqual([
      {
        accountId: WHATSAPP_ACCOUNT.accountId,
        senderId: "15550100@s.whatsapp.net",
        senderName: "Ada",
        approvedAt: expect.any(String),
      },
    ]);
    const routes = (disk(WHATSAPP.routing)!.routes as Record<string, unknown>[]).map((r) => r);
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({
      accountId: WHATSAPP_ACCOUNT.accountId,
      chatId: "15550100@s.whatsapp.net",
      agentId: "agent_home",
      conversationId: "conv_home",
      enabled: true,
    });

    // And telegram's own pending pairing is untouched — the codes are per channel.
    expect(disk(TELEGRAM_PAIRING_PATH)!.pending).toHaveLength(1);
  });

  test("a code that is not pending is refused as a code, not as a channel without codes", async () => {
    const { app } = setup({
      files: {
        [WHATSAPP.pairing]: { pending: [WHATSAPP_PENDING], approved: [] },
        [WHATSAPP.routing]: { routes: [] },
      },
    });
    const response = await send(app, "POST", "/api/channels/whatsapp/pairings/approve", {
      code: "NOSUCH1",
      agentId: "agent-probe",
      conversationId: "c",
    });
    expect(response.status).toBe(404);
    const text = await response.text();
    // The sentence the Slack refusal uses would tell the operator the channel has
    // no pairing at all, which is a lie about WhatsApp.
    expect(text).not.toContain("no pairing codes");
    expect(text).toMatch(/pairing/i);
  });

  test("ignoring a whatsapp pairing drops that pending and leaves the other channel's", async () => {
    const { app, disk } = setup({
      files: {
        [WHATSAPP.pairing]: { pending: [WHATSAPP_PENDING], approved: [] },
        [TELEGRAM_PAIRING_PATH]: { pending: [LIVE_PENDING], approved: [] },
      },
    });
    expect((await send(app, "DELETE", "/api/channels/whatsapp/pairings?code=WA7QXM")).status).toBe(
      200,
    );
    expect(disk(WHATSAPP.pairing)!.pending).toEqual([]);
    expect(disk(TELEGRAM_PAIRING_PATH)!.pending).toHaveLength(1);
    expect((await send(app, "DELETE", "/api/channels/whatsapp/pairings?code=NOPE")).status).toBe(
      404,
    );
  });

  test("removing a whatsapp route rewrites only whatsapp's routing.json", async () => {
    const { app, disk } = setup({
      files: {
        [WHATSAPP.routing]: {
          routes: [
            {
              accountId: WHATSAPP_ACCOUNT.accountId,
              chatId: "15550100@s.whatsapp.net",
              agentId: "a",
              conversationId: "c",
              enabled: true,
            },
          ],
        },
        [TELEGRAM_ROUTING_PATH]: ROUTING_FIXTURE,
      },
    });
    const response = await send(
      app,
      "DELETE",
      "/api/channels/whatsapp/routes?chatId=15550100%40s.whatsapp.net",
    );
    expect(response.status).toBe(200);
    expect(disk(WHATSAPP.routing)!.routes).toEqual([]);
    expect(disk(TELEGRAM_ROUTING_PATH)!.routes).toHaveLength(2);
  });
});

/** Read a file straight off the in-memory disk for the whatsapp assertions. */
function disk0(store: Map<string, string>, path: string): Record<string, unknown> {
  const text = store.get(path);
  if (text === undefined) throw new Error(`nothing was written to ${path}`);
  return JSON.parse(text) as Record<string, unknown>;
}
