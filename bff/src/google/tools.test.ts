import { describe, expect, test } from "bun:test";
import type { McpServer } from "../mcp/settings.ts";
import {
  McpCatalog,
  publicSchema,
  qualifiedName,
  searchCatalog,
  toCatalogTools,
} from "../mcp-bridge/catalog.ts";
import type { ListedTool, McpClientPort } from "../mcp-bridge/client.ts";
import { bridgeHandlers, resolveTool, toolsForAgent } from "../mcp-bridge/tools.ts";
import fullFixture from "./fixtures/workspace-mcp-2.9.0.full.json";
import readonlyFixture from "./fixtures/workspace-mcp-2.9.0.readonly.json";
import {
  availableGoogleTools,
  CURATED_GOOGLE_TOOLS,
  googleHandlers,
  googleToolsHiddenAt,
} from "./tools.ts";

const GOOGLE_URL = "http://google-mcp:8000/mcp";
const google: McpServer = { name: "google", transport: "http", url: GOOGLE_URL };
const full = fullFixture as ListedTool[];
const readonly = readonlyFixture as ListedTool[];

function fakeClient(listing: ListedTool[]) {
  const calls: [string, string, Record<string, unknown>][] = [];
  const client: McpClientPort = {
    async listTools() {
      return listing;
    },
    async callTool(server, tool, args) {
      calls.push([server.name, tool, args]);
      return { text: `ran ${tool}`, isError: false };
    },
  };
  return { client, calls };
}

async function catalogOf(listing: ListedTool[], servers: McpServer[] = [google]) {
  const { client, calls } = fakeClient(listing);
  const catalog = new McpCatalog({ servers: async () => servers, client });
  await catalog.refresh();
  return { catalog, client, calls };
}

// ── The fixture is the contract with workspace-mcp ──────────────────────────
// Recorded from the pinned image (WORKSPACE_MCP_VERSION) — refresh it on every
// bump; these tests are what then say whether the curated mappings still fit.
describe("curated Google tools against workspace-mcp 2.9.0", () => {
  const byName = new Map(full.map((t) => [t.name, t]));

  test("every tool a curated tool needs exists", () => {
    for (const curated of CURATED_GOOGLE_TOOLS) {
      for (const need of curated.needs)
        expect(byName.has(need), `${curated.spec.name} → ${need}`).toBe(true);
    }
  });

  test("no tool asks the caller for the account", () => {
    // The fixture is recorded with USER_GOOGLE_EMAIL set, which is how the supervisor
    // always runs the sidecar while it serves. Recorded without it, workspace-mcp marks
    // the parameter required on every tool and the fixture pins a requirement the
    // deployment never has — the BFF and the model alike omit it by design.
    for (const tool of full) {
      const required = (tool.inputSchema as { required?: string[] } | undefined)?.required ?? [];
      expect(required, tool.name).not.toContain("user_google_email");
    }
  });

  test("no listed tool offers a server-side file path", () => {
    // The pair is recorded with WORKSPACE_MCP_DISABLE_LOCAL_FILES=true, which is the only way
    // the supervisor ever launches the sidecar (pinned in docker/google-mcp's own tests): a tool
    // that takes a path on the server's disk is a tool that can mail /creds to its sender.
    // 2.9.0 added exactly one such parameter — `manage_contact`'s `file_path`, for a contact
    // photo — and the flag is what hides it. Checked on the whole serialized listing, so a path
    // parameter hides in a nested schema and is still caught here.
    for (const listing of [full, readonly]) {
      for (const tool of listing) {
        expect(JSON.stringify(tool), tool.name).not.toContain("file_path");
      }
    }
  });

  test("no curated tool reaches Google's unsaved other-contacts search", () => {
    // The one reason not to mirror upstream's `contacts:readonly` row is that nothing we offer
    // can ask for `source: "other"`, which is the call that needs `contacts.other.readonly`.
    // If that ever changes, the consent must widen with it — see `PERMISSION_LEVELS`.
    for (const curated of CURATED_GOOGLE_TOOLS) {
      const parameters = curated.spec.parameters as { properties?: Record<string, unknown> };
      expect(Object.keys(parameters.properties ?? {}), curated.spec.name).not.toContain("source");
    }
    const contactTool = CURATED_GOOGLE_TOOLS.find((c) => c.spec.name === "contacts_list");
    const built = contactTool?.build({ query: "Ada" });
    if (typeof built !== "string" && built) {
      expect(Object.keys(built.arguments)).not.toContain("source");
    }
  });

  test("every argument a curated tool sets is one the underlying tool accepts", () => {
    const samples: Record<string, Record<string, unknown>[]> = {
      gmail_search: [{ query: "is:unread", max_results: 5 }],
      gmail_read: [
        { message_id: "m1" },
        { thread_id: "t1" },
        { message_id: "m1", max_chars: 900, from_offset: 900 },
      ],
      gmail_send: [
        { to: "a@b.c", subject: "s", body: "b", cc: "c@d.e", bcc: "f@g.h", thread_id: "t1" },
        {
          to: "a@b.c",
          subject: "s",
          body: "b",
          thread_id: "t1",
          reply_all: true,
          quote_original: true,
        },
      ],
      gmail_draft: [
        { subject: "s", body: "b", to: "a@b.c", thread_id: "t1" },
        { forward_message_id: "m9" },
        { forward_message_id: "m9", body: "FYI", to: "a@b.c" },
      ],
      calendar_events: [
        {
          time_min: "2026-09-29T00:00:00Z",
          time_max: "2026-09-30T00:00:00Z",
          query: "x",
          max_results: 3,
        },
      ],
      calendar_freebusy: [{ time_min: "2026-09-29T00:00:00Z", time_max: "2026-09-30T00:00:00Z" }],
      calendar_event: [
        {
          action: "create",
          summary: "s",
          start_time: "a",
          end_time: "b",
          description: "d",
          location: "l",
          attendees: ["x@y.z"],
        },
        { action: "delete", event_id: "e1" },
        { action: "delete", event_id: "e1", ignore_attendee_guard: true },
        { action: "update", event_id: "e1", summary: "s", notify_attendees: false },
        { action: "update", event_id: "e1", summary: "s", this_and_following: true },
        { action: "rsvp", event_id: "e1", response: "accepted" },
        { action: "rsvp", event_id: "e1", response: "declined", note: "On holiday." },
        { action: "move", event_id: "e1", destination_calendar_id: "dest@corp.example" },
      ],
      calendar_out_of_office: [
        {
          action: "create",
          start_time: "2026-10-05",
          end_time: "2026-10-08",
          timezone: "Europe/Amsterdam",
          summary: "Away",
        },
        { action: "list", time_min: "2026-10-01T00:00:00Z", time_max: "2026-11-01T00:00:00Z" },
        { action: "delete", event_id: "ooo1" },
      ],
      tasks_list: [
        {},
        { lists: true },
        {
          max_results: 500,
          due_after: "2026-10-01T00:00:00Z",
          due_before: "2026-10-05T00:00:00Z",
          show_hidden: true,
        },
      ],
      task_lists_update: [
        { action: "create", title: "Groceries" },
        { action: "rename", task_list_id: "l1", title: "Home" },
        { action: "delete", task_list_id: "l1" },
        { action: "clear_completed", task_list_id: "l1" },
      ],
      tasks_update: [
        { action: "create", title: "t", notes: "n", due: "2026-10-01T00:00:00Z" },
        { action: "complete", task_id: "k" },
      ],
      contacts_list: [{}, { query: "alice", max_results: 5 }],
      contacts_get: [{ contact_id: "c1" }],
      contacts_update: [
        {
          action: "create",
          given_name: "A",
          family_name: "B",
          email: "a@b.c",
          phone: "+15551234",
          organization: "Acme",
          job_title: "CEO",
          notes: "n",
        },
        { action: "update", contact_id: "c1", phone: "+15559999" },
        { action: "delete", contact_id: "c1" },
      ],
    };
    for (const curated of CURATED_GOOGLE_TOOLS) {
      for (const args of samples[curated.spec.name] ?? []) {
        const call = curated.build(args);
        if (typeof call === "string") throw new Error(`${curated.spec.name}: ${call}`);
        const schema = byName.get(call.tool)?.inputSchema as {
          properties: Record<string, unknown>;
          required?: string[];
        };
        for (const key of Object.keys(call.arguments)) {
          expect(
            Object.hasOwn(schema.properties, key),
            `${curated.spec.name} → ${call.tool}.${key}`,
          ).toBe(true);
        }
        for (const required of schema.required ?? []) {
          expect(Object.hasOwn(call.arguments, required), `${call.tool} needs ${required}`).toBe(
            true,
          );
        }
      }
    }
  });

  test("approval follows the server's own read/write marking", () => {
    for (const curated of CURATED_GOOGLE_TOOLS) {
      const readOnly = curated.needs.every(
        (n) => byName.get(n)?.annotations?.readOnlyHint === true,
      );
      expect(curated.spec.approval, curated.spec.name).toBe(readOnly ? "auto" : "ask");
    }
  });
});

// What the curated surface takes from the sidecar, one test per behaviour a user can point at.
// The silent/safe defaults are the substance: RSVPs and moves mail nobody unless asked, a delete
// refuses an event with guests, and an Out of Office window never declines on its own.
describe("what the curated tools take from workspace-mcp 2.9.0", () => {
  function curated(name: string) {
    const found = CURATED_GOOGLE_TOOLS.find((c) => c.spec.name === name);
    if (!found) throw new Error(`no curated tool named ${name}`);
    return found;
  }
  function mapped(name: string, args: Record<string, unknown>) {
    const call = curated(name).build(args);
    if (typeof call === "string") throw new Error(`${name}: ${call}`);
    return call;
  }
  function refused(name: string, args: Record<string, unknown>) {
    const call = curated(name).build(args);
    expect(typeof call, `${name} ${JSON.stringify(args)}`).toBe("string");
    return call as string;
  }
  function properties(name: string): string[] {
    const parameters = curated(name).spec.parameters as { properties?: Record<string, unknown> };
    return Object.keys(parameters.properties ?? {});
  }

  test("gmail_send maps reply_all and quote_original", () => {
    const reply = { to: "a@b.c", subject: "Re: s", body: "b", thread_id: "t1" };
    expect(mapped("gmail_send", { ...reply, reply_all: true, quote_original: true })).toEqual({
      tool: "send_gmail_message",
      arguments: {
        to: "a@b.c",
        subject: "Re: s",
        body: "b",
        body_format: "plain",
        thread_id: "t1",
        reply_all: true,
        quote_original: true,
      },
    });
    // Both are off unless the caller asks: a plain reply reaches `to` and quotes nothing, so
    // what the guard checks is what the agent wrote.
    const plain = mapped("gmail_send", reply).arguments;
    expect(plain).not.toHaveProperty("reply_all");
    expect(plain).not.toHaveProperty("quote_original");
    // The others come from the thread, so there is nothing to derive them from without it.
    expect(
      refused("gmail_send", { to: "a@b.c", subject: "s", body: "b", reply_all: true }),
    ).toContain("thread_id");
    // A reply-all needs no `to` at all: upstream derives the recipients and overwrites whatever
    // was passed, so requiring one would only show the user an address that is not what goes out.
    expect(
      mapped("gmail_send", { subject: "Re: s", body: "b", thread_id: "t1", reply_all: true })
        .arguments,
    ).not.toHaveProperty("to");
    expect(refused("gmail_send", { subject: "s", body: "b" })).toContain("`to`");
  });

  test("gmail_draft maps a forwarded draft", () => {
    // A forward carries the original across: subject and body are then optional, and a draft
    // addresses nobody — the user sends it.
    expect(mapped("gmail_draft", { forward_message_id: "m9", to: "a@b.c" })).toEqual({
      tool: "draft_gmail_message",
      arguments: { to: "a@b.c", forward_message_id: "m9" },
    });
    expect(mapped("gmail_draft", { forward_message_id: "m9", body: "FYI" })).toEqual({
      tool: "draft_gmail_message",
      arguments: { body: "FYI", body_format: "plain", forward_message_id: "m9" },
    });
    // Composing from nothing still needs a mail.
    expect(refused("gmail_draft", { to: "a@b.c" })).toContain("forward_message_id");
    // The schema no longer forces subject and body, since a forward needs neither.
    const schema = curated("gmail_draft").spec.parameters as { required?: string[] };
    expect(schema.required ?? []).not.toContain("subject");
    expect(schema.required ?? []).not.toContain("body");
  });

  test("gmail_read asks for links and a bounded page", () => {
    expect(mapped("gmail_read", { message_id: "m1" })).toEqual({
      tool: "get_gmail_message_content",
      arguments: {
        message_id: "m1",
        body_format: "text",
        include_links: true,
        page_size: 6000,
        page_offset: 0,
      },
    });
    // One long body arrives in pages the caller walks; the page is capped, never open-ended.
    expect(mapped("gmail_read", { message_id: "m1", max_chars: 40000, from_offset: 6000 })).toEqual(
      {
        tool: "get_gmail_message_content",
        arguments: {
          message_id: "m1",
          body_format: "text",
          include_links: true,
          page_size: 20000,
          page_offset: 6000,
        },
      },
    );
    // A thread is paged by upstream itself and takes no page parameters at all.
    expect(mapped("gmail_read", { thread_id: "t1" })).toEqual({
      tool: "get_gmail_thread_content",
      arguments: { thread_id: "t1", body_format: "text", include_links: true },
    });
  });

  test("calendar_event maps a silent rsvp", () => {
    // Upstream mails every attendee and the organizer on an RSVP; the everyday answer is quiet.
    expect(
      mapped("calendar_event", { action: "rsvp", event_id: "e1", response: "accepted" }),
    ).toEqual({
      tool: "manage_event",
      arguments: {
        action: "rsvp",
        event_id: "e1",
        calendar_id: "primary",
        response: "accepted",
        send_updates: "none",
      },
    });
    // The note rides as rsvp_comment; the organizer sees it, so the guard may still refuse it.
    expect(
      mapped("calendar_event", {
        action: "rsvp",
        event_id: "e1",
        response: "declined",
        note: "On holiday that week.",
      }).arguments,
    ).toEqual({
      action: "rsvp",
      event_id: "e1",
      calendar_id: "primary",
      response: "declined",
      rsvp_comment: "On holiday that week.",
      send_updates: "none",
    });
    expect(
      mapped("calendar_event", {
        action: "rsvp",
        event_id: "e1",
        response: "tentative",
        notify_attendees: true,
      }).arguments.send_updates,
    ).toBe("all");
    expect(refused("calendar_event", { action: "rsvp", event_id: "e1" })).toContain("response");
  });

  test("calendar_event defaults the guest guard on delete", () => {
    expect(mapped("calendar_event", { action: "delete", event_id: "e1" }).arguments).toEqual({
      action: "delete",
      event_id: "e1",
      calendar_id: "primary",
      only_if_no_attendees: true,
    });
    // Asking for the guard to come off is the explicit move, so an agent has to say it.
    expect(
      mapped("calendar_event", { action: "delete", event_id: "e1", ignore_attendee_guard: true })
        .arguments,
    ).not.toHaveProperty("only_if_no_attendees");
    // The guard belongs to a delete; an update carries only what it was given.
    expect(
      mapped("calendar_event", { action: "update", event_id: "e1", summary: "s" }).arguments,
    ).not.toHaveProperty("only_if_no_attendees");
    expect(
      mapped("calendar_event", {
        action: "update",
        event_id: "e1",
        summary: "s",
        this_and_following: true,
      }).arguments,
    ).toEqual({
      action: "update",
      event_id: "e1",
      summary: "s",
      calendar_id: "primary",
      this_and_following: true,
    });
  });

  test("calendar_event maps a silent move", () => {
    expect(
      mapped("calendar_event", {
        action: "move",
        event_id: "e1",
        destination_calendar_id: "dest@corp.example",
      }),
    ).toEqual({
      tool: "manage_event",
      arguments: {
        action: "move",
        event_id: "e1",
        calendar_id: "primary",
        destination_calendar_id: "dest@corp.example",
        send_updates: "none",
      },
    });
    // Never a notifying move: the recipient guard lets only the silent one through, so
    // offering the choice would hand back a refusal.
    expect(
      mapped("calendar_event", {
        action: "move",
        event_id: "e1",
        destination_calendar_id: "dest@corp.example",
        notify_attendees: true,
      }).arguments.send_updates,
    ).toBe("none");
    expect(refused("calendar_event", { action: "move", event_id: "e1" })).toContain(
      "destination_calendar_id",
    );
  });

  test("calendar_out_of_office pins auto-decline off", () => {
    expect(
      mapped("calendar_out_of_office", {
        action: "create",
        start_time: "2026-10-05",
        end_time: "2026-10-08",
        timezone: "Europe/Amsterdam",
        summary: "Away",
      }),
    ).toEqual({
      tool: "manage_out_of_office",
      arguments: {
        action: "create",
        start_time: "2026-10-05",
        end_time: "2026-10-08",
        timezone: "Europe/Amsterdam",
        summary: "Away",
        auto_decline_mode: "declineNone",
      },
    });
    expect(
      mapped("calendar_out_of_office", {
        action: "list",
        time_min: "2026-10-01T00:00:00Z",
        time_max: "2026-11-01T00:00:00Z",
      }),
    ).toEqual({
      tool: "manage_out_of_office",
      arguments: {
        action: "list",
        time_min: "2026-10-01T00:00:00Z",
        time_max: "2026-11-01T00:00:00Z",
      },
    });
    expect(mapped("calendar_out_of_office", { action: "delete", event_id: "ooo1" })).toEqual({
      tool: "manage_out_of_office",
      arguments: { action: "delete", event_id: "ooo1" },
    });
    expect(refused("calendar_out_of_office", { action: "create" })).toContain("start_time");
    expect(refused("calendar_out_of_office", { action: "delete" })).toContain("event_id");
    // Declining is not on offer in any shape: a decline mails every organizer whose meeting now
    // conflicts, which is what the recipient policy exists to stop.
    expect(properties("calendar_out_of_office")).not.toContain("auto_decline_mode");
    expect(properties("calendar_out_of_office")).not.toContain("decline_message");
  });

  test("tasks_list passes a task cap and a due window", () => {
    expect(
      mapped("tasks_list", {
        max_results: 500,
        due_after: "2026-10-01T00:00:00Z",
        due_before: "2026-10-05T00:00:00Z",
        show_hidden: true,
      }),
    ).toEqual({
      tool: "list_tasks",
      arguments: {
        task_list_id: "@default",
        show_completed: false,
        max_results: 500,
        due_min: "2026-10-01T00:00:00Z",
        due_max: "2026-10-05T00:00:00Z",
        show_hidden: true,
      },
    });
    // Asking is the whole point: unasked, upstream returns twenty tasks and a page token no
    // caller can use, so a longer list reads as a complete one.
    expect(mapped("tasks_list", {}).arguments.max_results).toBe(200);
    expect(mapped("tasks_list", { max_results: 9000 }).arguments.max_results).toBe(1000);
    expect(mapped("tasks_list", { lists: true }).tool).toBe("list_task_lists");
  });

  test("task_lists_update maps its four actions", () => {
    expect(mapped("task_lists_update", { action: "create", title: "Groceries" })).toEqual({
      tool: "manage_task_list",
      arguments: { action: "create", title: "Groceries" },
    });
    // Upstream's action is `update`; ours says what it does.
    expect(
      mapped("task_lists_update", { action: "rename", task_list_id: "l1", title: "Home" }),
    ).toEqual({
      tool: "manage_task_list",
      arguments: { action: "update", task_list_id: "l1", title: "Home" },
    });
    expect(mapped("task_lists_update", { action: "delete", task_list_id: "l1" })).toEqual({
      tool: "manage_task_list",
      arguments: { action: "delete", task_list_id: "l1" },
    });
    expect(mapped("task_lists_update", { action: "clear_completed", task_list_id: "l1" })).toEqual({
      tool: "manage_task_list",
      arguments: { action: "clear_completed", task_list_id: "l1" },
    });
    expect(refused("task_lists_update", { action: "delete" })).toContain("task_list_id");
    expect(refused("task_lists_update", { action: "rename", task_list_id: "l1" })).toContain(
      "title",
    );
  });
});

describe("availableGoogleTools", () => {
  test("full access offers every curated tool", async () => {
    const { catalog } = await catalogOf(full);
    const { specs, server } = availableGoogleTools(catalog.snapshot().tools, GOOGLE_URL);
    expect(specs.map((s) => s.name)).toEqual(CURATED_GOOGLE_TOOLS.map((c) => c.spec.name));
    expect(server?.name).toBe("google");
  });

  test("read-only levels never show a write tool", async () => {
    const { catalog } = await catalogOf(readonly);
    const names = availableGoogleTools(catalog.snapshot().tools, GOOGLE_URL).specs.map(
      (s) => s.name,
    );
    expect(names).toEqual([
      "gmail_search",
      "gmail_read",
      "calendar_events",
      "calendar_freebusy",
      "tasks_list",
      "contacts_list",
      "contacts_get",
    ]);
    // The two newest curated writes ride tools the read-only levels do not list at all
    // (`manage_out_of_office`, `manage_task_list`), so they are absent here by design.
    expect(names).not.toContain("calendar_out_of_office");
    expect(names).not.toContain("task_lists_update");
  });

  test("no Google server, no Google tools", async () => {
    const { catalog } = await catalogOf(full, [
      { name: "other", transport: "http", url: "http://other:1/mcp" },
    ]);
    expect(availableGoogleTools(catalog.snapshot().tools, GOOGLE_URL)).toEqual({
      specs: [],
      server: null,
    });
  });
});

describe("googleHandlers", () => {
  test("a curated call becomes the underlying tool call", async () => {
    const { catalog, client, calls } = await catalogOf(full);
    const handlers = googleHandlers({
      catalog: () => catalog.current(),
      googleUrl: GOOGLE_URL,
      client,
    });
    const answer = await handlers.get("tasks_update")?.({ action: "complete", task_id: "k1" });
    expect(answer).toEqual({ text: "ran manage_task", isError: false });
    expect(calls).toEqual([
      [
        "google",
        "manage_task",
        { action: "update", task_list_id: "@default", task_id: "k1", status: "completed" },
      ],
    ]);
  });

  test("a tool the grant no longer allows answers with why", async () => {
    const { catalog, client } = await catalogOf(readonly);
    const handlers = googleHandlers({
      catalog: () => catalog.current(),
      googleUrl: GOOGLE_URL,
      client,
    });
    const answer = await handlers.get("gmail_send")?.({ to: "a@b.c", subject: "s", body: "b" });
    expect(answer?.isError).toBe(true);
    expect(answer?.text).toContain("Settings → Google Workspace");
  });

  test("bad arguments are explained before anything is called", async () => {
    const { catalog, client, calls } = await catalogOf(full);
    const handlers = googleHandlers({
      catalog: () => catalog.current(),
      googleUrl: GOOGLE_URL,
      client,
    });
    expect((await handlers.get("calendar_event")?.({ action: "update" }))?.text).toContain(
      "event_id",
    );
    expect((await handlers.get("gmail_read")?.({}))?.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  test("calendar_event notifies attendees unless told not to", () => {
    const curated = CURATED_GOOGLE_TOOLS.find((tool) => tool.spec.name === "calendar_event");
    const build = (args: Record<string, unknown>) => {
      const call = curated?.build({ action: "delete", event_id: "e1", ...args });
      if (!call || typeof call === "string") throw new Error(String(call));
      return call.arguments;
    };
    expect(build({}).send_updates).toBeUndefined();
    expect(build({ notify_attendees: true }).send_updates).toBe("all");
    expect(build({ notify_attendees: false }).send_updates).toBe("none");
  });
});

describe("a lost Google sign-in", () => {
  const AUTH_FAILURE =
    "Error calling tool 'get_events': invalid_grant: Token has been expired or revoked.";
  function failingClient(listing: ListedTool[]) {
    const client: McpClientPort = {
      async listTools() {
        return listing;
      },
      async callTool() {
        return { text: AUTH_FAILURE, isError: true };
      },
    };
    return client;
  }
  const port = () => {
    const lost: string[] = [];
    return {
      lost,
      publicOrigin: "https://letta.example",
      markLost: async (why: string) => {
        lost.push(why);
        return { email: "me@example.com" };
      },
    };
  };

  test("a curated tool tells the agent to send the user to reconnect", async () => {
    const client = failingClient(full);
    const catalog = new McpCatalog({ servers: async () => [google], client });
    await catalog.refresh();
    const lostAccess = port();
    const answer = await googleHandlers({
      catalog: () => catalog.current(),
      googleUrl: GOOGLE_URL,
      client,
      lostAccess,
    }).get("calendar_events")?.({});
    expect(answer?.isError).toBe(true);
    expect(answer?.text).toContain("https://letta.example/api/google/reconnect");
    expect(lostAccess.lost).toHaveLength(1);
  });

  test("so does mcp_call on the Google server, but not on another server", async () => {
    const other: McpServer = { name: "other", transport: "http", url: "http://other/mcp" };
    const client = failingClient(full);
    const catalog = new McpCatalog({ servers: async () => [google, other], client });
    await catalog.refresh();
    const lostAccess = port();
    const handlers = bridgeHandlers(catalog, client, { url: GOOGLE_URL, lostAccess });
    const onGoogle = await handlers.get("mcp_call")?.({
      tool: "mcp__google__get_events",
      arguments: {},
    });
    expect(onGoogle?.text).toContain("/api/google/reconnect");
    const onOther = await handlers.get("mcp_call")?.({
      tool: "mcp__other__get_events",
      arguments: {},
    });
    expect(onOther?.text).toContain("invalid_grant");
    expect(lostAccess.lost).toHaveLength(1);
  });
});

describe("the MCP bridge", () => {
  test("names follow upstream's mcp__<server>__<tool>, and the account parameter is hidden", async () => {
    const { catalog } = await catalogOf(full);
    const search = catalog.snapshot().tools.find((t) => t.tool === "search_gmail_messages");
    expect(search?.qualified).toBe("mcp__google__search_gmail_messages");
    expect(search?.readOnly).toBe(true);
    expect(Object.keys((search?.inputSchema.properties as object) ?? {})).not.toContain(
      "user_google_email",
    );
    expect(qualifiedName("my server", "x")).toBe("mcp__my_server__x");
    expect(
      publicSchema({
        type: "object",
        properties: { user_google_email: {}, a: {} },
        required: ["user_google_email", "a"],
      }),
    ).toEqual({
      type: "object",
      properties: { a: {} },
      required: ["a"],
    });
  });

  test("search ranks by what the tool does", async () => {
    const { catalog } = await catalogOf(full);
    const hits = searchCatalog(catalog.snapshot().tools, "gmail labels");
    expect(hits[0]?.tool).toMatch(/label/);
    expect(searchCatalog(catalog.snapshot().tools, "free busy calendar")[0]?.tool).toBe(
      "query_freebusy",
    );
  });

  test("mcp_call runs only read-only tools; writes go through mcp_call_write", async () => {
    const { catalog, client, calls } = await catalogOf(full);
    const handlers = bridgeHandlers(catalog, client);
    const refused = await handlers.get("mcp_call")?.({
      tool: "mcp__google__send_gmail_message",
      arguments: {},
    });
    expect(refused?.isError).toBe(true);
    expect(refused?.text).toContain("mcp_call_write");
    expect(calls).toEqual([]);
    expect(
      await handlers.get("mcp_call")?.({ tool: "list_gmail_labels", arguments: "{}" }),
    ).toEqual({
      text: "ran list_gmail_labels",
      isError: false,
    });
    expect(
      await handlers.get("mcp_call_write")?.({
        tool: "mcp__google__send_gmail_message",
        arguments: { to: "a@b.c" },
      }),
    ).toEqual({
      text: "ran send_gmail_message",
      isError: false,
    });
    expect(calls.map((c) => c[1])).toEqual(["list_gmail_labels", "send_gmail_message"]);
  });

  test("an unannotated tool counts as a write", async () => {
    const { catalog } = await catalogOf(full);
    expect(
      catalog.snapshot().tools.find((t) => t.tool === "get_gmail_attachment_content")?.readOnly,
    ).toBe(false);
  });

  test("describe and search speak in the names the model will call", async () => {
    const { catalog, client } = await catalogOf(full);
    const handlers = bridgeHandlers(catalog, client);
    const search = await handlers.get("mcp_search")?.({ query: "send email" });
    expect(search?.text).toContain("mcp__google__send_gmail_message");
    expect(search?.text).toContain("[writes]");
    const describe = await handlers.get("mcp_describe")?.({ tool: "mcp__google__get_events" });
    expect(describe?.text).toContain("read-only: run with mcp_call");
    expect(describe?.text).not.toContain("user_google_email");
    expect(resolveTool(catalog.snapshot().tools, "nope")).toContain("mcp_search");
  });

  test("no servers: the bridge says so instead of guessing", async () => {
    const { catalog, client } = await catalogOf(full, []);
    const answer = await bridgeHandlers(catalog, client).get("mcp_search")?.({ query: "x" });
    expect(answer).toEqual({ text: "No MCP servers are available right now.", isError: true });
  });

  test("stdio servers are not bridged", async () => {
    const { catalog } = await catalogOf(full, [
      { name: "local", transport: "stdio", command: "x" },
    ]);
    expect(catalog.snapshot().tools).toEqual([]);
  });

  test("a server that fails to list is reported and skipped", async () => {
    const client: McpClientPort = {
      async listTools() {
        throw new Error("connect ECONNREFUSED");
      },
      async callTool() {
        return { text: "", isError: false };
      },
    };
    const catalog = new McpCatalog({ servers: async () => [google], client });
    await catalog.refresh();
    expect(catalog.snapshot().tools).toEqual([]);
    expect(catalog.snapshot().failures.get("google")).toContain("ECONNREFUSED");
    expect(toCatalogTools(google, [])).toEqual([]);
  });
});

describe("per-agent Google access", () => {
  const accessFor = (agentId: string | null) =>
    agentId === "agent-off" ? "off" : agentId === "agent-read" ? "read" : "full";

  test("read-only hides exactly the curated writes; off hides them all", () => {
    expect(googleToolsHiddenAt("full")).toEqual([]);
    const writes = CURATED_GOOGLE_TOOLS.filter((c) => c.spec.approval === "ask").map(
      (c) => c.spec.name,
    );
    expect(googleToolsHiddenAt("read")).toEqual(writes);
    expect(googleToolsHiddenAt("read")).toContain("gmail_send");
    expect(googleToolsHiddenAt("off")).toEqual(CURATED_GOOGLE_TOOLS.map((c) => c.spec.name));
  });

  test("a curated call from a blocked agent is refused before Google is called", async () => {
    const { catalog, client, calls } = await catalogOf(full);
    const handlers = googleHandlers({
      catalog: () => catalog.current(),
      googleUrl: GOOGLE_URL,
      client,
      accessFor,
    });
    const send = { to: "a@b.c", subject: "s", body: "b" };
    const refused = await handlers.get("gmail_send")?.(send, { agentId: "agent-read" });
    expect(refused?.isError).toBe(true);
    expect(refused?.text).toContain("read-only");
    expect(
      (await handlers.get("gmail_search")?.({ query: "x" }, { agentId: "agent-off" }))?.isError,
    ).toBe(true);
    expect(calls).toEqual([]);
    expect(
      (await handlers.get("gmail_search")?.({ query: "x" }, { agentId: "agent-read" }))?.isError,
    ).toBe(false);
  });

  test("the bridge shows an agent only the Google tools it may use", async () => {
    const other: McpServer = { name: "notes", transport: "http", url: "http://notes/mcp" };
    const { catalog, client, calls } = await catalogOf(full, [google, other]);
    const tools = await catalog.current();
    const googleCount = tools.filter((t) => t.server.url === GOOGLE_URL).length;
    expect(toolsForAgent(tools, GOOGLE_URL, "full")).toHaveLength(tools.length);
    expect(toolsForAgent(tools, GOOGLE_URL, "off")).toHaveLength(tools.length - googleCount);
    expect(
      toolsForAgent(tools, GOOGLE_URL, "read").every((t) => t.readOnly || t.server === other),
    ).toBe(true);

    const handlers = bridgeHandlers(catalog, client, {
      url: GOOGLE_URL,
      lostAccess: { publicOrigin: "https://x", markLost: async () => null },
      accessFor,
    });
    const offCall = await handlers.get("mcp_call")?.(
      { tool: "mcp__google__list_gmail_labels" },
      { agentId: "agent-off" },
    );
    expect(offCall?.isError).toBe(true);
    const readWrite = await handlers.get("mcp_call_write")?.(
      { tool: "mcp__google__send_gmail_message", arguments: {} },
      { agentId: "agent-read" },
    );
    expect(readWrite?.isError).toBe(true);
    expect(calls).toEqual([]);
    const readRead = await handlers.get("mcp_call")?.(
      { tool: "mcp__google__list_gmail_labels" },
      { agentId: "agent-read" },
    );
    expect(readRead).toEqual({ text: "ran list_gmail_labels", isError: false });
  });
});
