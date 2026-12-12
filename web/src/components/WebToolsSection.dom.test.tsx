/**
 * Settings → Web search, mounted: what the sidecars answer is the section's status line,
 * and everything else sits under one of the two group titles.
 *
 * Before the grammar the backends' answer was a bare `p.small pad` sentence under a
 * switch, which read as more prose than report; the test pins the line, its place above
 * the groups, and that a test answer lands inside the group whose verb produced it.
 *
 * The fake `fetch` answers the three routes the section uses; the PUT would be the
 * record of a write and this mount writes nothing.
 */
import { afterEach, expect, test } from "bun:test";
import { mount, settle, type } from "../test/harness.tsx";
import { WebToolsSection } from "./WebToolsSection.tsx";

interface Fixture {
  handle: Awaited<ReturnType<typeof mount>>;
  field(label: string): HTMLElement;
  toggle(): HTMLElement;
  groupOf(el: HTMLElement): string;
}

async function setup(): Promise<Fixture> {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init?: { method?: string }) => {
    const href = String(url);
    if (href === "/api/web-tools/settings") {
      return Response.json({ settings: { enabled: true }, mod: "reloaded" });
    }
    if (href === "/api/web-tools/status") {
      return Response.json({ searxng: "up", ddg: "down", modErrors: [], modInstalled: true });
    }
    if (href === "/api/web-tools/test") {
      return Response.json({ text: "1. Redmond rain again", isError: false });
    }
    throw new Error(`unexpected ${init?.method ?? "GET"} ${href}`);
  }) as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previousFetch;
  });

  const handle = await mount(<WebToolsSection />);
  await settle();

  return {
    handle,
    field: (label) =>
      handle.all("label.field").find((el) => (el.textContent ?? "").startsWith(label)) ??
      (() => {
        throw new Error(`no field labelled ${label}`);
      })(),
    toggle: () =>
      handle
        .all("button.menu-row")
        .find((el) => (el.textContent ?? "").includes("Native web search and page reading")) ??
      (() => {
        throw new Error("no enable toggle");
      })(),
    groupOf: (el) =>
      (el.closest(".pane-section")?.querySelector(".pane-section-title")?.textContent ?? "").trim(),
  };
}

test("the sidecar answer is the status line", async () => {
  const f = await setup();

  // Two named groups, and none of them headed the old way.
  expect(f.handle.all(".pane-section-title").map((el) => (el.textContent ?? "").trim())).toEqual([
    "Tools",
    "Test search",
  ]);
  expect(f.handle.all(".section-note").length).toBe(0);
  expect(f.handle.all(".muted.small.pad").length).toBe(0);

  // Which group a control belongs to is the DOM, not the eye.
  expect(f.groupOf(f.toggle())).toBe("Tools");
  expect(f.groupOf(f.field("Query"))).toBe("Test search");

  // What the backends said is the status line, above the groups it reports on, and
  // it is the line of that kind rather than a sentence among the prose.
  const line = f.handle.find(".pane-status");
  expect(line?.textContent).toContain("Search (SearXNG): answering");
  expect(line?.textContent).toContain("(DuckDuckGo): not answering");
  expect(line?.getAttribute("role")).toBe("status");
  expect(f.handle.all(".pane-status")).toEqual([line as HTMLElement]);
  const flow = f.handle.all(".pane-status, .pane-section");
  expect(flow.indexOf(line as HTMLElement)).toBe(0);
  expect(line?.parentElement).toBe(f.handle.el);

  // The test answer stays in the group whose verb asked for it.
  await type(f.field("Query").querySelector("input") as HTMLInputElement, "redmond weather");
  const search = f.handle.button("Search");
  if (!search) throw new Error("no Search button");
  await settle(() => search.click());
  const answer = f.handle.find("pre.tool-args");
  expect(answer?.textContent).toContain("Redmond rain again");
  expect(f.groupOf(answer as HTMLElement)).toBe("Test search");

  f.handle.unmount();
});
