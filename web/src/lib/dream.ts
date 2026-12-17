/**
 * The dream run, as the browser sees it: the Memory tab's three BFF calls.
 *
 * The routes live in `bff/src/dream/routes.ts`; the execution itself happens
 * inside the app-server container, carried by a subagent the browser launches
 * with `launch_subagent` (design.md D1) or by the per-agent cron task the
 * schedule call keeps (D1b). This module is only the wire: prepare a run, set
 * the schedule, read the status.
 */

export type DreamState = "idle" | "running" | "completed" | "failed" | "stopped" | "busy";
export type DreamSchedule = "off" | "weekly" | "daily" | "custom";

export interface DreamStatus {
  state: DreamState;
  outcome?: {
    conversations: number;
    filesCommitted: number;
    at: string | null;
    carrier: "manual" | "auto";
    /** The script's own failure reason, on a failed run. */
    error?: string;
  } | null;
  schedule: DreamSchedule;
}

export interface DreamPrepared {
  scriptPath: string;
  prompt: string;
  description: string;
}

export type DreamScheduleMode = "off" | "weekly" | "daily";

async function ok(response: Response): Promise<Response> {
  if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
  return response;
}

/** The current or last run plus the schedule. Null on any failure: a missing answer reads idle. */
export async function fetchDreamStatus(agentId: string): Promise<DreamStatus | null> {
  try {
    const response = await fetch(`/api/agents/${encodeURIComponent(agentId)}/dream`);
    if (!response.ok) return null;
    return (await response.json()) as DreamStatus;
  } catch {
    return null;
  }
}

/** Prepare a manual run; a refusal (409, 404) is thrown, not swallowed. */
export async function prepareDreamRun(agentId: string): Promise<DreamPrepared> {
  const response = await ok(
    await fetch(`/api/agents/${encodeURIComponent(agentId)}/dream/run`, { method: "POST" }),
  );
  return (await response.json()) as DreamPrepared;
}

/** Pick the schedule; the refusal text belongs on the picker's status line. */
export async function setDreamSchedule(agentId: string, mode: DreamScheduleMode): Promise<void> {
  await ok(
    await fetch(`/api/agents/${encodeURIComponent(agentId)}/dream/schedule`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode }),
    }),
  );
}
