/**
 * The WhatsApp block's save model, proved in a mount. Its record is the agent it
 * speaks for, how it sends, who may talk to it and which groups answer, so the two
 * things that must never slip are the ones tested first: a save without an agent
 * (which upstream would answer every chat "not connected" for), and the mode that
 * answers as the operator's own number, which the BFF refuses unless the same body
 * carries the confirm. As in the Slack half, the fake `fetch` is the whole seam.
 */
import { afterEach, expect, test } from "bun:test";
import type {
  TelegramPending,
  TelegramRoute,
  WhatsAppAccount,
  WhatsAppStatus,
} from "../lib/channels.ts";
import { globalSectionInfo } from "../lib/settings-sections.ts";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, pick, settle, type } from "../test/harness.tsx";
import { WhatsAppSection } from "./WhatsAppSection.tsx";

function account(over: Partial<WhatsAppAccount> = {}): WhatsAppAccount {
  return {
    accountId: "wa-account-1",
    enabled: true,
    dmPolicy: "pairing",
    allowedUsers: [],
    agentId: "agent-1",
    selfChatMode: true,
    groupMode: "disabled",
    updatedAt: null,
    ...over,
  };
}

interface Fixture {
  handle: Awaited<ReturnType<typeof mount>>;
  puts: Record<string, unknown>[];
  deletes: string[];
  field(label: string): HTMLElement;
  select(label: string): HTMLSelectElement;
  save(): HTMLButtonElement | null;
  /** The confirm row the send-as-your-number mode asks for, or none. */
  confirm(): HTMLElement | null;
  statusLine(): string;
  sectionTitles(): string[];
}

async function setup(
  stored: WhatsAppAccount | null = account(),
  options: {
    agents?: { id: string; name: string }[];
    routes?: TelegramRoute[];
    pending?: TelegramPending[];
    linked?: boolean;
    meId?: string | null;
    linkReason?: "unpaired" | "no-mount";
  } = {},
): Promise<Fixture> {
  const status: WhatsAppStatus = {
    configured: stored !== null,
    account: stored,
    routes: options.routes ?? [],
    pending: options.pending ?? [],
    linked: options.linked ?? false,
    meId: options.meId ?? null,
    linkReason: options.linkReason ?? (options.linked ? undefined : "unpaired"),
  };
  const puts: Record<string, unknown>[] = [];
  const deletes: string[] = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init?: { method?: string; body?: string }) => {
    if ((init?.method ?? "GET") === "DELETE") deletes.push(String(url));
    if ((init?.method ?? "GET") === "PUT") {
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

  const handle = await mount(<WhatsAppSection session={session} />);
  await settle();

  const fieldSelect = (label: string): HTMLSelectElement => {
    const el = handle.all("label.field").find((node) => (node.textContent ?? "").startsWith(label));
    const select = el?.querySelector("select");
    if (!select) throw new Error(`no select labelled ${label}`);
    return select as HTMLSelectElement;
  };

  return {
    handle,
    puts,
    deletes,
    field: (label) =>
      handle.all("label.field").find((el) => (el.textContent ?? "").startsWith(label)) ??
      (() => {
        throw new Error(`no field labelled ${label}`);
      })(),
    select: fieldSelect,
    save: () =>
      (handle.all("button").find((el) => (el.textContent ?? "").trim().startsWith("Save")) ??
        null) as HTMLButtonElement | null,
    confirm: () =>
      handle
        .all("button.menu-row")
        .find((el) => (el.textContent ?? "").includes("Replies leave as messages I sent")) ?? null,
    statusLine: () => (handle.find(".pane-status")?.textContent ?? "").replace(/\s+/g, " "),
    sectionTitles: () =>
      handle
        .all(".pane-section-title")
        .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").replace(/\d+$/, "").trim()),
  };
}

test("a save is refused until an agent is chosen", async () => {
  // Upstream answers every chat "This WhatsApp account isn't connected to an agent",
  // so a save that could only make a mute account is no press at all.
  const f = await setup(null);
  const connect = f.save();
  expect(connect?.textContent?.trim()).toBe("Save & connect");
  expect(connect?.disabled).toBe(true);

  await click(connect as HTMLButtonElement);
  await settle();
  expect(f.puts).toEqual([]);

  await pick(f.select("This account speaks for"), "agent-1");
  await click(f.save() as HTMLButtonElement);
  await settle();
  expect(f.puts.length).toBe(1);
  expect(f.puts[0]).toMatchObject({ agentId: "agent-1", selfChatMode: true, dmPolicy: "pairing" });
  // The conservative default needs no consent: only the other mode carries one.
  expect(f.puts[0]).not.toHaveProperty("confirmSendAsMyNumber");
  f.handle.unmount();
});

test("turning self-chat off needs the confirm first", async () => {
  const f = await setup(account());
  // Nothing changed yet, so there is no press to offer at all.
  expect(f.save()).toBeNull();

  await pick(f.select("How it sends"), "asme");
  const save = f.save();
  expect(save?.textContent?.trim()).toBe("Save");
  // The mode alone is refused: the BFF rejects the pair apart, and the screen
  // agrees with it instead of learning the difference over the network.
  expect(save?.disabled).toBe(true);
  expect(f.confirm()).not.toBeNull();

  await click(f.save() as HTMLButtonElement);
  await settle();
  expect(f.puts).toEqual([]);

  await click(f.confirm() as HTMLElement);
  await settle();
  expect(f.save()?.disabled).toBe(false);
  await click(f.save() as HTMLButtonElement);
  await settle();
  expect(f.puts.length).toBe(1);
  // The consent travels in the same body as the switch it permits.
  expect(f.puts[0]).toMatchObject({ selfChatMode: false, confirmSendAsMyNumber: true });
  f.handle.unmount();
});

test("the confirm goes back with the mode it guards", async () => {
  const f = await setup(account());
  await pick(f.select("How it sends"), "asme");
  await click(f.confirm() as HTMLElement);
  await settle();
  expect(f.save()?.disabled).toBe(false);
  // Changing your mind is not consent carried over: back to Message Yourself and the
  // press needs nothing, and going to the dangerous mode again needs it again.
  await pick(f.select("How it sends"), "self");
  await settle();
  expect(f.confirm()).toBeNull();
  await pick(f.select("How it sends"), "asme");
  await settle();
  expect(f.save()?.disabled).toBe(true);
  f.handle.unmount();
});

test("a linked account names the id it is linked as", async () => {
  const f = await setup(account(), { linked: true, meId: "15550100@s.whatsapp.net" });
  const line = f.statusLine();
  expect(line).toContain("Linked on this machine as +15550100");
  // It is a file read, not a socket, so the pane never claims a live connection.
  expect(line).not.toMatch(/connected/i);
  // Nothing left to link, so the QR instructions are gone with the question — and so
  // is the group they lived in. A heading over an empty section is worse than nothing.
  expect(f.handle.find("pre.tool-args")).toBeNull();
  expect(f.sectionTitles()).toEqual(["Pending pairings", "Chats", "Connection settings"]);
  f.handle.unmount();
});

test("an unlinked account gives the command, and a missing mount does not", async () => {
  const unpaired = await setup(account());
  const plate = unpaired.handle.find("pre.tool-args");
  expect(plate?.textContent).toBe("docker compose -f docker/compose.yml logs -f channel-gateway");
  expect(unpaired.handle.byText("every 20 seconds")).not.toBeNull();
  unpaired.handle.unmount();

  // The other "not linked" is compose's fault, and scanning fixes neither part of it.
  const noMount = await setup(account(), { linkReason: "no-mount" });
  expect(noMount.handle.find("pre.tool-args")).toBeNull();
  expect(noMount.statusLine()).toContain("cannot see the WhatsApp session directory");
  noMount.handle.unmount();
});

test("the pane is titled for the channel, not the group", async () => {
  // The rail row carries the channel's name, so the pane's own groups must not.
  expect(globalSectionInfo("whatsapp")).toMatchObject({ label: "WhatsApp", short: "WhatsApp" });
  const f = await setup(account(), {
    routes: [
      {
        chatId: "15550100@s.whatsapp.net",
        threadId: null,
        agentId: "agent-1",
        conversationId: "conv-1",
        enabled: true,
      },
    ],
  });
  expect(f.sectionTitles()).toEqual([
    "Linked device",
    "Connection settings",
    "Pending pairings",
    "Chats",
  ]);
  expect(f.sectionTitles().some((title) => title.includes("WhatsApp"))).toBe(false);
  const tail = f.handle.all(".section-copy").at(-1) as HTMLElement | undefined;
  expect(tail?.textContent).toContain("offered only when the whatsapp compose token is on");
  f.handle.unmount();
});

test("a chat that is the operator's own says so, and Remove names the chat it unbinds", async () => {
  const f = await setup(account(), {
    linked: true,
    meId: "15550100@s.whatsapp.net",
    routes: [
      {
        chatId: "15550100@s.whatsapp.net",
        threadId: null,
        agentId: "agent-1",
        conversationId: "conv-1",
        enabled: true,
      },
    ],
  });
  const row = f.handle.find(".list li .row.static strong");
  expect(row?.textContent).toContain("15550100 · Message Yourself");
  const remove = f.handle.all("button").find((el) => (el.textContent ?? "") === "Remove");
  await click(remove as HTMLButtonElement);
  await settle();
  expect(f.deletes[0]).toContain("/api/channels/whatsapp/routes");
  expect(f.deletes[0]).toContain("chatId=15550100%40s.whatsapp.net");
  f.handle.unmount();
});

test("a linked identity with a device suffix still reads as a number", async () => {
  // Upstream strips the `:12` a multi-device account carries (`whatsapp/jid.ts
  // stripDeviceSuffix`, applied to `sock.user.id`), so the number on screen must strip
  // it too — twice over, because the self-chat tag is a comparison against this same
  // rendering and a leaked suffix would silently drop it from the operator's own row.
  const f = await setup(account(), {
    linked: true,
    meId: "15550100:12@s.whatsapp.net",
    routes: [
      {
        chatId: "15550100@s.whatsapp.net",
        threadId: null,
        agentId: "agent-1",
        conversationId: "conv-1",
        enabled: true,
      },
    ],
  });
  expect(f.statusLine()).toContain("Linked on this machine as +15550100 ");
  expect(f.handle.find(".list li .row.static strong")?.textContent).toBe(
    "+15550100 · Message Yourself",
  );
  f.handle.unmount();
});

test("a stored agent id the list no longer has is named as itself, not cleared", async () => {
  const f = await setup(account({ agentId: "agent-gone" }), { agents: [] });
  const select = f.field("This account speaks for").querySelector("select") as HTMLSelectElement;
  expect(select.value).toBe("agent-gone");
  expect(select.options[select.selectedIndex]?.textContent).toContain("no longer an agent");
  f.handle.unmount();
});

test("a number list appears only under the policy that reads it", async () => {
  const f = await setup(account({ dmPolicy: "pairing" }));
  expect(
    f.handle.all("label.field").some((el) => (el.textContent ?? "").startsWith("Numbers")),
  ).toBe(false);
  await pick(f.select("Who may talk to it"), "allowlist");
  const box = f.field("Numbers").querySelector("textarea") as HTMLTextAreaElement;
  await type(box, "15550100, 15550199@s.whatsapp.net");
  await click(f.save() as HTMLButtonElement);
  await settle();
  expect(f.puts[0]).toMatchObject({
    dmPolicy: "allowlist",
    allowedUsers: ["15550100", "15550199@s.whatsapp.net"],
  });
  f.handle.unmount();
});
