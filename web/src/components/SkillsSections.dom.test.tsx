import { afterEach, expect, test } from "bun:test";
import type { SkillList, SkillSummary } from "../lib/skills.ts";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, settle } from "../test/harness.tsx";
import { GlobalSkills } from "./SkillsSections.tsx";

/**
 * The two verbs on a skill row, proved on the mount the panes actually render: the row opens the reader, and
 * the `Disable` beside it does not open anything on the way to disabling. Both panes share this row, so what
 * a press means here is what it means in Agent → Skills too.
 */

function row(over: Partial<SkillSummary> = {}): SkillSummary {
  return {
    id: "web-apps",
    name: "web-apps",
    description: "Serve apps",
    path: "/root/.letta/skills/web-apps/SKILL.md",
    source: "global",
    ...over,
  };
}

const previousFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = previousFetch;
});

function harness(skills: SkillSummary[]) {
  const calls = { content: [] as string[], requests: [] as [string, unknown][] };
  const session = {
    ready: true,
    request: async (type: string, body: unknown) => {
      calls.requests.push([type, body]);
      return { success: true };
    },
    send: () => {},
  } as unknown as SessionApi;

  const list: SkillList = { skills, errors: [] };
  globalThis.fetch = (async (url: unknown) => {
    const href = String(url);
    if (href.startsWith("/api/skills/content")) {
      const params = new URL(href.slice("/api/skills/content".length), "http://localhost")
        .searchParams;
      calls.content.push(`${params.get("id")}/${params.get("source")}`);
      return Response.json({
        id: params.get("id"),
        name: params.get("id"),
        source: params.get("source"),
        path: "/root/.letta/skills/web-apps/SKILL.md",
        frontmatter: [["name", params.get("id")]],
        body: "# Serving\n",
        shownBytes: 20,
        totalBytes: 20,
        truncated: false,
      });
    }
    return Response.json(list);
  }) as typeof globalThis.fetch;

  return { calls, handle: null as Awaited<ReturnType<typeof mount>> | null, session };
}

test("pressing a row asks the BFF for that skill's content and opens the reader", async () => {
  const ctx = harness([row()]);
  const handle = await mount(
    <GlobalSkills session={ctx.session} agentId="agent-local-1" cwd={null} version={0} />,
  );
  await settle();

  expect(handle.all(".skill-item")).toHaveLength(1);
  // No `aria-expanded` any more: the row is not an expander, it is the way into the file.
  expect(handle.find(".skill-main[aria-expanded]")).toBe(null);
  // And the expansion it replaced is gone rather than hidden behind the new verb: the row keeps its clamped
  // one-line description and no longer draws the path line that only appeared when a row was open.
  expect(handle.find(".skill-desc")?.textContent).toBe("Serve apps");
  expect(handle.find(".skill-main .skill-path")).toBe(null);

  const main = handle.find(".skill-main");
  if (!main) throw new Error("the skill row has no main button");
  await settle(() => click(main));

  expect(ctx.calls.content).toEqual(["web-apps/global"]);
  expect(handle.find(".sheet")).not.toBe(null);
  expect(handle.text(".sheet-head")).toContain("web-apps");
  await settle();
  expect(handle.text(".md-document")).toContain("Serving");
  handle.unmount();
});

test("pressing Disable disables and does not open the reader", async () => {
  const ctx = harness([row({ link: "web-apps" })]);
  const handle = await mount(
    <GlobalSkills session={ctx.session} agentId="agent-local-1" cwd={null} version={0} />,
  );
  await settle();

  const disable = handle.button("Disable");
  if (!disable) throw new Error("a linked global skill offers no Disable");
  await settle(() => click(disable));

  expect(ctx.calls.requests).toEqual([["skill_disable", { name: "web-apps" }]]);
  expect(ctx.calls.content).toEqual([]);
  expect(handle.find(".sheet")).toBe(null);
  handle.unmount();
});

test("a skill the BFF reinstalls itself offers no Disable, but still opens", async () => {
  const ctx = harness([row({ managedBy: "this app" })]);
  const handle = await mount(
    <GlobalSkills session={ctx.session} agentId="agent-local-1" cwd={null} version={0} />,
  );
  await settle();

  expect(handle.button("Disable")).toBe(null);
  expect(handle.text(".skill-title")).toContain("managed by this app");
  const main = handle.find(".skill-main");
  if (!main) throw new Error("the skill row has no main button");
  await settle(() => click(main));
  expect(handle.find(".sheet")).not.toBe(null);
  handle.unmount();
});
