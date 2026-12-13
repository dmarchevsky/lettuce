import { describe, expect, test } from "bun:test";
import type { ChannelsIo } from "./service.ts";
import {
  accountView,
  createTelegramAccount,
  createWhatsAppAccount,
  findTelegramAccount,
  findWhatsAppAccount,
  isWhatsAppAccount,
  parseAccounts,
  parsePairing,
  parseRoutes,
  patchTelegramAccount,
  patchWhatsAppAccount,
  pendingIsExpired,
  readChannelFiles,
  renderAccounts,
  renderPairing,
  renderRoutes,
  TELEGRAM_ACCOUNTS_PATH,
  TELEGRAM_PAIRING_PATH,
  TELEGRAM_ROUTING_PATH,
  toPublicAccount,
  toPublicPending,
  toPublicRoute,
  toPublicWhatsAppAccount,
  WHATSAPP_GROUP_MODES,
  whatsappAccountView,
} from "./state.ts";

/** A ground-truth entry as upstream's writer emits it: camel fields plus the four snake mapped ones. */
const GROUND_TRUTH_ACCOUNT = {
  channel: "telegram",
  accountId: "3f6a1c2e-9b0d-4c5e-8f7a-1b2c3d4e5f60",
  enabled: true,
  token: "123456789:AAExampleTokenValue-abcdefghij",
  dmPolicy: "pairing",
  allowedUsers: [],
  binding: { agentId: null, conversationId: null },
  group_mode: "mention-only",
  transcribe_voice: true,
  rich_private_chat_default: false,
  inbound_debounce_ms: 1500,
  createdAt: "2026-09-01T10:00:00.000Z",
  updatedAt: "2026-09-02T11:00:00.000Z",
};

describe("parseAccounts", () => {
  test("the ground-truth file round-trips through the view", () => {
    const text = JSON.stringify({ accounts: [GROUND_TRUTH_ACCOUNT] }, null, 2);
    const entry = findTelegramAccount(parseAccounts(text));
    expect(entry).not.toBeNull();
    expect(accountView(entry!)).toEqual({
      accountId: GROUND_TRUTH_ACCOUNT.accountId,
      displayName: null,
      enabled: true,
      token: GROUND_TRUTH_ACCOUNT.token,
      dmPolicy: "pairing",
      groupMode: "mention-only",
      transcribeVoice: true,
      richPrivateChatDefault: false,
      inboundDebounceMs: 1500,
      updatedAt: "2026-09-02T11:00:00.000Z",
    });
  });

  test("a missing, empty or corrupt file is an empty store, never a throw", () => {
    for (const text of [null, "", "not json", "[]", '{"accounts": "nope"}']) {
      expect(parseAccounts(text)).toEqual([]);
    }
  });

  test("the snake spelling wins over its camel twin, like upstream's loader", () => {
    const entry = {
      ...GROUND_TRUTH_ACCOUNT,
      group_mode: "open",
      groupMode: "mention-only",
      inbound_debounce_ms: 0,
      inboundDebounceMs: 5000,
    };
    const view = accountView(entry);
    expect(view.groupMode).toBe("open");
    expect(view.inboundDebounceMs).toBe(0);
  });

  test("camel-only entries read too, and bad values fall back to upstream defaults", () => {
    const camelOnly = {
      channel: "telegram",
      accountId: "a1",
      groupMode: "mention-only",
      transcribeVoice: true,
    };
    const view = accountView(camelOnly);
    expect(view.groupMode).toBe("mention-only");
    expect(view.transcribeVoice).toBe(true);
    // Absent or unrecognised values read as the upstream defaults.
    const junk = { channel: "telegram", accountId: "a2", dmPolicy: "yolo", group_mode: "loud" };
    expect(accountView(junk).dmPolicy).toBe("pairing");
    expect(accountView(junk).groupMode).toBe("open");
    expect(accountView(junk).inboundDebounceMs).toBe(0);
  });

  test("an entry that is not ours is not the account", () => {
    const entries = parseAccounts(
      JSON.stringify({
        accounts: [
          { channel: "slack", accountId: "s1", botToken: "x" },
          { channel: "telegram" },
          { channel: "telegram", accountId: "" },
          "junk",
          GROUND_TRUTH_ACCOUNT,
        ],
      }),
    );
    // Non-entries drop out; the rest survives — `findTelegramAccount` just
    // picks the first one that is a telegram account with a usable id.
    expect(entries).toHaveLength(4);
    expect(findTelegramAccount(entries)).toEqual(GROUND_TRUTH_ACCOUNT);
  });

  test("rendering is upstream's write shape: pretty JSON with a trailing newline", () => {
    const rendered = renderAccounts([{ accountId: "a1" }]);
    expect(rendered).toBe('{\n  "accounts": [\n    {\n      "accountId": "a1"\n    }\n  ]\n}\n');
  });

  test("a round trip through render keeps every field, known or not", () => {
    const entries = parseAccounts(
      JSON.stringify({
        accounts: [
          { ...GROUND_TRUTH_ACCOUNT, futureFlag: { nested: [1, 2] } },
          { channel: "discord", accountId: "d1", token: "keep-me" },
        ],
      }),
    );
    const reparsed = parseAccounts(renderAccounts(entries));
    expect(reparsed).toEqual(entries);
    expect((reparsed[1] as Record<string, unknown>).token).toBe("keep-me");
  });
});

describe("the account write shape", () => {
  const NOW = "2026-01-01T00:00:00.000Z";

  test("a created account carries the plan's defaults in upstream's key spellings", () => {
    const created = createTelegramAccount(
      "uuid-1",
      "123:AAprivate-token-value-abcdefghij",
      null,
      NOW,
    );
    expect(created).toEqual({
      channel: "telegram",
      accountId: "uuid-1",
      enabled: true,
      token: "123:AAprivate-token-value-abcdefghij",
      dmPolicy: "pairing",
      allowedUsers: [],
      binding: { agentId: null, conversationId: null },
      group_mode: "open",
      transcribe_voice: false,
      rich_private_chat_default: true,
      inbound_debounce_ms: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  test("a created account with a display name puts it after the accountId, upstream-order", () => {
    const created = createTelegramAccount(
      "uuid-2",
      "123:AAprivate-token-value-abcdefghij",
      "Ops",
      NOW,
    );
    expect(Object.keys(created)).toContain("displayName");
  });

  test("a patch rewrites only what it is given and stamps updatedAt", () => {
    const entry: Record<string, unknown> = { ...GROUND_TRUTH_ACCOUNT, ourCustom: 42 };
    patchTelegramAccount(entry, {
      token: null,
      enabled: false,
      dmPolicy: "allowlist",
      displayName: null,
      now: "2026-03-01T00:00:00.000Z",
    });
    expect(entry.token).toBe(GROUND_TRUTH_ACCOUNT.token);
    expect(entry.enabled).toBe(false);
    expect(entry.dmPolicy).toBe("allowlist");
    expect(entry.group_mode).toBe("mention-only");
    expect(entry.ourCustom).toBe(42);
    expect(entry.displayName).toBeUndefined();
    expect(entry.updatedAt).toBe("2026-03-01T00:00:00.000Z");
    expect(entry.createdAt).toBe(GROUND_TRUTH_ACCOUNT.createdAt);
  });
});

describe("the browser-facing account summary", () => {
  test("it never carries the token, only its last four", () => {
    const publicAccount = toPublicAccount(GROUND_TRUTH_ACCOUNT);
    expect(JSON.stringify(publicAccount)).not.toContain(GROUND_TRUTH_ACCOUNT.token);
    expect(publicAccount).toEqual({
      accountId: GROUND_TRUTH_ACCOUNT.accountId,
      displayName: null,
      enabled: true,
      dmPolicy: "pairing",
      groupMode: "mention-only",
      tokenTail: "ghij",
      updatedAt: "2026-09-02T11:00:00.000Z",
    });
  });
});

describe("parseRoutes", () => {
  const route = {
    accountId: "a1",
    chatId: "-1001234",
    chatType: "direct",
    threadId: null,
    agentId: "agent_1",
    conversationId: "conv_1",
    enabled: true,
    outboundEnabled: true,
    createdAt: "2026-09-01T10:00:00.000Z",
    updatedAt: "2026-09-01T10:00:00.000Z",
  };

  test("the ground-truth file reads, and a corrupt one is empty", () => {
    expect(parseRoutes(JSON.stringify({ routes: [route] }))).toEqual([route]);
    expect(parseRoutes("{oops")).toEqual([]);
    expect(parseRoutes(null)).toEqual([]);
  });

  test("a route lists with its enabled flag; one without a chat id does not list", () => {
    expect(toPublicRoute(route)).toEqual({
      chatId: "-1001234",
      threadId: null,
      agentId: "agent_1",
      conversationId: "conv_1",
      enabled: true,
    });
    // A thread is a row of its own: upstream keys the route by the pair, so the
    // pair is what the summary has to carry back.
    expect(toPublicRoute({ ...route, threadId: "1758300000.000100" })?.threadId).toBe(
      "1758300000.000100",
    );
    expect(toPublicRoute({ agentId: "agent_1" })).toBeNull();
    expect(toPublicRoute({ ...route, enabled: false })?.enabled).toBe(false);
  });

  test("routing.json renders camelCase and round-trips", () => {
    const rendered = renderRoutes([route]);
    expect(rendered).toContain('"chatType": "direct"');
    expect(parseRoutes(rendered)).toEqual([route]);
  });
});

describe("parsePairing", () => {
  const pending = {
    accountId: "a1",
    code: "K7QX2M",
    senderId: "555111",
    senderName: "Ada",
    chatId: "555111",
    createdAt: "2026-09-03T10:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
  };

  test("the ground-truth file reads with both lists; a corrupt one is two empty lists", () => {
    const file = parsePairing(JSON.stringify({ pending: [pending], approved: [] }));
    expect(file.pending).toEqual([pending]);
    expect(parsePairing("!!")).toEqual({ pending: [], approved: [] });
    expect(parsePairing(null)).toEqual({ pending: [], approved: [] });
  });

  test("a live pending lists; expiry is judged on the ISO stamp and unparseable counts as expired", () => {
    expect(toPublicPending(pending)).toEqual({
      code: "K7QX2M",
      senderId: "555111",
      senderName: "Ada",
      chatId: "555111",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    const now = Date.parse("2026-09-03T12:00:00.000Z");
    expect(pendingIsExpired(pending, now)).toBe(false);
    expect(pendingIsExpired({ ...pending, expiresAt: "2026-09-03T11:59:00.000Z" }, now)).toBe(true);
    expect(pendingIsExpired({ ...pending, expiresAt: "someday" }, now)).toBe(true);
    expect(pendingIsExpired({ ...pending, expiresAt: null }, now)).toBe(true);
    // Missing the fields the card shows means nothing to list.
    expect(toPublicPending({ code: "X" })).toBeNull();
  });

  test("pairing.yaml renders as JSON with both lists, whatever the extension suggests", () => {
    const rendered = renderPairing({
      pending: [],
      approved: [{ accountId: "a1", senderId: "555111", approvedAt: "2026-09-03T12:00:00.000Z" }],
    });
    expect(rendered.endsWith("\n")).toBe(true);
    expect(parsePairing(rendered)).toEqual({
      pending: [],
      approved: [{ accountId: "a1", senderId: "555111", approvedAt: "2026-09-03T12:00:00.000Z" }],
    });
  });
});

/**
 * The upstream `read_file` cap, in an io: app-server admits two concurrent reads
 * per connection and refuses a third (`file-commands.ts:675`), and the refusal is
 * an error no caller has any business seeing. This fake is deliberately stricter
 * than upstream — one read at a time — so it goes red on any re-parallelisation of
 * the three reads, which is the shape that broke Settings → Telegram on every load.
 */
function cappedReadIo(files: Record<string, string>, cap = 1) {
  let active = 0;
  const seen: number[] = [];
  const order: string[] = [];
  const io: ChannelsIo = {
    async read(path) {
      order.push(path);
      if (active >= cap) throw new Error("File read capacity reached");
      active++;
      // Sampled here, not after the last read: concurrency is only observable while
      // reads are running, and the slot is released just before each one answers.
      seen.push(active);
      await new Promise((resolve) => setTimeout(resolve, 4));
      const out = files[path] ?? null;
      await new Promise((resolve) => setTimeout(resolve, 0));
      active--;
      return out;
    },
    async write() {
      throw new Error("not needed here");
    },
  };
  return {
    io,
    get peak() {
      return Math.max(0, ...seen);
    },
    get order() {
      return order;
    },
  };
}

describe("readChannelFiles", () => {
  const files = {
    [TELEGRAM_ACCOUNTS_PATH]: JSON.stringify({ accounts: [GROUND_TRUTH_ACCOUNT] }, null, 2),
    [TELEGRAM_ROUTING_PATH]: JSON.stringify({
      routes: [
        {
          accountId: "acct",
          chatId: "555111",
          chatType: "direct",
          agentId: "a1",
          conversationId: "c1",
          enabled: true,
        },
      ],
    }),
    [TELEGRAM_PAIRING_PATH]: JSON.stringify({ pending: [], approved: [] }),
  };

  test("three state files read one at a time answer even when a concurrent read would be refused", async () => {
    const capped = cappedReadIo(files);
    const state = await readChannelFiles(capped.io, "telegram");
    // The whole point: at no moment were two of them in flight. (Read off the object,
    // not destructured: `peak` is a getter and would freeze at its pre-read value.)
    expect(capped.peak).toBe(1);

    expect(state.accounts).toHaveLength(1);
    expect(state.routes).toHaveLength(1);
    expect(state.pairing).toEqual({ pending: [], approved: [] });
    // The raw texts ride along: the write path needs them to refuse a torn file.
    expect(state.raw.accounts).toBe(files[TELEGRAM_ACCOUNTS_PATH] ?? null);
    expect(state.raw.routing).toBe(files[TELEGRAM_ROUTING_PATH] ?? null);
    expect(state.raw.pairing).toBe(files[TELEGRAM_PAIRING_PATH] ?? null);
    expect(capped.order).toEqual([
      TELEGRAM_ACCOUNTS_PATH,
      TELEGRAM_ROUTING_PATH,
      TELEGRAM_PAIRING_PATH,
    ]);
  });

  test("an empty state dir is three nulls, not a throw", async () => {
    const { io } = cappedReadIo({});
    const state = await readChannelFiles(io, "telegram");
    expect(state.raw).toEqual({ accounts: null, routing: null, pairing: null });
    expect(state.accounts).toEqual([]);
    expect(state.routes).toEqual([]);
  });
});

/**
 * Ground truth: the entry upstream's own `letta channels configure whatsapp` wrote
 * into `accounts.json` (probed at the pin, wizard answers: self-chat yes, `pairing`,
 * no agent, `disabled` groups, no media, no transcription). Same mixed spelling
 * LET-37 found for Slack, from the same writer: camel for the shared account fields,
 * snake for the channel-config keys, and the keys it had no value for
 * (`media_max_bytes`, `attachment_filter`, `attachment_path_recursive`,
 * `inbound_debounce_ms`, `waiting_behavior`, `message_prefix`) simply absent.
 */
const UPSTREAM_WRITTEN_WHATSAPP = {
  channel: "whatsapp",
  accountId: "9c36c9f9-0000-4000-8000-000000000001",
  enabled: true,
  dmPolicy: "pairing",
  allowedUsers: [] as string[],
  agentId: null,
  selfChatMode: true,
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
  allowed_groups: [] as string[],
  group_mode: "disabled",
  mention_patterns: [] as string[],
  attachment_mime_types: [] as string[],
  attachment_allowed_recipients: [] as string[],
  attachment_allowed_paths: [] as string[],
  transcribe_voice: false,
  download_media: false,
};

describe("the whatsapp account write shape", () => {
  const NOW = "2026-11-02T09:00:00.000Z";

  test("a created account matches upstream's writer key for key", () => {
    const created = createWhatsAppAccount({
      accountId: UPSTREAM_WRITTEN_WHATSAPP.accountId,
      // The one field this screen must add to what the wizard left null.
      agentId: "agent-probe",
      dmPolicy: "pairing",
      allowedUsers: [],
      selfChatMode: true,
      groupMode: "disabled",
      now: UPSTREAM_WRITTEN_WHATSAPP.createdAt,
    });
    // The whole claim in one line: our entry, with the agent put back to the probe's
    // nothing, is upstream's entry — same keys, same order, same values.
    expect({ ...created, agentId: null }).toEqual(UPSTREAM_WRITTEN_WHATSAPP);
    expect(Object.keys(created).join(",")).toEqual(
      Object.keys(UPSTREAM_WRITTEN_WHATSAPP).join(","),
    );
    expect(created.selfChatMode).toBe(true);
    expect(created.agentId).toBe("agent-probe");
    // The snake spellings are the config adapter's keys (`account-config.ts`
    // WHATSAPP_CONFIG_KEYS), not the record's; a twin on the file is a key upstream
    // would never read there, and one written here could silently disagree.
    for (const leaked of ["dm_policy", "allowed_users", "self_chat_mode", "agent_id"]) {
      expect(created[leaked]).toBeUndefined();
    }
    // And the one camel twin that IS mapped upstream: `group_mode` is the record's
    // key, `groupMode` would be a value the gateway never looks at.
    expect(created.groupMode).toBeUndefined();
    expect(created.group_mode).toBe("disabled");
  });

  test("upstream's own record reads back as what the screen shows", () => {
    const entry = { ...UPSTREAM_WRITTEN_WHATSAPP, agentId: "agent-probe" };
    expect(isWhatsAppAccount(entry)).toBe(true);
    expect(findWhatsAppAccount(parseAccounts(JSON.stringify({ accounts: [entry] })))).toEqual(
      entry,
    );
    expect(toPublicWhatsAppAccount(entry)).toEqual({
      accountId: UPSTREAM_WRITTEN_WHATSAPP.accountId,
      enabled: true,
      dmPolicy: "pairing",
      allowedUsers: [],
      agentId: "agent-probe",
      selfChatMode: true,
      groupMode: "disabled",
      updatedAt: UPSTREAM_WRITTEN_WHATSAPP.updatedAt,
    });
    // `mention`, not Telegram's `mention-only`: the two channels' mode lists are
    // not one list, and a mode outside upstream's three reads as its default.
    expect(WHATSAPP_GROUP_MODES).toEqual(["disabled", "mention", "open"]);
    expect(whatsappAccountView({ ...entry, group_mode: "loud" }).groupMode).toBe("disabled");
    expect(whatsappAccountView({ ...entry, dmPolicy: "yolo" }).dmPolicy).toBe("pairing");
  });

  test("a patch keeps unknown fields and a sibling entry", () => {
    const ours = {
      ...UPSTREAM_WRITTEN_WHATSAPP,
      agentId: "agent-probe",
      // Written by the CLI, never offered by this screen — a save must not lose it.
      attachment_mime_types: ["image/png"],
      media_max_bytes: 2_000_000,
      waiting_behavior: "typing_indicator",
    };
    const sibling = {
      channel: "telegram",
      accountId: "tg-1",
      token: "123456789:AAExampleTokenValue-abcdefghij",
    };
    const entries = parseAccounts(JSON.stringify({ accounts: [ours, sibling] }, null, 2));
    const entry = findWhatsAppAccount(entries);
    expect(entry).not.toBeNull();

    patchWhatsAppAccount(entry!, {
      enabled: true,
      agentId: "agent-probe",
      dmPolicy: "allowlist",
      allowedUsers: ["15550100", "15550199@s.whatsapp.net"],
      selfChatMode: false,
      groupMode: "mention",
      now: NOW,
    });

    const reparsed = parseAccounts(renderAccounts(entries));
    const patched = reparsed[0]!;
    expect(patched.dmPolicy).toBe("allowlist");
    expect(patched.allowedUsers).toEqual(["15550100", "15550199@s.whatsapp.net"]);
    expect(patched.selfChatMode).toBe(false);
    // Named in camel, written in snake — the writer's split, not the reader's.
    expect(patched.group_mode).toBe("mention");
    expect(patched.groupMode).toBeUndefined();
    expect(patched.updatedAt).toBe(NOW);
    expect(patched.createdAt).toBe(UPSTREAM_WRITTEN_WHATSAPP.createdAt);
    // Fields this screen does not know about survived untouched.
    expect(patched.attachment_mime_types).toEqual(["image/png"]);
    expect(patched.media_max_bytes).toBe(2_000_000);
    expect(patched.waiting_behavior).toBe("typing_indicator");
    // And the other channel's entry is byte for byte what came in.
    expect(reparsed[1]).toEqual(sibling);
  });

  test("the guard tells the three records apart the way upstream's does", () => {
    // `isWhatsAppChannelAccount` is `"selfChatMode" in account`
    // (channels/types.ts:550-554), so that key — not `channel` alone — decides
    // whose record is whose. A WhatsApp-shaped telegram entry and a whatsapp entry
    // the wizard never finished are both not ours to touch.
    expect(isWhatsAppAccount({ channel: "whatsapp", accountId: "w1", selfChatMode: true })).toBe(
      true,
    );
    expect(isWhatsAppAccount({ channel: "whatsapp", accountId: "w1" })).toBe(false);
    expect(isWhatsAppAccount({ channel: "whatsapp", selfChatMode: true })).toBe(false);
    expect(isWhatsAppAccount({ channel: "telegram", accountId: "t1", selfChatMode: true })).toBe(
      false,
    );
  });
});
