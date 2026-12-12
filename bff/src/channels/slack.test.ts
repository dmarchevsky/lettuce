/**
 * The Slack half of `routes.ts`, over an in-memory `/root/.letta` like the
 * Telegram half. Two things are under test beyond the routes themselves, because
 * they are the claims the plan made from reading upstream rather than from a
 * runtime we could run: that the entry we write is the entry upstream's own
 * writer emits (key for key, camel and snake together), and that the two verbs
 * Slack does not have — pairing approve and pairing ignore — answer 404 rather
 * than pretending.
 */

import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { registerChannelRoutes } from "./routes.ts";
import type { ChannelsIo } from "./service.ts";
import { channelPaths, createSlackAccount, SLACK_PERMISSION_MODE } from "./state.ts";

type TestEnv = { Variables: { session?: unknown } };

const SLACK = channelPaths("slack");

/**
 * Ground truth: the entry upstream's own `letta channels configure slack` wrote
 * into `accounts.json` (probed in a container at LETTA_CODE_VERSION, with
 * throwaway tokens; the run then died on the live `auth.test` lookup, after the
 * write). Key order and the camel/snake split are the writer's — `accounts.ts`
 * renames only what `SNAKE_TO_CAMEL` knows, so `botToken` stays camel and
 * `transcribe_voice` goes out snake.
 */
const UPSTREAM_WRITTEN = {
  channel: "slack",
  accountId: "d77e7ab4-0000-4000-8000-000000000001",
  enabled: true,
  mode: "socket",
  botToken: "xoxb-1-2-throwaway-secret-value",
  appToken: "xapp-1-A01-throwaway-app-token-value",
  agentId: null,
  defaultPermissionMode: "unrestricted",
  dmPolicy: "open",
  allowedUsers: [],
  createdAt: "2026-09-28T10:00:00.000Z",
  updatedAt: "2026-09-28T10:00:00.000Z",
  mention_only_channels: [],
  transcribe_voice: false,
};

const APP_TOKEN = "xapp-1-A07QK9-throwaway-app-token";
const BOT_TOKEN = "xoxb-9-9-throwaway-bot-token";

function setup(
  options: {
    files?: Record<string, unknown>;
    telegramEnabled?: boolean;
    slackEnabled?: boolean;
    ready?: boolean;
  } = {},
) {
  const store = new Map<string, string>();
  for (const [path, value] of Object.entries(options.files ?? {})) {
    // A string in the fixture is already the file's text — a corrupt one is
    // exactly that, and re-encoding it would store something nobody could write.
    store.set(path, typeof value === "string" ? value : JSON.stringify(value, null, 2));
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
      channel === "telegram" ? (options.telegramEnabled ?? true) : (options.slackEnabled ?? true),
    io,
  });
  const disk = (path: string): Record<string, unknown> | null => {
    const text = store.get(path);
    return text === undefined ? null : (JSON.parse(text) as Record<string, unknown>);
  };
  return {
    app,
    store,
    reads,
    disk,
    send: (method: string, path: string, body?: unknown) =>
      app.request(path, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
  };
}

const accountsOf = (entry: Record<string, unknown>) => ({ accounts: [entry] });

describe("the shape upstream writes", () => {
  test("what we create is that shape, key for key and in its key order", () => {
    const created = createSlackAccount({
      accountId: UPSTREAM_WRITTEN.accountId,
      appToken: UPSTREAM_WRITTEN.appToken,
      botToken: UPSTREAM_WRITTEN.botToken,
      agentId: "agent-1",
      dmPolicy: "open",
      allowedUsers: [],
      displayName: null,
      now: UPSTREAM_WRITTEN.createdAt,
    });
    // The whole claim in one line: our entry, with the one field this screen must
    // name (the agent) set to the probe's own value, is upstream's entry.
    expect({ ...created, agentId: null }).toEqual(UPSTREAM_WRITTEN);
    expect(Object.keys(created).join(",")).toEqual(Object.keys(UPSTREAM_WRITTEN).join(","));
    expect(created.mode).toBe("socket");
    expect(created.defaultPermissionMode).toBe(SLACK_PERMISSION_MODE);
  });

  test("the entry upstream wrote reads back as the summary the screen shows", async () => {
    const t = setup({ files: { [SLACK.accounts]: accountsOf(UPSTREAM_WRITTEN) } });
    const response = await t.send("GET", "/api/channels/slack");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      configured: true,
      account: {
        accountId: UPSTREAM_WRITTEN.accountId,
        displayName: null,
        enabled: true,
        dmPolicy: "open",
        allowedUsers: [],
        agentId: null,
        appTokenTail: "alue",
        botTokenTail: "alue",
        updatedAt: UPSTREAM_WRITTEN.updatedAt,
      },
      routes: [],
      pending: [],
    });
  });

  test("neither token leaves the BFF, only its last four characters", async () => {
    const t = setup({ files: { [SLACK.accounts]: accountsOf(UPSTREAM_WRITTEN) } });
    const text = await (await t.send("GET", "/api/channels/slack")).text();
    expect(text).toContain("alue");
    expect(text).not.toContain("throwaway-app-token-value");
    expect(text).not.toContain("throwaway-bot-token");
  });
});

describe("GET /api/channels/slack", () => {
  test("nothing configured, and no pairing file asked for", async () => {
    const t = setup();
    expect(await (await t.send("GET", "/api/channels/slack")).json()).toEqual({
      configured: false,
      account: null,
      routes: [],
      pending: [],
    });
    // Slack has no pairing store, so reading one would be a round trip for nothing.
    expect(t.reads).toEqual([SLACK.accounts, SLACK.routing]);
  });

  test("a channel with no token is off, in words that name the token", async () => {
    const t = setup({ slackEnabled: false });
    const response = await t.send("GET", "/api/channels/slack");
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("Slack is off: COMPOSE_PROFILES");
    expect(t.reads).toEqual([]);
  });

  test("a channel this app does not model is not this app's channel", async () => {
    const t = setup();
    for (const path of ["/api/channels/discord", "/api/channels/TELEGRAM", "/api/channels/"]) {
      expect((await t.send("GET", path)).status).toBe(404);
    }
    expect(t.reads).toEqual([]);
  });

  test("one token does not open the other channel's routes", async () => {
    const t = setup({ telegramEnabled: false, slackEnabled: true });
    expect((await t.send("GET", "/api/channels/slack")).status).toBe(200);
    expect((await t.send("GET", "/api/channels/telegram")).status).toBe(404);
  });
});

describe("PUT /api/channels/slack/account", () => {
  test("the first save needs both tokens and an agent", async () => {
    const t = setup();
    const missingAgent = await t.send("PUT", "/api/channels/slack/account", {
      appToken: APP_TOKEN,
      botToken: BOT_TOKEN,
    });
    expect(missingAgent.status).toBe(400);
    // Not a shape complaint: without an agent the gateway refuses every chat, so
    // the message says what will happen rather than what field is missing.
    expect(await missingAgent.text()).toContain("every chat it hears is refused");

    expect(
      (await t.send("PUT", "/api/channels/slack/account", { agentId: "agent-1" })).status,
    ).toBe(400);
    expect(
      (
        await t.send("PUT", "/api/channels/slack/account", {
          appToken: APP_TOKEN,
          agentId: "agent-1",
        })
      ).status,
    ).toBe(400);
    expect(t.store.size).toBe(0);

    const ok = await t.send("PUT", "/api/channels/slack/account", {
      appToken: APP_TOKEN,
      botToken: BOT_TOKEN,
      agentId: "agent-1",
    });
    expect(ok.status).toBe(200);
    const entry = (t.disk(SLACK.accounts)!.accounts as Record<string, unknown>[])[0]!;
    expect(entry.agentId).toBe("agent-1");
    expect(entry.dmPolicy).toBe("open");
    expect(entry.accountId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("the snake_case names the config adapter uses are not the file's", async () => {
    // The ticket's field list (`bot_token`, `app_token`, `dm_policy`) is the
    // adapter's, not the account record's; a body spelled that way must be
    // refused, not half-read and written as a tokenless account.
    const t = setup();
    const response = await t.send("PUT", "/api/channels/slack/account", {
      bot_token: BOT_TOKEN,
      app_token: APP_TOKEN,
      dm_policy: "open",
      agent_id: "agent-1",
    });
    expect(response.status).toBe(400);
    expect(t.store.size).toBe(0);
  });

  test("tokens that are not Slack's tokens are refused where they are typed", async () => {
    const t = setup();
    const cases = [
      { appToken: BOT_TOKEN, botToken: BOT_TOKEN, agentId: "a" },
      { appToken: APP_TOKEN, botToken: APP_TOKEN, agentId: "a" },
      { appToken: 7, botToken: BOT_TOKEN, agentId: "a" },
    ];
    for (const body of cases) {
      expect((await t.send("PUT", "/api/channels/slack/account", body)).status).toBe(400);
    }
    expect(t.store.size).toBe(0);
  });

  test("a save that names no token keeps both of them", async () => {
    const t = setup({
      files: { [SLACK.accounts]: accountsOf({ ...UPSTREAM_WRITTEN, agentId: "agent-1" }) },
    });
    const response = await t.send("PUT", "/api/channels/slack/account", {
      agentId: "agent-2",
      dmPolicy: "allowlist",
      allowedUsers: ["U01AB2CDE3", " U09ZZ8YX7W "],
    });
    expect(response.status).toBe(200);
    const entry = (t.disk(SLACK.accounts)!.accounts as Record<string, unknown>[])[0]!;
    expect(entry.appToken).toBe(UPSTREAM_WRITTEN.appToken);
    expect(entry.botToken).toBe(UPSTREAM_WRITTEN.botToken);
    expect(entry.agentId).toBe("agent-2");
    expect(entry.dmPolicy).toBe("allowlist");
    // Trimmed as typed, not re-cased: these are Slack's ids, not ours to tidy.
    expect(entry.allowedUsers).toEqual(["U01AB2CDE3", "U09ZZ8YX7W"]);
    expect(entry.enabled).toBe(true);
    expect(String(entry.updatedAt) >= UPSTREAM_WRITTEN.updatedAt).toBe(true);
    // And still exactly upstream's key set — a save must not invent fields.
    expect(Object.keys(entry).sort()).toEqual(Object.keys(UPSTREAM_WRITTEN).sort());
  });

  test("an empty token field keeps the stored one; `enabled` alone survives", async () => {
    const t = setup({
      files: { [SLACK.accounts]: accountsOf({ ...UPSTREAM_WRITTEN, agentId: "agent-1" }) },
    });
    const off = await t.send("PUT", "/api/channels/slack/account", {
      appToken: "",
      botToken: "",
      enabled: false,
      agentId: "agent-1",
    });
    expect(off.status).toBe(200);
    const entry = (t.disk(SLACK.accounts)!.accounts as Record<string, unknown>[])[0]!;
    expect(entry.enabled).toBe(false);
    expect(entry.botToken).toBe(UPSTREAM_WRITTEN.botToken);
  });

  test("`pairing` is refused: Slack has no pairing to offer", async () => {
    const t = setup({
      files: { [SLACK.accounts]: accountsOf({ ...UPSTREAM_WRITTEN, agentId: "agent-1" }) },
    });
    const response = await t.send("PUT", "/api/channels/slack/account", {
      agentId: "agent-1",
      dmPolicy: "pairing",
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Slack has no pairing");
  });

  test("a save to slack leaves telegram's files alone", async () => {
    const telegramAccounts = accountsOf({
      channel: "telegram",
      accountId: "tg",
      token: "123456789:AAExampleTokenValue-abcdefghij",
    });
    const t = setup({
      files: {
        [channelPaths("telegram").accounts]: telegramAccounts,
        [channelPaths("telegram").routing]: { routes: [] },
      },
    });
    const before = t.store.get(channelPaths("telegram").accounts);
    await t.send("PUT", "/api/channels/slack/account", {
      appToken: APP_TOKEN,
      botToken: BOT_TOKEN,
      agentId: "agent-1",
    });
    expect(t.store.get(channelPaths("telegram").accounts)).toBe(before);
  });
});

describe("a slack state file that is present but unreadable", () => {
  test("a save is refused outright; a read still answers an empty store", async () => {
    // Lenient to read, strict to write: a torn file reads as nothing, and that is
    // exactly why nothing may be written over it — the file may hold an account
    // the parse lost, and the state root is not something this app may recreate.
    const t = setup({ files: { [SLACK.accounts]: '{ "accounts": [\n  broken' } });
    expect(await (await t.send("GET", "/api/channels/slack")).json()).toEqual({
      configured: false,
      account: null,
      routes: [],
      pending: [],
    });
    const response = await t.send("PUT", "/api/channels/slack/account", {
      appToken: APP_TOKEN,
      botToken: BOT_TOKEN,
      agentId: "agent-1",
    });
    expect(response.status).toBe(502);
    // Straight off the store, not through `disk`: the file is the point, and it is
    // not parseable — that is what the save refused to write over.
    expect(t.store.get(SLACK.accounts)).toBe('{ "accounts": [\n  broken');
  });
});

describe("the verbs slack does not have", () => {
  const body = { code: "K7QX2M", agentId: "a", conversationId: "c" };

  test("approving a pairing answers 404 and writes nothing", async () => {
    const t = setup({ files: { [SLACK.pairing]: { pending: [body], approved: [] } } });
    const response = await t.send("POST", "/api/channels/slack/pairings/approve", body);
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("Slack has no pairing codes");
    // Nothing was touched — not the pairing file it never reads, not the store.
    expect(t.store.size).toBe(1);
  });

  test("ignoring a pairing answers 404", async () => {
    const t = setup();
    expect((await t.send("DELETE", "/api/channels/slack/pairings?code=K7QX2M")).status).toBe(404);
  });
});

describe("DELETE /api/channels/slack/routes", () => {
  const route = (chatId: string) => ({
    accountId: UPSTREAM_WRITTEN.accountId,
    chatId,
    chatType: chatId.startsWith("D") ? "direct" : "channel",
    threadId: null,
    agentId: "agent-1",
    conversationId: "conv-1",
    enabled: true,
    outboundEnabled: true,
    createdAt: "2026-09-28T10:00:00.000Z",
  });

  test("unbinding a chat rewrites slack's routing.json only", async () => {
    const t = setup({
      files: {
        [SLACK.routing]: { routes: [route("D01H9KQ2L7"), route("C02M7RT41B")] },
        [channelPaths("telegram").routing]: { routes: [route("555111")] },
      },
    });
    const response = await t.send("DELETE", "/api/channels/slack/routes?chatId=D01H9KQ2L7");
    expect(response.status).toBe(200);
    const kept = (t.disk(SLACK.routing)!.routes as Record<string, unknown>[]).map((r) => r.chatId);
    expect(kept).toEqual(["C02M7RT41B"]);
    expect(
      (t.disk(channelPaths("telegram").routing)!.routes as Record<string, unknown>[]).map(
        (r) => r.chatId,
      ),
    ).toEqual(["555111"]);
  });

  test("a chat with no route is a 404, and a missing chatId a 400", async () => {
    const t = setup({ files: { [SLACK.routing]: { routes: [route("D01H9KQ2L7")] } } });
    expect((await t.send("DELETE", "/api/channels/slack/routes?chatId=Dnope")).status).toBe(404);
    expect((await t.send("DELETE", "/api/channels/slack/routes")).status).toBe(400);
  });

  test("a thread is a row of its own: naming it unbinds that conversation alone", async () => {
    // Upstream keys a slack route by (account, chat, thread), so one channel can
    // hold several conversations under one chat id. A list that folded them into
    // one row would promise a Remove that silently cut the others off.
    const thread = (chatId: string, threadId: string, conversationId: string) => ({
      ...route(chatId),
      threadId,
      conversationId,
    });
    const t = setup({
      files: {
        [SLACK.routing]: {
          routes: [
            route("C02M7RT41B"),
            thread("C02M7RT41B", "1758300000.000100", "conv-thread"),
            thread("C02M7RT41B", "1758399999.000200", "conv-other-thread"),
          ],
        },
      },
    });

    const listed = (await (await t.send("GET", "/api/channels/slack")).json()) as {
      routes: { chatId: string; threadId: string | null }[];
    };
    expect(listed.routes.map((r) => r.threadId)).toEqual([
      null,
      "1758300000.000100",
      "1758399999.000200",
    ]);

    expect(
      (
        await t.send(
          "DELETE",
          "/api/channels/slack/routes?chatId=C02M7RT41B&threadId=1758300000.000100",
        )
      ).status,
    ).toBe(200);
    expect(
      (t.disk(SLACK.routing)!.routes as Record<string, unknown>[]).map((r) => r.threadId),
    ).toEqual([null, "1758399999.000200"]);

    // No thread named is the chat as a whole: what is left of it goes too.
    await t.send("DELETE", "/api/channels/slack/routes?chatId=C02M7RT41B");
    expect(t.disk(SLACK.routing)!.routes).toEqual([]);
  });
});
