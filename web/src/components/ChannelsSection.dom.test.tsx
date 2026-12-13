/**
 * Settings → Channels: which blocks a deployment gets. The compose tokens decide
 * it — both, either, or (in this section's own absence) neither — and the section
 * says the absent channel's name rather than leaving the operator to hunt for a
 * bot that was never offered. Rendered claims, because the flags arrive from
 * `/api/status` and no type can show them off.
 */
import { afterEach, expect, test } from "bun:test";
import type { SlackStatus, TelegramStatus } from "../lib/channels.ts";
import type { FeatureFlags } from "../lib/features.ts";
import type { SessionApi } from "../state/use-session.ts";
import { mount, settle } from "../test/harness.tsx";
import { ChannelsSection } from "./ChannelsSection.tsx";

const ALL_ON: FeatureFlags = {
  web: true,
  google: true,
  codex: true,
  claude: true,
  pi: true,
  images: true,
  telegram: true,
  slack: true,
};

async function setup(flags: Partial<FeatureFlags>) {
  const telegram: TelegramStatus = {
    configured: true,
    account: {
      accountId: "bot-1",
      displayName: null,
      enabled: true,
      dmPolicy: "pairing",
      groupMode: "mentions",
      tokenTail: "8f2a",
      updatedAt: null,
    },
    routes: [],
    pending: [],
  };
  const slack: SlackStatus = {
    configured: false,
    account: null,
    routes: [],
    pending: [],
  };
  const seen: string[] = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (url: unknown) => {
    const path = String(url);
    seen.push(path);
    return Response.json(path.includes("slack") ? slack : telegram);
  }) as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previousFetch;
  });

  const session = { ready: true, request: async () => ({}) } as unknown as SessionApi;
  const handle = await mount(
    <ChannelsSection session={session} features={{ ...ALL_ON, ...flags }} />,
  );
  await settle();
  return { handle, seen };
}

test("both tokens, both blocks", async () => {
  const { handle, seen } = await setup({});
  // Telegram's own question and Slack's own question, in one screen.
  expect(handle.byText("Who may start a chat")).not.toBeNull();
  expect(handle.byText("This app speaks for")).not.toBeNull();
  expect(handle.byText("Telegram")).not.toBeNull();
  expect(handle.byText("Slack")).not.toBeNull();
  expect(seen).toContain("/api/channels/telegram");
  expect(seen).toContain("/api/channels/slack");
  handle.unmount();
});

test("the slack token alone, and the reason Telegram is not there", async () => {
  const { handle, seen } = await setup({ telegram: false });
  expect(handle.byText("This app speaks for")).not.toBeNull();
  expect(handle.byText("Who may start a chat")).toBeNull();
  expect(handle.byText("Telegram is not offered here:")).not.toBeNull();
  // The off channel is not even asked after: no request, nothing to hide.
  expect(seen).not.toContain("/api/channels/telegram");
  handle.unmount();
});

test("the telegram token alone keeps the pairing question and drops the slack block", async () => {
  const { handle, seen } = await setup({ slack: false });
  expect(handle.byText("Who may start a chat")).not.toBeNull();
  expect(handle.byText("This app speaks for")).toBeNull();
  expect(handle.byText("Slack is not offered here:")).not.toBeNull();
  expect(seen).not.toContain("/api/channels/slack");
  handle.unmount();
});

test("each block says which channel its groups belong to", async () => {
  // In one shared pane a group called "Chats" answers to nobody, so each block's
  // group words carry the channel word: the same grammar, named twice.
  const { handle } = await setup({});
  const titles = handle
    .all(".pane-section-title")
    .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim());
  expect(titles).toContain("Telegram");
  expect(titles).toContain("Slack");
  // And neither block reaches for the heading the sections gave up.
  expect(handle.find(".section-note")).toBeNull();
  handle.unmount();
});

test("no token names no block", async () => {
  const { handle, seen } = await setup({ telegram: false, slack: false });
  expect(handle.byText("This app speaks for")).toBeNull();
  expect(handle.byText("Who may start a chat")).toBeNull();
  expect(seen).toEqual([]);
  handle.unmount();
});
