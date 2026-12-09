/**
 * Reading one skill's own `SKILL.md`, so the UI can show more than its front matter.
 *
 * The route that uses this takes **no path** — a browser names a skill by the `id` and `source` the list
 * already showed it, and the file is whatever this flow's own discovery resolved for that pair. That is the
 * whole confinement: the client never names a file, and discovery only ever descends from the roots it is
 * allowed to read (`bff/src/skills/discovery.ts`).
 *
 * The checks after that are the belt, and their order is the property (the same reasoning as
 * `bff/src/files/delete.ts:95-99`): lexical before any filesystem call, resolve, then re-check the *resolved*
 * path before anything is read.
 *
 * What makes this app different from a plain file reader is that a global skill IS a symlink: `skill_enable`
 * links a directory into `/root/.letta/skills` and `skill_disable` refuses anything that is not a link
 * (`letta-code/src/websocket/listener/commands/skills-agents.ts:120,179`). So "no symlinks under a skills
 * root" — the `files/delete.ts` shape over `session/symlink-guard.ts` — would refuse every enabled skill in
 * the app. The rule here is the weaker, correct one: a link is fine while the resolved file stays inside a
 * skills root, and a link that points out (an agent can plant one: shells are unconfined and the state tree is
 * its own) is refused unread.
 */

import { posix } from "node:path";
import {
  AGENTS_DIR,
  BUNDLED_SKILLS_DIR,
  type DiscoveredSkill,
  GLOBAL_SKILLS_DIR,
  MEMFS_DIR,
  type SkillFs,
  type SkillSource,
} from "./discovery.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { WORKSPACE_ROOT } from "./service.ts";

/**
 * How much of a `SKILL.md` reaches the browser. Skill files are a few kilobytes apiece (the seven this repo
 * ships are 2–9 KB), so anything past this is an accident or an agent's scratchpad, and a pane that hangs
 * rendering a megabyte of markdown is the failure to avoid. What is shown is announced with what was cut —
 * see `web/src/components/SkillReader.tsx` — so a wrong number here is visible rather than silent.
 */
export const MAX_SKILL_FILE_BYTES = 64 * 1024;

const SOURCES: SkillSource[] = ["bundled", "global", "agent", "project"];

/** A name that cannot name a skill, or a resolved file outside the roots: nothing was read. */
export class SkillContentRefusedError extends Error {}

/** Nothing to show: the skill is not in this scope's list, or its file is not there any more. */
export class SkillContentMissingError extends Error {}

export interface SkillContent {
  id: string;
  name: string;
  source: SkillSource;
  /** The file that was read, exactly as discovery reported it. */
  path: string;
  /** Front matter as ordered pairs, in the file's own order, so nothing is hidden by a chosen subset. */
  frontmatter: [string, string][];
  /** Everything after the front matter — the body — already cut at `MAX_SKILL_FILE_BYTES`. */
  body: string;
  /** Bytes of the file this answer carries. */
  shownBytes: number;
  /** Bytes the file really is. */
  totalBytes: number;
  truncated: boolean;
}

export interface SkillContentDeps {
  /** The same call `/api/skills` makes: one agent's whole list, bundled cached per connection. */
  list(agentId: string, cwd?: string | null): Promise<{ skills: DiscoveredSkill[] }>;
  /** Which filesystem a scope lives on: bundled is the app-server image, everything else the BFF's mounts. */
  fsFor(source: SkillSource): SkillFs;
}

export interface SkillContentQuery {
  agentId: string;
  cwd?: string | null;
  id: string;
  source: string;
}

/** The roots each scope may resolve under, so an id cannot borrow another scope's file. */
function rootsFor(source: SkillSource, agentId: string, cwd: string): string[] {
  if (source === "global") return [GLOBAL_SKILLS_DIR];
  if (source === "bundled") return [BUNDLED_SKILLS_DIR];
  if (source === "agent") {
    return [`${AGENTS_DIR}/${agentId}/memory/skills`, `${MEMFS_DIR}/${agentId}/memory/skills`];
  }
  return [`${cwd}/.skills`, `${cwd}/.agents/skills`];
}

/**
 * Every root the BFF is allowed to read skills from — the re-check after a link is followed.
 *
 * `/work` is here because that is where a `skill_enable`d directory normally lives: the link is in the global
 * root and the files are under `/work`, and refusing that would refuse the feature.
 */
const ALLOWED_ROOTS = [
  GLOBAL_SKILLS_DIR,
  AGENTS_DIR,
  MEMFS_DIR,
  WORKSPACE_ROOT,
  BUNDLED_SKILLS_DIR,
];

function under(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

function underAny(path: string, roots: string[]): boolean {
  return roots.some((root) => under(path, root));
}

/** Refuse anything that could not have come from discovery, before touching a filesystem. */
function guardLexical(rawPath: string, source: SkillSource, agentId: string, cwd: string): string {
  if (rawPath.includes("\0"))
    throw new SkillContentRefusedError("The skill's path contains a null byte.");
  if (!posix.isAbsolute(rawPath)) {
    throw new SkillContentRefusedError(`The skill's path is not absolute: ${rawPath}`);
  }
  const resolved = posix.normalize(rawPath);
  if (resolved !== rawPath) {
    throw new SkillContentRefusedError(`The skill's path is not in its normal form: ${rawPath}`);
  }
  if (!isSkillFile(resolved)) {
    throw new SkillContentRefusedError(`Only a SKILL.md can be read: ${resolved}`);
  }
  if (!underAny(resolved, rootsFor(source, agentId, cwd))) {
    throw new SkillContentRefusedError(
      `${resolved} is not inside the ${source} skills root — nothing was read.`,
    );
  }
  return resolved;
}

function isSkillFile(path: string): boolean {
  return (path.split("/").pop() ?? "").toUpperCase() === "SKILL.MD";
}

/** What a refused id is called, said in the grammar the sentence needs rather than by string arithmetic. */
interface IdWords {
  readonly required: string;
  readonly nul: string;
  readonly names: string;
}
const SKILL_ID: IdWords = {
  required: "A skill id is required.",
  nul: "The skill id contains a null byte.",
  names: "a skill",
};
const AGENT_ID: IdWords = {
  required: "An agent id is required.",
  nul: "The agent id contains a null byte.",
  names: "an agent",
};

/** The client-named `id` has to be a discovery id: a relative path fragment, never a path of its own. */
function guardId(rawId: string, words: IdWords = SKILL_ID): string {
  if (!rawId || rawId.length > 256) throw new SkillContentRefusedError(words.required);
  if (rawId.includes("\0")) throw new SkillContentRefusedError(words.nul);
  if (posix.isAbsolute(rawId) || rawId.split("/").includes("..")) {
    throw new SkillContentRefusedError(`"${rawId}" cannot name ${words.names}.`);
  }
  return rawId;
}

async function readBounded(
  fs: SkillFs,
  path: string,
): Promise<{ text: string; totalBytes: number }> {
  if (fs.readBounded) return fs.readBounded(path, MAX_SKILL_FILE_BYTES);
  // The upstream fs has no bounded read: a bundled file is image content nobody grows at run time, so the
  // cap is applied after the fact rather than at the syscall.
  const text = await fs.read(path);
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= MAX_SKILL_FILE_BYTES) return { text, totalBytes: bytes };
  const buf = Buffer.from(text, "utf8").subarray(0, MAX_SKILL_FILE_BYTES);
  let cut = new TextDecoder("utf-8", { fatal: false }).decode(buf);
  if (cut.endsWith("\uFFFD")) cut = cut.slice(0, -1);
  return { text: cut, totalBytes: bytes };
}

/** Front matter as ordered pairs. A YAML sequence becomes one comma-joined line: the reader shows text. */
function pairs(frontmatter: Record<string, string | string[]>): [string, string][] {
  return Object.entries(frontmatter).map(([key, value]): [string, string] => [
    key,
    Array.isArray(value) ? value.join(", ") : value,
  ]);
}

export async function readSkillContent(
  deps: SkillContentDeps,
  query: SkillContentQuery,
): Promise<SkillContent> {
  const id = guardId(query.id);
  const source = query.source as SkillSource;
  if (!SOURCES.includes(source)) {
    throw new SkillContentRefusedError(`Unknown skill source: ${query.source}`);
  }
  // The same default the list route uses, so a query and the list it came from walk the same roots. The
  // agent id is guarded here too, not only on the route: it is interpolated into a root, and a `../`-shaped
  // one would widen that root to the filesystem instead of narrowing it.
  const agentId = guardId(query.agentId, AGENT_ID);
  const cwd = query.cwd ? posix.normalize(query.cwd) : `${WORKSPACE_ROOT}/${agentId}`;
  // `SkillCatalog.list` refuses a working directory outside the agent workspaces, and this guard is the same
  // rule rather than a second opinion: a caller that went straight here would otherwise get project roots
  // picked by whoever set `cwd`.
  if (!under(cwd, WORKSPACE_ROOT)) {
    throw new SkillContentRefusedError(`The working directory must be inside ${WORKSPACE_ROOT}.`);
  }

  const { skills } = await deps.list(agentId, query.cwd);
  const skill = skills.find((one) => one.id === id && one.source === source);
  if (!skill) {
    throw new SkillContentMissingError(`No ${source} skill named "${id}" is in this agent's list.`);
  }

  const path = guardLexical(skill.path, source, agentId, cwd);
  const fs = deps.fsFor(source);

  let real: string;
  try {
    real = posix.normalize(await fs.realpath(path));
  } catch (error) {
    throw new SkillContentMissingError(cannotRead(skill.path, error));
  }
  if (!underAny(real, ALLOWED_ROOTS)) {
    throw new SkillContentRefusedError(
      `${skill.path} resolves to ${real}, outside the folders this app reads skills from — nothing was read.`,
    );
  }
  // Re-checked after the resolve, because a link can point at anything: what is read is a skill file in a
  // skills root, not merely whatever the link happened to reach.
  if (!isSkillFile(real)) {
    throw new SkillContentRefusedError(
      `${skill.path} resolves to ${real}, which is not a SKILL.md — nothing was read.`,
    );
  }

  let text: string;
  let totalBytes: number;
  try {
    ({ text, totalBytes } = await readBounded(fs, real));
  } catch (error) {
    throw new SkillContentMissingError(cannotRead(skill.path, error));
  }

  // A truncated head whose front matter never closed has no fence to match, so `parseFrontmatter` hands the
  // whole prefix back as the body: you read from the top of the file instead of getting an empty pane.
  const { frontmatter, body } = parseFrontmatter(text);
  const shownBytes = Buffer.byteLength(text, "utf8");
  return {
    id: skill.id,
    name: skill.name,
    source,
    path: skill.path,
    frontmatter: pairs(frontmatter),
    body,
    shownBytes,
    totalBytes,
    truncated: totalBytes > shownBytes,
  };
}

function cannotRead(path: string, error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return `Could not read the skill's SKILL.md at ${path} (${reason}). It was removed, or it is a link to a directory that is gone.`;
}
