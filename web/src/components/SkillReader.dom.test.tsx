import { afterEach, expect, test } from "bun:test";
import type { SkillContent, SkillSummary } from "../lib/skills.ts";
import { click, mount, settle } from "../test/harness.tsx";
import { SkillReader } from "./SkillReader.tsx";

/**
 * What the skill reader shows — a mount plus a fetch, so no source read can settle any of it: that the front
 * matter is metadata rather than a YAML wall, that the body is rendered markdown (and cannot inject markup),
 * that a cut file says so, and that a missing file says so too instead of showing nothing.
 */

const skill: SkillSummary = {
  id: "web-apps",
  name: "web-apps",
  description: "Serve apps",
  path: "/root/.letta/skills/web-apps/SKILL.md",
  source: "global",
};

function content(over: Partial<SkillContent> = {}): SkillContent {
  return {
    id: "web-apps",
    name: "web-apps",
    source: "global",
    path: skill.path,
    frontmatter: [
      ["name", "web-apps"],
      ["description", "Serve apps"],
    ],
    body: "# Serving\n\nRun it behind the **tunnel**.\n",
    shownBytes: 80,
    totalBytes: 80,
    truncated: false,
    ...over,
  };
}

const previousFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = previousFetch;
});

function answerWith(body: unknown, ok = true): void {
  const next = async () =>
    ok
      ? Response.json(body)
      : new Response(String(body), {
          status: 404,
          statusText: "Not found",
        });
  globalThis.fetch = next as unknown as typeof globalThis.fetch;
}

test("the front matter renders as metadata and the body renders as markdown", async () => {
  answerWith(content());
  const handle = await mount(
    <SkillReader skill={skill} agentId="agent-local-1" cwd={null} onClose={() => {}} />,
  );
  await settle();

  // Which skill, and from where — pinned above the scrolling document.
  expect(handle.text(".skill-doc-meta")).toContain("/root/.letta/skills/web-apps");
  expect(handle.text(".skill-doc-meta")).toContain("Global");

  // Front matter as a key/value block, every key the file carried.
  const terms = handle.all(".skill-fm dt").map((el) => el.textContent?.trim());
  expect(terms).toEqual(["name", "description"]);
  expect(handle.find(".skill-fm dd")?.textContent).toBe("web-apps");
  // The description the row clamps to one line is here in full: the reader is where the rest of it lives.
  expect(handle.text(".skill-fm")).toContain("Serve apps");
  // Not a `---` fence rendered as two rules around YAML noise.
  expect(handle.text(".md-document")).not.toContain("---");

  // The body is markdown: a heading is a heading, emphasis is emphasis.
  expect(handle.find(".md-document h1")?.textContent).toBe("Serving");
  expect(handle.find(".md-document strong")?.textContent).toBe("tunnel");

  expect(handle.find(".sheet-status")).toBe(null);
  handle.unmount();
});

test("raw HTML in a skill body renders as text, not markup", async () => {
  answerWith(
    content({ body: "# Serving\n\n<img src=x onerror=alert(1)> <script>alert(2)</script>\n" }),
  );
  const handle = await mount(
    <SkillReader skill={skill} agentId="agent-local-1" cwd={null} onClose={() => {}} />,
  );
  await settle();

  expect(handle.find(".md-document img")).toBe(null);
  expect(handle.find(".md-document script")).toBe(null);
  expect(handle.text(".md-document")).toContain("onerror=alert(1)");
  handle.unmount();
});

test("the strip names the file that was read, not the row that was pressed", async () => {
  // A list is a snapshot: a skill `skill_enable`d from a new directory since the list was drawn has moved,
  // and the strip has to describe the file behind the answer rather than the stale row behind the sheet.
  answerWith(content({ path: "/work/shared-skills/web-apps/SKILL.md" }));
  const handle = await mount(
    <SkillReader skill={skill} agentId="agent-local-1" cwd={null} onClose={() => {}} />,
  );
  await settle();
  expect(handle.text(".skill-doc-meta")).toContain("/work/shared-skills/web-apps");
  expect(handle.text(".skill-doc-meta")).not.toContain("/root/.letta/skills");
  handle.unmount();
});

test("the truncation line appears only when the file was cut", async () => {
  answerWith(content({ truncated: true, shownBytes: 65_536, totalBytes: 420_864 }));
  const handle = await mount(
    <SkillReader skill={skill} agentId="agent-local-1" cwd={null} onClose={() => {}} />,
  );
  await settle();

  // Outside the scroll region on purpose: a cut nobody can see reads as "this is the file". The spec quotes
  // this sentence, so it is pinned whole rather than by the two numbers inside it.
  expect(handle.text(".sheet-status")).toBe(
    "Only its first 64 KB were read, of 411 KB in the file.",
  );
  handle.unmount();
});

test("the failure names the path it tried instead of showing an empty pane", async () => {
  answerWith(
    "Could not read the skill's SKILL.md at /root/.letta/skills/web-apps/SKILL.md (ENOENT). It was removed, or it is a link to a directory that is gone.",
    false,
  );
  const handle = await mount(
    <SkillReader skill={skill} agentId="agent-local-1" cwd={null} onClose={() => {}} />,
  );
  await settle();

  expect(handle.find(".warning")).not.toBe(null);
  expect(handle.text(".warning")).toContain("/root/.letta/skills/web-apps/SKILL.md");
  // The strip still says which skill this is, and the ✕ is still there to get out.
  expect(handle.text(".skill-doc-meta")).toContain("Global");
  expect(handle.find(".sheet-close")).not.toBe(null);
  handle.unmount();
});

test("closing is a press, and it belongs to the caller", async () => {
  let closed = 0;
  answerWith(content());
  const handle = await mount(
    <SkillReader
      skill={skill}
      agentId="agent-local-1"
      cwd={null}
      onClose={() => {
        closed += 1;
      }}
    />,
  );
  await settle();
  const close = handle.find(".sheet-close");
  if (!close) throw new Error("the reader has no close button");
  await settle(() => click(close));
  expect(closed).toBe(1);
  handle.unmount();
});
