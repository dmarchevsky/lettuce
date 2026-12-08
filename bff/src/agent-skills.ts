import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { errorMessage } from "./errors.ts";

/** Where letta-code discovers global skills, inside the app-server container. */
export const GLOBAL_SKILLS_DIR = "/root/.letta/skills";

export interface SkillFile {
  /** Relative to the skills root, e.g. `serving-web-apps/SKILL.md`. */
  path: string;
  content: string;
}

/**
 * Every file of every skill under `root` — a skill being a directory with a
 * `SKILL.md`. Directories without one are ignored, so a stray folder never
 * becomes a half-installed skill.
 */
export function readSkillTree(root: string): SkillFile[] {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return [];
  }
  const files: SkillFile[] = [];
  for (const name of entries.sort()) {
    const dir = join(root, name);
    if (!statSync(dir).isDirectory()) continue;
    try {
      statSync(join(dir, "SKILL.md"));
    } catch {
      continue;
    }
    const walk = (current: string) => {
      for (const entry of readdirSync(current).sort()) {
        const full = join(current, entry);
        if (statSync(full).isDirectory()) walk(full);
        else files.push({ path: relative(root, full), content: readFileSync(full, "utf8") });
      }
    };
    walk(dir);
  }
  return files;
}

/**
 * Install the skills this repo ships into the app-server's global skills
 * directory, through the app-server itself.
 *
 * Not a bind mount: under the prod deploy manager, compose runs inside its own
 * container, so a relative bind source resolves to a path that exists there
 * but not on the host — the daemon mounted an empty directory and the skill
 * silently never reached any agent. Builds are unaffected (the context is
 * streamed), so the files travel in the bff image and are written with the
 * same `write_file` the MCP settings route uses, which creates the parent
 * directories. Runs on every upstream connect, so a deploy or an app-server
 * restart always leaves the shipped version in place — an agent's edit to
 * one of these files does not survive, by design.
 */
export async function installAgentSkills(
  files: readonly SkillFile[],
  write: (path: string, content: string) => Promise<void>,
  log: (message: string) => void,
  target: string = GLOBAL_SKILLS_DIR,
): Promise<number> {
  let installed = 0;
  for (const file of files) {
    const path = `${target}/${file.path}`;
    try {
      await write(path, file.content);
      installed += 1;
    } catch (error) {
      log(`Agent skill ${file.path} not installed: ${errorMessage(error)}`);
    }
  }
  if (files.length > 0) {
    const skills = new Set(files.map((f) => f.path.split("/")[0])).size;
    log(
      `Agent skills: installed ${installed} of ${files.length} file(s) across ${skills} skill(s)`,
    );
  }
  return installed;
}

/** The skill that teaches agents which ports the user's browser can reach. */
export const SERVING_WEB_APPS_SKILL = "serving-web-apps";

/**
 * What is written in its place when no port block is published.
 *
 * Replaced rather than skipped, because the upstream file protocol has no delete: a
 * copy installed while the block was on would keep telling every agent, forever, to
 * serve on ports that reach nobody. The name stays — a skill's frontmatter `name`
 * must match its directory — so this overwrites the old file instead of shadowing it.
 */
export const SERVING_WEB_APPS_OFF = `---
name: serving-web-apps
description: Load this BEFORE starting any web server, web app, API, dashboard or preview you think the user should open in a browser — this deployment publishes no ports for agent apps, so it says what to offer instead of starting a server the user cannot reach.
---

# Serving web apps is turned off on this deployment

This instance publishes **no ports** for apps an agent serves. A server you start is
reachable by you alone: the user cannot open it, whatever port you choose and whatever
address you bind it to.

So do not start one to show the user something. Instead:

1. **Say that, and offer what works here** — the file or directory in the workspace so
   they can run it, a screenshot, the transcript of what the page would have shown, a
   terminal demo, or a public URL when the content can live somewhere public.
2. **Name the switch** if they wanted the real thing: the operator sets
   \`AGENT_APPS_PUBLISHED=on\` in \`docker/.env\` (with \`AGENT_APP_PORTS\` for the range)
   and recreates the containers. Ask; do not assume.
3. **Never hand out a URL you have not been able to check from outside.** A link to
   \`http://localhost:3000\` or to a container address is a broken promise.
`;

/**
 * The shipped skill tree as it should reach the agents right now: as written when the
 * port block is published, with the serving skill replaced by its off stub when it is
 * not. Pure, so the swap is testable without an app-server to write to.
 */
export function skillsForAgentAppBlock(
  files: readonly SkillFile[],
  published: boolean,
): SkillFile[] {
  if (published) return [...files];
  const path = `${SERVING_WEB_APPS_SKILL}/SKILL.md`;
  return files.map((file) =>
    file.path === path ? { ...file, content: SERVING_WEB_APPS_OFF } : file,
  );
}
