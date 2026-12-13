/**
 * Where a count belongs, proved on the mount: "2 configured" sitting between the two
 * verbs of the toolbar said nothing about which list it counted, so the number is now
 * the `.count` of the group it counts and the bar is verbs only.
 *
 * The draft the sheet opens is checked in the same breath: its own group headings are
 * the grammar's, not a `.section-note` carrying an inline margin patch.
 *
 * The fake `fetch` answers `/api/mcp`; this mount opens a draft and never saves.
 */
import { afterEach, expect, test } from "bun:test";
import type { McpServerView } from "../lib/mcp.ts";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, settle } from "../test/harness.tsx";
import { McpEditor } from "./McpEditor.tsx";

const SERVERS: McpServerView[] = [
  { name: "duckduckgo", transport: "http", url: "http://ddg-mcp:8000/mcp", bearer: true },
  {
    name: "home-assistant",
    transport: "stdio",
    command: "uvx",
    args: ["mcp-homeassistant"],
    envNames: ["API_KEY"],
  },
];

const session = {
  ready: true,
  request: async () => ({}),
  send: () => {},
} as unknown as SessionApi;

async function setup(servers: McpServerView[] = SERVERS) {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ servers })) as unknown as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previousFetch;
  });

  const handle = await mount(<McpEditor session={session} />);
  await settle();

  return {
    handle,
    /** The group titles, without the `.count` each one may carry. */
    titles: (selector = ".pane-section-title") =>
      handle.all(selector).map((el) => {
        const count = el.querySelector(".count")?.textContent ?? "";
        return (el.textContent ?? "").replace(count, "").trim();
      }),
    row: (name: string) =>
      handle
        .all("ul.list > li")
        .find((el) => (el.textContent ?? "").includes(name))
        ?.closest(".pane-section") ?? null,
  };
}

const groupTitle = (el: Element | null) => {
  const title = el?.querySelector(".pane-section-title");
  const count = title?.querySelector(".count")?.textContent ?? "";
  return (title?.textContent ?? "").replace(count, "").trim();
};

test("the count is the group's, not the toolbar's", async () => {
  const f = await setup();

  // Two named groups, in order, and the old heading class is nowhere in the pane.
  expect(f.titles()).toEqual(["Configured", "Example"]);
  expect(f.handle.all(".section-note").length).toBe(0);
  expect(f.handle.all(".muted.small.pad").length).toBe(0);

  // The bar kept its verbs and gave up its number.
  const bar = f.handle.find(".pane-bar");
  expect(bar?.textContent).not.toMatch(/\d/);
  expect(bar?.textContent).not.toContain("configured");
  expect(f.handle.all(".pane-bar .link").length).toBe(2);
  // The lone refresh words itself (spec: worded where it stands alone).
  expect(bar?.textContent).toContain("Refresh servers");

  // The number is in the title of the group whose rows it counts.
  expect(f.handle.find(".pane-section-title .count")?.textContent).toBe("2");
  expect(groupTitle(f.row("duckduckgo"))).toBe("Configured");
  expect(groupTitle(f.row("home-assistant"))).toBe("Configured");

  // And the sheet's own groups are titled like groups, with no inline style anywhere.
  const edit = f.handle.all("button.link").find((el) => el.textContent?.trim() === "Edit");
  if (!edit) throw new Error("a server row offers no Edit");
  await settle(() => click(edit));
  expect(f.handle.find(".sheet")).not.toBe(null);
  expect(f.titles(".sheet-body .pane-section-title")).toEqual(["Authentication", "Custom headers"]);
  expect(f.handle.all(".sheet-body .pane-section-title").at(0)?.getAttribute("style")).toBe(null);
  expect(f.handle.all(".section-note").length).toBe(0);
  f.handle.unmount();

  // An empty list is an empty group, not a missing one: the count says zero.
  const empty = await setup([]);
  expect(empty.handle.find(".pane-section-title .count")?.textContent).toBe("0");
  expect(empty.handle.find("ul.list > li.muted.pad")?.textContent).toBe(
    "No MCP servers configured yet.",
  );
  empty.handle.unmount();
});
