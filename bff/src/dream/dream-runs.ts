/**
 * The dream service: what a prepare guarantees, what the status line reports.
 *
 * The BFF never runs the dream itself (design.md D1 — it cannot spawn inside
 * the app-server container). It composes the fixed files (`run-script.ts`),
 * keeps the cron task (`schedule.ts`), and reads the truth back from the tree
 * the script writes: the per-agent lock and each run's `result.json`.
 *
 * All upstream calls go through the injected `request` port — `index.ts` wires
 * it to the permanent connection; tests fake it. The module never imports the
 * live connection, which would be an import cycle and untestable.
 */

import { spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isAgentId } from "../agents/id-list.ts";
import { carrierBrief, dreamDir, ensureDreamScript, scriptPath } from "./run-script.ts";
import { type DreamScheduleRead, readScheduleMode, setDreamSchedule } from "./schedule.ts";

export type DreamRequest = (
  command: Record<string, unknown> & { type: string; request_id: string },
) => Promise<Record<string, unknown>>;

/** Resolves true when the lock is held. Injectable so tests are deterministic. */
export type LockProbe = (lockPath: string) => Promise<boolean>;

export type DreamState = "idle" | "running" | "completed" | "failed" | "stopped" | "busy";

export interface DreamOutcome {
  conversations: number;
  filesCommitted: number;
  /** The run directory's UTC stamp as ISO 8601; null when the name is unparseable. */
  at: string | null;
  carrier: string;
  error?: string;
}

export interface DreamStatus {
  state: DreamState;
  outcome?: DreamOutcome;
  schedule: DreamScheduleRead;
}

export interface DreamServiceDeps {
  /** The task-logs root (`TASK_LOG_DIR` default). */
  root: string;
  request: DreamRequest;
  lockProbe?: LockProbe;
  log?: (message: string) => void;
}

/**
 * `flock -n <lock> -c true`: exit 1 means held. Exit 0 means free (a missing
 * lock file is created by flock(1) and reads free, which is the truth at that
 * moment), and a missing `flock` or any spawn failure reads free — the point is
 * that a crashed or half-provisioned run never sticks the state at "running".
 */
export const flockLockProbe: LockProbe = (lockPath) =>
  new Promise((resolve) => {
    const child = spawn("flock", ["-n", lockPath, "-c", "true"], { stdio: "ignore" });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 1));
  });

let requestCounter = 0;
const defaultNewRequestId = () => {
  requestCounter += 1;
  return `${Date.now().toString(36)}-${requestCounter}`;
};

async function retrieveAgentName(request: DreamRequest, agentId: string): Promise<string | null> {
  const response = await request({
    type: "agent_retrieve",
    request_id: `bff-dream-agent-${defaultNewRequestId()}`,
    agent_id: agentId,
  });
  if (response?.success === false) return null;
  const agent = response?.agent as { name?: unknown } | undefined;
  return typeof agent?.name === "string" && agent.name !== "" ? agent.name : null;
}

interface ResultRecord {
  runDir: string;
  carrier: string;
  status: string;
  conversations: number;
  filesCommitted: number;
  error?: string;
}

/** The run-directory stamp (`20260102T040000Z-12`) as an ISO date, or null. */
function runStampIso(runDir: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/.exec(runDir);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null;
}

/** Newest `runs/<utc>-<pid>/result.json` under the agent's dream dir, if any. */
async function newestResult(
  root: string,
  agentId: string,
  options: { skipBusy?: boolean } = {},
): Promise<ResultRecord | null> {
  const runsDir = join(dreamDir(root, agentId), "runs");
  let names: string[];
  try {
    names = (await readdir(runsDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return null;
  }
  for (let i = names.length - 1; i >= 0; i -= 1) {
    const runName = names[i];
    if (!runName) continue;
    try {
      const raw = JSON.parse(await readFile(join(runsDir, runName, "result.json"), "utf8")) as {
        carrier?: unknown;
        status?: unknown;
        conversations?: unknown;
        files_committed?: unknown;
        error?: unknown;
      };
      if (typeof raw?.status !== "string") continue;
      if (options.skipBusy && raw.status === "busy") continue;
      return {
        runDir: runName,
        carrier: typeof raw.carrier === "string" ? raw.carrier : "manual",
        status: raw.status,
        conversations: Number(raw.conversations) || 0,
        filesCommitted: Number(raw.files_committed) || 0,
        ...(typeof raw.error === "string" ? { error: raw.error } : {}),
      };
    } catch {}
  }
  return null;
}

export interface DreamService {
  readonly root: string;
  agentName(agentId: string): Promise<string | null>;
  /** The `POST …/dream/run` half that is not route plumbing; `locked` maps to 409. */
  prepare(
    agentId: string,
  ): Promise<
    | { ok: true; scriptPath: string; prompt: string; description: string }
    | { ok: false; reason: "locked" }
  >;
  setSchedule(agentId: string, mode: "off" | "weekly" | "daily"): Promise<void>;
  status(agentId: string): Promise<DreamStatus>;
}

export function createDreamService(deps: DreamServiceDeps): DreamService {
  const lockPath = (agentId: string) => join(deps.root, "dream", agentId, "lock");
  const lockHeld = deps.lockProbe ?? flockLockProbe;
  const scheduleDeps = { request: deps.request, newRequestId: defaultNewRequestId };

  return {
    root: deps.root,

    agentName: (agentId) => retrieveAgentName(deps.request, agentId),

    async prepare(agentId) {
      if (!isAgentId(agentId)) throw new Error("Not an agent id");
      if (await lockHeld(lockPath(agentId))) return { ok: false, reason: "locked" };
      // Rewrite the fixed files so the script always matches this build.
      await ensureDreamScript(deps.root, agentId);
      const name = (await retrieveAgentName(deps.request, agentId)) ?? agentId;
      return {
        ok: true,
        scriptPath: scriptPath(deps.root, agentId),
        prompt: carrierBrief(deps.root, agentId, "manual"),
        description: `Lettuce dream — ${name}`,
      };
    },

    async setSchedule(agentId, mode) {
      if (!isAgentId(agentId)) throw new Error("Not an agent id");
      // The task prompt names the script path, so the files must exist first.
      await ensureDreamScript(deps.root, agentId);
      const name = (await retrieveAgentName(deps.request, agentId)) ?? agentId;
      await setDreamSchedule(scheduleDeps, {
        agentId,
        agentName: name,
        mode,
        scriptRoot: deps.root,
      });
    },

    async status(agentId) {
      if (!isAgentId(agentId)) throw new Error("Not an agent id");
      const [held, latest] = await Promise.all([
        lockHeld(lockPath(agentId)),
        newestResult(deps.root, agentId),
      ]);
      // A `busy` record is a refused start, never an outcome: the newest run that
      // actually finished is the truth the status line reports (spec R5).
      const result =
        latest && latest.status !== "busy"
          ? latest
          : await newestResult(deps.root, agentId, { skipBusy: true });
      let state: DreamState = "idle";
      if (held) state = "running";
      else if (result) {
        state =
          result.status === "completed" || result.status === "failed" ? result.status : "stopped";
      }
      let schedule: DreamScheduleRead = "off";
      try {
        const name = await retrieveAgentName(deps.request, agentId);
        if (name) schedule = await readScheduleMode(scheduleDeps, agentId, name);
      } catch (error) {
        // The schedule is the one part that needs the socket; the run record is
        // local files and must still answer while the app-server is down.
        deps.log?.(`dream status: schedule read failed (${String(error)})`);
      }
      const outcome: DreamOutcome | undefined = result
        ? {
            conversations: result.conversations,
            filesCommitted: result.filesCommitted,
            at: runStampIso(result.runDir),
            carrier: result.carrier,
            ...(result.error ? { error: result.error } : {}),
          }
        : undefined;
      return { state, ...(outcome ? { outcome } : {}), schedule };
    },
  };
}
