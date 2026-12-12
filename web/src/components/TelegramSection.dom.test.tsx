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
