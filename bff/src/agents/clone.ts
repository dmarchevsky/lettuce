/**
 * Creating an agent as a copy of another (`POST /api/agents/clone`, the New agent
 * dialog's "Copy an agent").
 *
 * The protocol has no clone verb, so this composes one from the commands it has:
 * `create_agent`, `agent_update`, `write_memory_file` and `delete_memory_file`. It runs
 * here rather than in the browser for two reasons: a backgrounded phone would leave half
 * an agent behind, and `read_memory_file` hands back markdown without its frontmatter,
 * while the BFF's own read-only memfs mount has the bytes.
 *
 * The source agent is only ever read. Every write and every delete names the id that was
 * just created, and an id equal to the source's is refused before anything is written.
 */

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  DEFAULT_MEMORY_CONSTRAINTS_CONFIG,
  validateMemoryFileFrontmatter,
  validateMemoryTreeConstraints,
} from "@letta-ai/letta-code/memory-constraints";
import type { Hono } from "hono";
import { errorMessage } from "../errors.ts";
import { MAX_UPLOAD_BYTES } from "../files/upload.ts";
import { type GitFailure, runGit, runGitBytes } from "../git/service.ts";
import type { RouteEnv } from "../route-env.ts";
import type { ActiveScope } from "../session/activity.ts";
import type { AgentAutoArchiveStore } from "./auto-archive.ts";
import { isAgentId } from "./id-list.ts";
import { usesCustomSystemPrompt } from "./managed-prompt.ts";
import type { AgentStepLimitStore } from "./step-limit.ts";
import { type AgentToolAccessStore, DEFAULT_TOOL_ACCESS } from "./tool-access.ts";

/**
 * The repo's own limits. Not copied because it cannot be: letta-code's pre-commit hook
 * refuses any commit touching it without a human's approval, so a copy runs under the
 * defaults, and an agent whose limits were raised past them is refused (`refuseUncopyable`).
 */
const PROTECTED_CONFIG = ".memfs.config.json";

/** `create_agent` seeds a memory repo, and a write is a git commit; both outlast a plain request. */
const SLOW_COMMAND_MS = 60_000;

const MAX_REASON_CHARS = 300;

/**
 * What one copy may hold in memory: two uploads' worth, which this process already allows.
 * One file is held to the upload cap itself (`files/upload.ts`), for the reason given there.
 */
const MAX_TOTAL_BYTES = 2 * MAX_UPLOAD_BYTES;
/** `<object> blob <size>` and two newlines, for SHA-256 object names too. */
const MAX_BATCH_HEADER_BYTES = 96;

const LINK_MODE = "120000";
const EXECUTABLE_MODE = "100755";

type Command = Record<string, unknown> & { type: string; request_id: string };

export interface CloneDeps {
  /** The permanent app-server connection. */
  request(command: Command, timeoutMs?: number): Promise<Record<string, unknown>>;
  isReady(): boolean;
  /** Where every agent's memory repo is mounted, read-only: `<root>/<agent-id>/memory`. */
  memfsRoot: string;
  /** letta-code's `settings.json`, which says whether an agent's system prompt is still managed. */
  settingsFile: string;
  toolAccess: AgentToolAccessStore;
  stepLimits: AgentStepLimitStore;
  autoArchive: AgentAutoArchiveStore;
  /** Makes a stored tool-access change live (the rendered mods). Rejects when it could not. */
  applyToolAccess(): Promise<unknown>;
  log(message: string): void;
}

export interface CloneRequest {
  source: string;
  name: string;
  /** Null keeps the source's model. */
  model: string | null;
}

export interface CloneResult {
  id: string;
  /** Memory entries left out: links, which may point at anything outside the repo. */
  notCopied: string[];
  /** Files that were executable: a memory write cannot say so. */
  notExecutable: string[];
  /**
   * Whether the copy reflects like the source. Read, never written: letta-code saves one
   * agent's reflection settings as the default of every agent without its own.
   */
  sameReflection: boolean;
}

export class CloneError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 502 = 502,
  ) {
    super(message);
  }
}

interface MemoryEntry {
  path: string;
  mode: string;
  object: string;
  size: number;
}

interface MemoryFile extends MemoryEntry {
  bytes: Buffer;
}

/** The files in a memory repo's last commit; `others` are links and nested repositories. */
async function listMemory(
  repo: string,
): Promise<
  { ok: true; files: MemoryEntry[]; others: string[] } | { ok: false; error: GitFailure }
> {
  const listed = await runGit(repo, ["ls-tree", "-r", "-l", "-z", "HEAD"]);
  if (!listed.ok) return listed;
  const files: MemoryEntry[] = [];
  const others: string[] = [];
  for (const line of listed.stdout.split("\0").filter(Boolean)) {
    const tab = line.indexOf("\t");
    const path = line.slice(tab + 1);
    const [mode = "", type, object = "", size] = line.slice(0, tab).split(/ +/);
    if (path === PROTECTED_CONFIG) continue;
    if (type !== "blob" || mode === LINK_MODE) others.push(path);
    else files.push({ path, mode, object, size: Number(size) });
  }
  return { ok: true, files, others };
}

/** `git cat-file --batch` output: for each object asked, a header line, its bytes, a newline. */
function splitBatch(output: Uint8Array, entries: MemoryEntry[]): MemoryFile[] {
  const buffer = Buffer.from(output.buffer, output.byteOffset, output.byteLength);
  let at = 0;
  return entries.map((entry) => {
    const start = buffer.indexOf(0x0a, at) + 1;
    const header = buffer.toString("utf8", at, start - 1);
    if (header !== `${entry.object} blob ${entry.size}`) {
      throw new CloneError(`Could not read ${entry.path}: git answered "${header}"`);
    }
    at = start + entry.size + 1;
    return { ...entry, bytes: buffer.subarray(start, start + entry.size) };
  });
}

/**
 * Indexes first, outermost first: letta-code refuses a file whose folder has no `MEMORY.md`
 * yet. Ignore rules last: git refuses to add a file they cover, unless it is there already.
 */
function writeOrder({ path: a }: MemoryEntry, { path: b }: MemoryEntry): number {
  const rank = (path: string) => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (name === "MEMORY.md") return path.split("/").length;
    return name === ".gitignore" ? Infinity : Number.MAX_SAFE_INTEGER;
  };
  const [left, right] = [rank(a), rank(b)];
  if (left !== right) return left < right ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

const megabytes = (bytes: number) => `${Math.ceil(bytes / (1024 * 1024))} MB`;

function unreadable(name: string, error: GitFailure): CloneError {
  if (error.kind === "busy" || error.kind === "timed-out") {
    return new CloneError(`${name}'s memory could not be read just now. Try again.`, 409);
  }
  if (error.kind === "unreadable" || error.kind === "git-unavailable") {
    return new CloneError(`Could not read ${name}'s memory: ${error.detail}`);
  }
  return new CloneError(`${name} has no memory to copy`, 409);
}

/**
 * The source's memory as of its last commit. Read from git's objects, not the working tree:
 * the tree also holds edits the agent has not committed and files its repo ignores.
 */
async function readSourceMemory(
  repo: string,
  name: string,
): Promise<{ files: MemoryFile[]; others: string[] }> {
  const listed = await listMemory(repo);
  if (!listed.ok) throw unreadable(name, listed.error);
  const { others } = listed;
  const entries = listed.files.sort(writeOrder);

  const large = entries.find((entry) => entry.size > MAX_UPLOAD_BYTES);
  if (large) {
    throw new CloneError(
      `${large.path} is ${megabytes(large.size)}; a file over ${megabytes(MAX_UPLOAD_BYTES)} cannot be copied.`,
      409,
    );
  }
  const total = entries.reduce((sum, entry) => sum + entry.size, 0);
  if (total > MAX_TOTAL_BYTES) {
    throw new CloneError(
      `${name}'s memory is ${megabytes(total)}; at most ${megabytes(MAX_TOTAL_BYTES)} can be copied.`,
      409,
    );
  }

  const read = await runGitBytes(repo, ["cat-file", "--batch"], {
    stdin: Buffer.from(entries.map((entry) => `${entry.object}\n`).join("")),
    maxBytes: total + entries.length * MAX_BATCH_HEADER_BYTES,
    timeoutMs: SLOW_COMMAND_MS,
  });
  if (!read.ok) throw unreadable(name, read.error);
  return { files: splitBatch(read.stdout, entries), others };
}

/**
 * Whether letta-code would take this memory into a new agent, asked with its own published
 * rules before one exists. Its pre-commit hook has the last word either way; asked first, the
 * answer names the file and the rule, where the hook's refusal reaches us as one vague line.
 *
 * Every new agent starts on the root layout and its `MEMORY.md` can never be removed again,
 * so an agent still on the older `system/` layout has no exact copy to offer.
 */
async function refuseUncopyable(files: MemoryFile[], name: string): Promise<void> {
  const contents = new Map(files.map((file) => [file.path, file.bytes]));
  if (!contents.has("MEMORY.md")) {
    throw new CloneError(
      `${name} still uses the older memory layout, which a new agent cannot be given.`,
      409,
    );
  }
  const errors = await validateMemoryTreeConstraints(
    {
      listFiles: async () => files.map(({ path }) => ({ path, mode: "100644" })),
      readFile: async (path) => contents.get(path) ?? null,
    },
    { config: DEFAULT_MEMORY_CONSTRAINTS_CONFIG, layout: "root-marker", requireRootMarker: true },
  );
  for (const { path, bytes } of files) {
    if (!path.endsWith(".md") || path.startsWith("skills/")) continue;
    errors.push(
      ...validateMemoryFileFrontmatter({
        path,
        content: bytes.toString("utf8"),
        previousContent: null,
        format: "memfs-v2",
      }),
    );
  }
  if (errors.length === 0) return;
  const more = errors.length > 1 ? ` (and ${errors.length - 1} more)` : "";
  throw new CloneError(
    `${name}'s memory breaks a rule every new agent is held to: ${errors[0]}${more}.`,
    409,
  );
}

function modelHandle(agent: Record<string, unknown>): string | null {
  return typeof agent.model === "string" && agent.model ? agent.model : null;
}

/** The first line of an upstream error: a refused commit carries the hook's whole report. */
function reason(response: Record<string, unknown> | undefined): string {
  const text = typeof response?.error === "string" ? response.error.trim() : "";
  if (!text) return "the app-server gave no reason";
  const line = text.replace(/\s+/g, " ");
  return line.length > MAX_REASON_CHARS ? `${line.slice(0, MAX_REASON_CHARS)}…` : line;
}

export async function cloneAgent(deps: CloneDeps, wanted: CloneRequest): Promise<CloneResult> {
  const send = async (
    what: string,
    type: string,
    body: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>> => {
    const command = { ...body, type, request_id: `bff-clone-${type}-${randomUUID()}` };
    const response = await deps.request(command, timeoutMs);
    if (response?.success !== true) throw new CloneError(`${what} failed: ${reason(response)}`);
    return response;
  };

  const retrieved = await deps.request({
    type: "agent_retrieve",
    request_id: `bff-clone-agent_retrieve-${randomUUID()}`,
    agent_id: wanted.source,
  });
  const source = retrieved?.agent as Record<string, unknown> | null | undefined;
  if (retrieved?.success !== true || !source) {
    throw new CloneError("The agent to copy no longer exists", 404);
  }
  const sourceName = typeof source.name === "string" && source.name ? source.name : wanted.source;

  // Read everything first: a source that cannot be read has then created nothing.
  const memory = await readSourceMemory(join(deps.memfsRoot, wanted.source, "memory"), sourceName);
  await refuseUncopyable(memory.files, sourceName);
  const customPrompt = await usesCustomSystemPrompt(deps.settingsFile, wanted.source, source);

  const model = wanted.model ?? modelHandle(source);
  const created = await send(
    "creating the agent",
    "create_agent",
    { personality: "blank", ...(model ? { model } : {}) },
    SLOW_COMMAND_MS,
  ).catch((error) => {
    // Refused, nothing exists. Unanswered, it may still be made, and there is no id to remove.
    if (error instanceof CloneError) throw error;
    throw new CloneError(
      `Could not copy ${sourceName}: ${errorMessage(error)}. An empty agent may still appear; delete it if it does.`,
    );
  });
  const id = created.agent_id;
  if (!isAgentId(id)) throw new CloneError("The agent was created without an id");
  // Never true of a working app-server, and the one mistake that would cost the source its
  // memory: from here on every write and delete names `id`.
  if (id === wanted.source) throw new CloneError("The app-server answered with the source agent");

  let wrote = false;
  try {
    // First, so the copy of a restricted agent is never an unrestricted one.
    if (deps.toolAccess.set(id, deps.toolAccess.get(wanted.source))) await deps.applyToolAccess();

    const body: Record<string, unknown> = { name: wanted.name };
    if (typeof source.description === "string") body.description = source.description;
    if (source.compaction_settings && typeof source.compaction_settings === "object") {
      body.compaction_settings = source.compaction_settings;
    }
    // Context window and thinking level: they are the model's, so another model gets its own.
    if (model === modelHandle(source) && source.model_settings) {
      body.model_settings = source.model_settings;
    }
    if (customPrompt) body.system = source.system;
    await send("copying the settings", "agent_update", { agent_id: id, body });

    deps.stepLimits.set(id, deps.stepLimits.get(wanted.source));
    const rule = deps.autoArchive.get(wanted.source);
    deps.autoArchive.set(id, { days: rule?.days ?? null, keepOpen: rule?.keepOpen ?? null });

    const commit = `Copied from ${sourceName}`;
    // What the blank preset seeded and the source does not have goes first, so it never
    // counts against the limit on the copy's core memory.
    const kept = new Set(memory.files.map((file) => file.path));
    const seeded = await listMemory(join(deps.memfsRoot, id, "memory"));
    if (!seeded.ok) throw new Error(`the new agent's memory is unreadable: ${seeded.error.detail}`);
    for (const { path } of seeded.files.filter((candidate) => !kept.has(candidate.path))) {
      await send(
        `removing ${path}`,
        "delete_memory_file",
        { agent_id: id, path, commit_message: commit },
        SLOW_COMMAND_MS,
      );
    }
    // One at a time: each is a commit in the same repo.
    for (const file of memory.files) {
      wrote = true;
      await send(
        `writing ${file.path}`,
        "write_memory_file",
        {
          agent_id: id,
          path: file.path,
          content: file.bytes.toString("base64"),
          encoding: "base64",
          commit_message: commit,
        },
        SLOW_COMMAND_MS,
      );
    }
  } catch (error) {
    const why = errorMessage(error);
    deps.log(`Agent copy: ${wanted.source} → ${id} failed: ${why}`);
    try {
      await send("removing it", "agent_delete", { agent_id: id });
    } catch (cleanup) {
      // It keeps the source's restrictions: the leftover is still an agent somebody can open.
      deps.log(`Agent copy: ${id} could not be removed: ${errorMessage(cleanup)}`);
      throw new CloneError(
        `Could not copy ${sourceName}: ${why}. An unfinished agent was left behind (${id}); delete it by hand.`,
      );
    }
    deps.toolAccess.set(id, { ...DEFAULT_TOOL_ACCESS });
    deps.stepLimits.set(id, null);
    deps.autoArchive.set(id, { days: null, keepOpen: null });
    // letta-code deletes the record, not the repo, and it is mounted read-only here.
    const left = wrote ? `; memory already copied stays on disk (${id})` : "";
    throw new CloneError(
      `Could not copy ${sourceName}: ${why}. The unfinished agent was removed${left}.`,
    );
  }

  deps.log(`Agent copy: ${wanted.source} → ${id}, ${memory.files.length} memory file(s)`);
  return {
    id,
    notCopied: memory.others,
    notExecutable: memory.files
      .filter((file) => file.mode === EXECUTABLE_MODE)
      .map((file) => file.path),
    sameReflection: await sameReflection(deps, wanted.source, id),
  };
}

/** Whether two agents reflect alike; false when that cannot be read, since it is then unknown. */
async function sameReflection(deps: CloneDeps, left: string, right: string): Promise<boolean> {
  const read = async (agentId: string): Promise<string | null> => {
    const response = await deps.request({
      type: "get_reflection_settings",
      request_id: `bff-clone-get_reflection_settings-${randomUUID()}`,
      runtime: { agent_id: agentId, conversation_id: "default" },
    });
    const settings = response?.reflection_settings as Record<string, unknown> | null | undefined;
    if (!settings) return null;
    const { trigger, step_count, merge, merge_instructions } = settings;
    return JSON.stringify([trigger, step_count, merge, merge_instructions]);
  };
  try {
    const source = await read(left);
    return source !== null && source === (await read(right));
  } catch {
    return false;
  }
}

export function registerAgentCloneRoutes<Env extends RouteEnv>(
  app: Hono<Env>,
  deps: CloneDeps,
): { active(): ActiveScope[] } {
  const running = new Set<ActiveScope>();
  app.post("/api/agents/clone", async (c) => {
    if (!deps.isReady()) return c.text("App-server is not connected", 503);
    const body = (await c.req.json().catch(() => null)) as {
      source?: unknown;
      name?: unknown;
      model?: unknown;
    } | null;
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const model = body?.model ?? null;
    if (!isAgentId(body?.source) || !name || (model !== null && typeof model !== "string")) {
      return c.text("Body must be { source: agent id, name: string, model?: string | null }", 400);
    }
    // One commit per memory file outlasts Bun's 10 s idle limit on a silent request. Known
    // limit: a proxy in front has its own (Cloudflare drops a silent request near 100 s), past
    // which the dialog shows an error while the copy finishes here.
    (c.env as { keepOpen?: () => void } | undefined)?.keepOpen?.();
    const scope = { agent_id: body.source, conversation_id: "copy" };
    running.add(scope);
    try {
      return c.json(await cloneAgent(deps, { source: body.source, name, model: model || null }));
    } catch (error) {
      return c.text(errorMessage(error), error instanceof CloneError ? error.status : 502);
    } finally {
      running.delete(scope);
    }
  });
  return { active: () => [...running] };
}
