/**
 * The save model of the Telegram section, proved in a mount: its record is the bot token
 * plus the DM policy, so the Save exists only while one of those differs from what the
 * server holds (rule 7 in `lettuce-ui-conventions`), and the pairing and route verbs keep
 * answering a press whatever the draft does.
 *
 * Telegram shipped with neither half — its Save was live on a pristine section, so a press
 * wrote the policy back for nothing and there was no sign of what had or had not been kept.
 * The fake `fetch` is the whole seam: one status route read, one account route written.
 */
import { afterEach, expect, test } from "bun:test";
import type { TelegramAccount, TelegramStatus } from "../lib/channels.ts";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, pick, settle, type } from "../test/harness.tsx";
import { TelegramSection } from "./TelegramSection.tsx";

function account(over: Partial<TelegramAccount> = {}): TelegramAccount {
  return {
    accountId: "bot-1",
    displayName: "Lettuce",
    enabled: true,
    dmPolicy: "pairing",
    groupMode: "mentions",
    tokenTail: "8f2a",
    updatedAt: null,
    ...over,
  };
}

interface Fixture {
  handle: Awaited<ReturnType<typeof mount>>;
  /** Every account body the section has PUT, in order. */
  puts: Record<string, unknown>[];
  /** The "Replace bot token" / "Who may start a chat" fields, by their labels. */
  field(label: string): HTMLElement;
  /** The section's one Save, whichever label the recordless form gives it. */
  save(): HTMLButtonElement | null;
  marker(): string;
}

async function setup(stored: TelegramAccount | null = account()): Promise<Fixture> {
  const status: TelegramStatus = {
    configured: true,
    account: stored,
    routes: [],
    pending: [],
  };
  const puts: Record<string, unknown>[] = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { method?: string; body?: string }) => {
    if ((init?.method ?? "GET") === "PUT") {
      puts.push(JSON.parse(String(init?.body)));
      return Response.json({ account: { ...account(), dmPolicy: "allowlist" } });
    }
    return Response.json(status);
  }) as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previousFetch;
  });

  // The section lists agents and conversations from the app-server for its pairing
  // picks; this mount is about the account record, so the session answers nothing.
  const session = {
    ready: true,
    request: async () => ({}),
  } as unknown as SessionApi;

  const handle = await mount(<TelegramSection session={session} />);
  await settle();

  return {
    handle,
    puts,
    field: (label) =>
      handle.all("label.field").find((el) => (el.textContent ?? "").startsWith(label)) ??
      (() => {
        throw new Error(`no field labelled ${label}`);
      })(),
    save: () =>
      (handle.all("button").find((el) => (el.textContent ?? "").trim().startsWith("Save")) ??
        null) as HTMLButtonElement | null,
    marker: () => handle.byText("Unsaved changes")?.textContent?.trim() ?? "",
  };
}

test("the Save appears only when the token or the policy differs", async () => {
  const f = await setup();

  // Nothing typed, the policy as loaded: no Save, so nothing can be pressed.
  expect(f.save()).toBeNull();
  expect(f.marker()).toBe("");

  // The policy is part of the record: switching it alone is a draft.
  const select = () => f.field("Who may start a chat").querySelector("select") as HTMLSelectElement;
  await pick(select(), "allowlist");
  expect(f.save()?.textContent?.trim()).toBe("Save");
  expect(f.marker()).toBe("Unsaved changes");

  // …and a typed token is one too, on its own.
  await pick(select(), "pairing");
  expect(f.save()).toBeNull();
  await type(f.field("Replace bot token").querySelector("input") as HTMLInputElement, "123:AB");
  expect(f.save()).not.toBeNull();
  f.handle.unmount();
});

test("the draft is what Save writes, and nothing before it", async () => {
  const f = await setup();
  const select = f.field("Who may start a chat").querySelector("select") as HTMLSelectElement;
  await pick(select, "allowlist");
  // The draft lives only in the page: an edit that never pressed Save wrote nothing.
  expect(f.puts).toEqual([]);
  await click(f.save()!);
  await settle();
  expect(f.puts.length).toBe(1);
  expect(f.puts[0]).toMatchObject({ dmPolicy: "allowlist" });
  f.handle.unmount();
});

test("with no account yet the Save waits for a token, and says so", async () => {
  const f = await setup(null);
  // Nothing typed: no "Save & connect" to press on an empty form.
  expect(f.save()).toBeNull();
  await type(f.field("Bot token").querySelector("input") as HTMLInputElement, "123:AB");
  expect(f.save()?.textContent?.trim()).toBe("Save & connect");
  await click(f.save()!);
  await settle();
  expect(f.puts[0]).toMatchObject({ token: "123:AB" });
  // The token field empties with the write, so the section is clean again at once.
  expect(f.save()).toBeNull();
  f.handle.unmount();
});

/**
 * The groups the section is made of, and the line it reports: the bot token it is
 * running with used to be a `p.small pad` sentence sandwiched between the switch and
 * the token field, which read as more prose than answer.
 */
test("the running token is the status line", async () => {
  const status: TelegramStatus = {
    configured: true,
    account: account(),
    routes: [
      {
        chatId: "55123",
        threadId: null,
        agentId: "agent-1",
        conversationId: "conv-1",
        enabled: true,
      },
    ],
    pending: [
      { code: "K7QF", senderId: "u-1", senderName: "Dima", chatId: "55123", expiresAt: null },
    ],
  };
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json(status)) as unknown as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previousFetch;
  });
  const session = { ready: true, request: async () => ({}) } as unknown as SessionApi;

  const handle = await mount(<TelegramSection session={session} />);
  await settle();

  const line = handle.find(".pane-status");
  expect(line?.textContent).toContain("Running with bot token ••••8f2a");
  expect(line?.getAttribute("role")).toBe("status");
  // It is the section's only report, and it sits above the groups it reports on.
  expect(handle.all(".pane-status")).toEqual([line as HTMLElement]);
  const flow = handle.all(".pane-status, .pane-section");
  expect(flow.indexOf(line as HTMLElement)).toBe(0);
  expect(line?.parentElement).toBe(handle.el);

  // Three named groups, each list titled with its own count, and nothing headed the
  // old way anywhere in the section. The pane is titled `Telegram`, so the opening
  // group — the switch and what the bot is running with — carries no title of its own.
  const titles = handle.all(".pane-section-title").map((el) => {
    const count = el.querySelector(".count")?.textContent ?? "";
    return (el.textContent ?? "").replace(count, "").trim();
  });
  expect(titles).toEqual(["Bot settings", "Pending pairings", "Chats"]);
  expect(handle.all(".section-note").length).toBe(0);
  expect(handle.all(".muted.small.pad").length).toBe(0);
  const counts = handle.all(".pane-section-title .count").map((el) => ({
    group: (el.closest(".pane-section-title")?.textContent ?? "").replace("1", "").trim(),
    count: el.textContent,
  }));
  expect(counts).toEqual([
    { group: "Pending pairings", count: "1" },
    { group: "Chats", count: "1" },
  ]);

  // The pane is titled `Telegram`, so the opening group has no title of its own and the
  // section closes with the sentence about what a save writes and which token offers it.
  const opener = handle.all(".pane-section")[0] as HTMLElement;
  expect(opener.querySelector(".pane-section-title")).toBeNull();
  const tail = handle.all(".section-copy").at(-1) as HTMLElement | undefined;
  expect(tail?.textContent).toContain("offered only when the telegram compose token is on");

  handle.unmount();
});

test("the channel prose names an agent only when the account has one", async () => {
  // A bot paired from this screen has no display name — the save writes a token and a
  // policy and nothing else — so the sentence about the bound agent must not be said.
  const nameless = await setup(account({ displayName: null }));
  const channel = nameless.handle.all(".pane-section")[0] as HTMLElement;
  const copy = (channel.querySelector(".section-copy")?.textContent ?? "").trim();
  expect(copy.endsWith("notifications included.")).toBe(true);
  expect(copy).not.toContain("One bot");
  nameless.handle.unmount();

  // With a name, the sentence is said, and names the agent.
  const named = await setup(account({ displayName: "Lettuce" }));
  const namedChannel = named.handle.all(".pane-section")[0] as HTMLElement;
  const namedCopy = (namedChannel.querySelector(".section-copy")?.textContent ?? "").trim();
  expect(namedCopy).toContain("One bot, Lettuce.");
  named.handle.unmount();
});

test("a bot the switch has turned off is reported as saved, not running", async () => {
  // The report above the groups and the switch inside them cannot disagree: with the
  // bot off the line says what is stored and says plainly that nothing is listening.
  const off = await setup(account({ enabled: false }));
  const line = off.handle.find(".pane-status");
  expect(line?.textContent).toContain("Saved with bot token ••••8f2a");
  expect(line?.textContent).not.toContain("Running with");
  expect(line?.textContent).toContain("nothing is listening");
  off.handle.unmount();
});
