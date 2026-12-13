/**
 * The Slack block's save model, proved in a mount: its record is two tokens, the
 * agent it speaks for, the policy and the member list, so Save exists only while
 * one of those differs (rule 7 in `lettuce-ui-conventions`), and on the first save
 * it waits for what the gateway itself refuses to go without — both tokens and an
 * agent. As in the Telegram half, the fake `fetch` is the whole seam.
 */
import { afterEach, expect, test } from "bun:test";
import type { SlackAccount, SlackStatus, TelegramRoute } from "../lib/channels.ts";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, pick, settle, type } from "../test/harness.tsx";
import { SlackSection } from "./SlackSection.tsx";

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
  /** The unbind calls, as the URLs they went to. */
  deletes: string[];
  field(label: string): HTMLElement;
  save(): HTMLButtonElement | null;
  /** The Slack chats as titled rows, or none. */
  chatRows(): string[];
}

async function setup(
  stored: SlackAccount | null = account(),
  options: {
    failSave?: boolean;
    agents?: { id: string; name: string }[];
    routes?: TelegramRoute[];
  } = {},
): Promise<Fixture> {
  const status: SlackStatus = {
    configured: stored !== null,
    account: stored,
    routes: options.routes ?? [],
    pending: [],
  };
  const puts: Record<string, unknown>[] = [];
  const deletes: string[] = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init?: { method?: string; body?: string }) => {
    if ((init?.method ?? "GET") === "DELETE") deletes.push(String(url));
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

  const handle = await mount(<SlackSection session={session} />);
  await settle();

  return {
    handle,
    puts,
    deletes,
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
        // The divided object rows the Chats group is built from: one `li` each, and
        // the row's own first line is what names the chat and its thread.
        .all(".list li .row.static strong")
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

test("one channel, two threads: two rows, and Remove unbinds the row it sits on", async () => {
  // Upstream keys a route by chat *and* thread, so a channel that mentioned the
  // app twice is two conversations under one chat id. Folding them into one row
  // would make Remove cut off a chat the operator only meant to tidy.
  const thread = (threadId: string | null, conversationId: string): TelegramRoute => ({
    chatId: "C02M7RT41B",
    threadId,
    agentId: "agent-1",
    conversationId,
    enabled: true,
  });
  const f = await setup(account(), {
    routes: [thread(null, "conv-channel"), thread("1758460000.000100", "conv-thread")],
  });
  expect(f.chatRows().length).toBe(2);
  // The row says which thread it is, in the id the route is actually keyed by —
  // a shortened one would collide between two threads of one second.
  expect(f.chatRows()[1]).toContain("thread 1758460000.000100");

  const remove = f.handle.all("button").filter((el) => (el.textContent ?? "") === "Remove");
  // The plain row goes first, and names no thread: an empty thread would arrive as
  // `threadId=` and match nothing, so "this chat" has to be said by silence.
  await click(remove[0] as HTMLButtonElement);
  await settle();
  expect(f.deletes[0]).not.toContain("threadId");
  expect(f.deletes[0]).toContain("chatId=C02M7RT41B");

  await click(remove[1] as HTMLButtonElement);
  await settle();
  expect(f.deletes.length).toBe(2);
  expect(f.deletes[1]).toContain("chatId=C02M7RT41B");
  expect(f.deletes[1]).toContain("threadId=1758460000.000100");
  f.handle.unmount();
});

test("the block is the released group grammar: named groups, its report in a status line", async () => {
  const f = await setup(account(), {
    routes: [
      {
        chatId: "D04H2KLMN9",
        threadId: null,
        agentId: "agent-1",
        conversationId: "conv-1",
        enabled: true,
      },
    ],
  });
  const titles = f.handle
    .all(".pane-section-title")
    .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").replace(/\d+$/, "").trim());
  expect(titles).toEqual(["App settings", "Chats"]);
  // The tails line is what the block reports, so it is the status line and not prose.
  const line = f.handle.find(".pane-status");
  expect(line?.textContent ?? "").toContain("Running with app token ••••cde3");
  expect(line?.getAttribute("role")).toBe("status");
  // And no Settings section carries the old heading any more.
  expect(f.handle.find(".section-note")).toBeNull();
  // The pane is titled with the channel, so its opening group — the switch and the
  // copy above it — carries no title of its own, and the section closes with the one
  // sentence about what a save writes and which token offers the section at all.
  const opener = f.handle.all(".pane-section")[0] as HTMLElement;
  expect(opener.querySelector(".pane-section-title")).toBeNull();
  const tail = f.handle.all(".section-copy").at(-1) as HTMLElement | undefined;
  expect(tail?.textContent).toContain("offered only when the slack compose token is on");
  f.handle.unmount();
});

test("a configured app with no chats says what makes one, for which agent", async () => {
  const f = await setup(account());
  // The tails line above names the agent too, so assert on the note's own element.
  const note = f.handle.all("p").find((el) => el.textContent?.includes("No chats yet."));
  expect(note?.textContent ?? "").toContain("with Assistant and shows up here");
  f.handle.unmount();
});

test("an app with no agent bound invites nobody to message it", async () => {
  // The refusal owns this state: an invitation under it would contradict it.
  const f = await setup(account({ agentId: null }));
  expect(f.handle.byText("No chats yet.")).toBeNull();
  f.handle.unmount();
});

test("a switched-off app does not invite a message either", async () => {
  const f = await setup(account({ enabled: false }));
  expect(f.handle.byText("No chats yet.")).toBeNull();
  f.handle.unmount();
});

test("a stored agent id that is gone is named as gone, not as an agent", async () => {
  const f = await setup(account({ agentId: "agent-gone" }));
  expect(f.handle.byText("No chats yet.")).not.toBeNull();
  expect(f.handle.byText("agent-gone (no longer an agent)")).not.toBeNull();
  f.handle.unmount();
});

test("a saved app with no agent says the chats are refused", async () => {
  const f = await setup(account({ agentId: null }));
  expect(f.handle.byText("every chat that finds this app is refused")).not.toBeNull();
  f.handle.unmount();
});

test("an app the switch has turned off is reported as saved, not running", async () => {
  // Same rule as Telegram's: the line above the groups reports what is stored, and
  // when the switch is off it says so rather than claiming the app is running.
  const off = await setup(account({ enabled: false }));
  const line = off.handle.find(".pane-status");
  expect(line?.textContent).toContain("Saved with app token ••••cde3");
  expect(line?.textContent).not.toContain("Running with");
  expect(line?.textContent).toContain("nothing is listening");
  off.handle.unmount();
});
