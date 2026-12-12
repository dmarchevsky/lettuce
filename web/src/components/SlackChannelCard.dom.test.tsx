/**
 * The Slack block's save model, proved in a mount: its record is two tokens, the
 * agent it speaks for, the policy and the member list, so Save exists only while
 * one of those differs (rule 7 in `lettuce-ui-conventions`), and on the first save
 * it waits for what the gateway itself refuses to go without — both tokens and an
 * agent. As in the Telegram half, the fake `fetch` is the whole seam.
 */
import { afterEach, expect, test } from "bun:test";
import type { SlackAccount, SlackStatus } from "../lib/channels.ts";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, pick, settle, type } from "../test/harness.tsx";
import { SlackChannelCard } from "./SlackChannelCard.tsx";

function account(over: Partial<SlackAccount> = {}): SlackAccount {
  return {
    accountId: "app-1",
    displayName: null,
    enabled: true,
    dmPolicy: "open",
    allowedUsers: [],
    agentId: "agent-1",
    appTokenTail: "cde3",
    botTokenTail: "ghij",
    updatedAt: null,
    ...over,
  };
}

interface Fixture {
  handle: Awaited<ReturnType<typeof mount>>;
  puts: Record<string, unknown>[];
  field(label: string): HTMLElement;
  save(): HTMLButtonElement | null;
  /** The Slack chats as titled rows, or none. */
  chatRows(): string[];
}

async function setup(
  stored: SlackAccount | null = account(),
  options: { failSave?: boolean; agents?: { id: string; name: string }[] } = {},
): Promise<Fixture> {
  const status: SlackStatus = {
    configured: stored !== null,
    account: stored,
    routes: [],
    pending: [],
  };
  const puts: Record<string, unknown>[] = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { method?: string; body?: string }) => {
    if ((init?.method ?? "GET") === "PUT") {
      if (options.failSave) return new Response("no agent named that", { status: 400 });
      puts.push(JSON.parse(String(init?.body)));
      return Response.json({ account: stored ? { ...stored } : account() });
    }
    return Response.json(status);
  }) as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previousFetch;
  });

  const session = {
    ready: true,
    request: async (command: string) =>
      command === "agent_list"
        ? { agents: options.agents ?? [{ id: "agent-1", name: "Assistant" }] }
        : { conversations: [] },
  } as unknown as SessionApi;

  const handle = await mount(<SlackChannelCard session={session} />);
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
    chatRows: () =>
      handle
        .all(".menu-row-title")
        .map((el) => (el.textContent ?? "").trim())
        .filter((text) => text.length > 0),
  };
}

test("the first save waits for both tokens and an agent, and asks for nothing before them", async () => {
  const f = await setup(null);
  // Nothing typed: no press to offer on an empty form.
  expect(f.save()).toBeNull();

  await type(f.field("App token").querySelector("input") as HTMLInputElement, "xapp-1-aaa");
  await type(f.field("Bot token").querySelector("input") as HTMLInputElement, "xoxb-1-bbb");
  // Both tokens are not enough: without an agent the gateway answers no chat,
  // so the press waits rather than writing an app that says nothing.
  const save = f.save();
  expect(save?.textContent?.trim()).toBe("Save & connect");
  expect(save?.disabled).toBe(true);

  await pick(
    f.field("This app speaks for").querySelector("select") as HTMLSelectElement,
    "agent-1",
  );
  await click(f.save()!);
  await settle();
  expect(f.puts.length).toBe(1);
  expect(f.puts[0]).toEqual({
    appToken: "xapp-1-aaa",
    botToken: "xoxb-1-bbb",
    agentId: "agent-1",
    dmPolicy: "open",
    allowedUsers: [],
  });
  // Both token fields empty again: what was written is not left as a draft.
  expect(f.save()).toBeNull();
  f.handle.unmount();
});

test("the member list round-trips through commas, and only the list is written", async () => {
  const f = await setup(account({ dmPolicy: "open" }));
  await pick(f.field("Who may use it").querySelector("select") as HTMLSelectElement, "allowlist");
  const box = f.field("Member IDs").querySelector("textarea") as HTMLTextAreaElement;
  expect(box.value).toBe("");
  await type(box, " U01AB2CDE3, U09ZZ8YX7W ");
  await click(f.save()!);
  await settle();
  expect(f.puts[0]).toMatchObject({
    dmPolicy: "allowlist",
    allowedUsers: ["U01AB2CDE3", "U09ZZ8YX7W"],
    agentId: "agent-1",
  });
  // No token in the body: a policy change cannot carry one, and cannot lose one.
  expect(f.puts[0]).not.toHaveProperty("appToken");
  f.handle.unmount();
});

test("a stored member list reads back as one list, so a plain save is no draft", async () => {
  const f = await setup(account({ dmPolicy: "allowlist", allowedUsers: ["U1", "U2"] }));
  expect(f.save()).toBeNull();
  expect(f.field("Member IDs").querySelector("textarea")?.textContent).toBe("U1, U2");
  f.handle.unmount();
});

test("a refused save keeps what was typed", async () => {
  const f = await setup(null, { failSave: true });
  await type(f.field("App token").querySelector("input") as HTMLInputElement, "xapp-1-aaa");
  await type(f.field("Bot token").querySelector("input") as HTMLInputElement, "xoxb-1-bbb");
  await pick(
    f.field("This app speaks for").querySelector("select") as HTMLSelectElement,
    "agent-1",
  );
  await click(f.save()!);
  await settle();
  expect(f.puts).toEqual([]);
  expect((f.field("Bot token").querySelector("input") as HTMLInputElement).value).toBe(
    "xoxb-1-bbb",
  );
  // Still a draft, still pressable: nothing was written, nothing was forgotten.
  expect(f.save()).not.toBeNull();
  f.handle.unmount();
});

test("an agent the app no longer lists is shown as itself, labelled", async () => {
  const f = await setup(account({ agentId: "agent-gone" }), { agents: [] });
  const select = f.field("This app speaks for").querySelector("select") as HTMLSelectElement;
  expect(select.value).toBe("agent-gone");
  expect(select.options[select.selectedIndex]?.textContent).toContain("no longer an agent");
  f.handle.unmount();
});

test("a saved app with no agent says the chats are refused", async () => {
  const f = await setup(account({ agentId: null }));
  expect(f.handle.byText("every chat that finds this app is refused")).not.toBeNull();
  f.handle.unmount();
});
