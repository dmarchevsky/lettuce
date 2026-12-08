import { afterAll, describe, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  installAgentSkills,
  readSkillTree,
  SERVING_WEB_APPS_OFF,
  skillsForAgentAppBlock,
} from "./agent-skills.ts";

const root = mkdtempSync(join(tmpdir(), "agent-skills-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

mkdirSync(join(root, "serving-web-apps", "scripts"), { recursive: true });
writeFileSync(join(root, "serving-web-apps", "SKILL.md"), "---\nname: serving-web-apps\n---\n");
writeFileSync(join(root, "serving-web-apps", "scripts", "free-port.sh"), "echo 3000\n");
mkdirSync(join(root, "not-a-skill"));
writeFileSync(join(root, "not-a-skill", "notes.md"), "ignored");
writeFileSync(join(root, "README.md"), "ignored");

describe("readSkillTree", () => {
  test("every file of every directory that has a SKILL.md, and nothing else", () => {
    expect(readSkillTree(root).map((f) => f.path)).toEqual([
      "serving-web-apps/SKILL.md",
      "serving-web-apps/scripts/free-port.sh",
    ]);
  });

  test("a missing root is no skills, not a crash", () => {
    expect(readSkillTree(join(root, "absent"))).toEqual([]);
  });
});

describe("installAgentSkills", () => {
  test("writes each file under the global skills directory", async () => {
    const write = mock(async (_path: string, _content: string) => {});
    const count = await installAgentSkills(readSkillTree(root), write, () => {});
    expect(count).toBe(2);
    expect(write.mock.calls.map((c) => c[0])).toEqual([
      "/root/.letta/skills/serving-web-apps/SKILL.md",
      "/root/.letta/skills/serving-web-apps/scripts/free-port.sh",
    ]);
  });

  test("one failed write is logged and does not stop the rest", async () => {
    const logs: string[] = [];
    let first = true;
    const count = await installAgentSkills(
      readSkillTree(root),
      async () => {
        if (first) {
          first = false;
          throw new Error("app-server down");
        }
      },
      (m) => logs.push(m),
    );
    expect(count).toBe(1);
    expect(logs.some((m) => m.includes("not installed: app-server down"))).toBe(true);
  });
});

describe("the shipped skill set", () => {
  const serving = (files: { path: string; content: string }[]) =>
    files.find((f) => f.path === "serving-web-apps/SKILL.md")?.content;

  test("a published block installs serving-web-apps as written", () => {
    const files = skillsForAgentAppBlock(readSkillTree(root), true);
    expect(serving(files)).toBe("---\nname: serving-web-apps\n---\n");
    expect(files.map((f) => f.path)).toEqual(readSkillTree(root).map((f) => f.path));
  });

  test("an unpublished block replaces serving-web-apps with the stub naming the variable", () => {
    const files = skillsForAgentAppBlock(readSkillTree(root), false);
    const doc = serving(files);
    expect(doc).toBe(SERVING_WEB_APPS_OFF);
    // It says what to do instead of naming ports no agent can use, and names the
    // variable the operator sets. The frontmatter name still matches the directory,
    // which is what lets this overwrite the old copy instead of shadowing it.
    expect(doc).toContain("AGENT_APPS_PUBLISHED=on");
    expect(doc).toContain("name: serving-web-apps");
    expect(doc).not.toMatch(/:\d{4,5}\b.*reachable/);
    // Same files, same order — only that one document's content differs.
    expect(files.map((f) => f.path)).toEqual(readSkillTree(root).map((f) => f.path));
  });

  test("the skill that ships names the variable rather than a fixed range", () => {
    const shipped = readSkillTree(new URL("../../docker/agent-skills", import.meta.url).pathname);
    const doc = serving(shipped) ?? "";
    expect(doc).toContain("$AGENT_APP_PORTS");
    expect(doc).not.toMatch(/range \$AGENT_APP_PORTS \(3000-3099\)/);
  });
});
