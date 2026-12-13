/**
 * What Google Workspace reports about the grant, and where the rest of it lives:
 * the connected/lost line is the section's status line above two named groups —
 * Access (the switch and the four levels) and OAuth client (what it signs with) —
 * instead of a bolded sentence inside a form nobody titled.
 *
 * The fake `fetch` answers `/api/google` and `/api/native-tools`; a PUT would be
 * the record of a write, and this section writes nothing on its own.
 */
import { afterEach, expect, test } from "bun:test";
import type { GoogleStatus } from "../lib/google.ts";
import { click, mount, settle } from "../test/harness.tsx";
import { GoogleSection } from "./GoogleSection.tsx";
import { ToastLayer } from "./Toast.tsx";

interface Fixture {
  handle: Awaited<ReturnType<typeof mount>>;
  field(label: string): HTMLElement;
  enableToggle(): HTMLElement;
  groupOf(el: HTMLElement): string;
}

function status(over: Partial<GoogleStatus["settings"]> = {}): GoogleStatus {
  const permissions = { gmail: "readonly", calendar: null, tasks: null, contacts: null };
  return {
    settings: {
      enabled: true,
      clientId: "1234-abc.apps.googleusercontent.com",
      hasClientSecret: true,
      clientSource: "stored",
      permissions,
      grant: {
        email: "dima@example.com",
        scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
        requested: permissions,
        grantedAt: new Date().toISOString(),
      },
      effective: permissions,
      serving: true,
      needsReconnect: false,
      allowedRecipients: [],
      ...over,
    },
    sidecarUp: true,
    redirectUri: "https://lettuce.example/api/google/callback",
    writable: true,
  };
}

async function setup(over: Partial<GoogleStatus["settings"]> = {}): Promise<Fixture> {
  const body = status(over);

  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (url: unknown) => {
    if (String(url) === "/api/native-tools") {
      return Response.json({
        google: ["gmail_list", "gmail_read"],
        bridge: { servers: [], tools: 0, failures: {} },
      });
    }
    return Response.json(body);
  }) as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previousFetch;
  });

  const handle = await mount(
    <>
      <GoogleSection />
      <ToastLayer />
    </>,
  );
  await settle();

  return {
    handle,
    field: (label) =>
      handle.all("label.field").find((el) => (el.textContent ?? "").startsWith(label)) ??
      (() => {
        throw new Error(`no field labelled ${label}`);
      })(),
    enableToggle: () =>
      handle
        .all("button.menu-row")
        .find((el) => (el.textContent ?? "").includes("Allow agents to use Google")) ??
      (() => {
        throw new Error("no enable toggle");
      })(),
    groupOf: (el) =>
      (el.closest(".pane-section")?.querySelector(".pane-section-title")?.textContent ?? "").trim(),
  };
}

test("the grant line is the status line", async () => {
  const f = await setup();

  // Two named groups, each holding its own kind of control.
  expect(f.handle.all(".pane-section-title").map((el) => (el.textContent ?? "").trim())).toEqual([
    "Access",
    "OAuth client",
  ]);
  expect(f.groupOf(f.enableToggle())).toBe("Access");
  expect(f.groupOf(f.field("Gmail"))).toBe("Access");
  expect(f.groupOf(f.field("OAuth client ID"))).toBe("OAuth client");
  expect(f.handle.all(".section-note").length).toBe(0);

  // The grant is what the section reports, so it is the status line above the
  // groups — one line, not a bolded paragraph in the middle of the form.
  const line = f.handle.find(".pane-status");
  expect(line?.textContent).toContain("Connected as dima@example.com · agents have access");
  const flow = f.handle.all(".pane-status, .pane-section");
  expect(flow.indexOf(line as HTMLElement)).toBe(0);
  expect(line?.parentElement).toBe(f.handle.el);

  // A narrow grant's tool list reports beside it, in the same kind of line.
  expect(f.handle.all(".pane-status")[1]?.textContent).toContain("Agents' Google tools:");

  // And the lost grant is the failure shape: amber, with the one verb that fixes it.
  const lost = await setup({
    needsReconnect: true,
    grant: {
      email: "dima@example.com",
      scopes: [],
      requested: { gmail: null, calendar: null, tasks: null, contacts: null },
      grantedAt: new Date().toISOString(),
      lostAt: new Date().toISOString(),
    },
  });
  expect(lost.handle.find("p.warning")?.textContent).toContain("Access lost for dima@example.com");
  expect(lost.handle.byText("Reconnect Google")).not.toBeNull();
  expect(lost.handle.find(".pane-status")?.textContent).toContain("Agents' Google tools:");
  lost.handle.unmount();

  f.handle.unmount();
});

test("the grant's live levels are the fact rows of the group they describe", async () => {
  const f = await setup();

  // What is in force right now is a read-only fact per service, so it is the divided
  // fact-row shape every other section uses — not a plain bullet list among them.
  const rows = f.handle.all("ul.list > li.row-between.pad");
  expect(rows.map((el) => (el.textContent ?? "").trim())).toEqual([
    "GmailRead mail",
    "CalendarOff",
    "TasksOff",
    "ContactsOff",
  ]);
  expect(f.groupOf(rows[0] as HTMLElement)).toBe("Access");

  // And the section reports one line above its groups: the tools answer belongs under
  // the title it answers for, so two tinted bands never stack on the group's rule.
  const bands = f.handle.all(".pane-status");
  expect(bands.length).toBe(2);
  expect(bands[0]?.parentElement).toBe(f.handle.el);
  expect(f.groupOf(bands[1] as HTMLElement)).toBe("Access");

  f.handle.unmount();
});

test("the recipient list sits with the levels it limits", async () => {
  // A sending level is what makes the list mean something, so the fixture drafts one.
  const sending = {
    permissions: { gmail: "send", calendar: null, tasks: null, contacts: null },
    effective: { gmail: "send", calendar: null, tasks: null, contacts: null },
  } as Partial<GoogleStatus["settings"]>;
  const f = await setup(sending);

  // The list bounds who the levels above can reach, so it belongs to Access, not to
  // the OAuth client group beside it — the note in Access points "below" at it.
  const recipients = f.field("Allowed recipients");
  expect(f.groupOf(recipients)).toBe("Access");

  const group = recipients.closest(".pane-section") as HTMLElement;
  // The caution is the group's prose now, not a row among the fields: it is said once,
  // under the title, whatever the levels do below it.
  const prose = [...group.querySelectorAll(".section-copy")];
  expect(prose.some((el) => (el.textContent ?? "").startsWith("Mind what combines"))).toBe(true);
  const rows = [...group.querySelectorAll(".pad-x > *")];
  const buttons = rows.findIndex((el) => el.classList.contains("button-row"));
  expect(buttons).toBeGreaterThan(-1);
  expect(rows.indexOf(recipients)).toBeLessThan(buttons);

  // And it is still hidden while nothing on the section can reach an address.
  const quiet = await setup();
  expect(() => quiet.field("Allowed recipients")).toThrow();

  quiet.handle.unmount();
  f.handle.unmount();
});

test("the save row lives in the OAuth client group", async () => {
  const f = await setup();
  // Nothing differs, so there is no Save to place at all.
  expect(f.handle.button("Save")).toBeNull();

  // The draft is dirtied by the switch in Access, and the row that writes it still
  // belongs to the record it writes — the client fields — not to the group that moved.
  await click(f.enableToggle());
  const save = f.handle.button("Save");
  if (!save) throw new Error("dirtying the draft did not offer a Save");
  expect(f.groupOf(save)).toBe("OAuth client");

  const marker = save.parentElement?.querySelector("span");
  if (!marker) throw new Error("the Save has no marker beside it");
  expect(marker.textContent).toBe("Unsaved changes");
  expect(f.groupOf(marker)).toBe("OAuth client");

  f.handle.unmount();
});
