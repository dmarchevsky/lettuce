/**
 * The Auto dream schedule: one recurring cron task per agent, kept through the
 * app-server's own scheduler (design.md D1b) — `cron_add` / `cron_update` /
 * `cron_delete`, the same commands the Tasks tab uses, so the dream schedule is
 * a visible, editable, triggerable task there and not a hidden second timer.
 *
 * Weekly is Monday 04:00, Daily is 04:00, server time; anything fancier belongs
 * to the Tasks tab. A non-Off mode re-creates the task so its prompt always
 * names the current fixed script path.
 */

import { carrierBrief } from "./run-script.ts";

export type DreamScheduleMode = "off" | "weekly" | "daily";
export type DreamScheduleRead = DreamScheduleMode | "custom";

/** Em dash is deliberate — it is the task name the operator sees in Tasks. */
export function dreamTaskName(agentName: string): string {
  return `Lettuce dream — ${agentName}`;
}

const MODE_CRON: Record<"weekly" | "daily", string> = {
  weekly: "0 4 * * 1",
  daily: "0 4 * * *",
};

export function modeFromCron(cron: string): DreamScheduleRead {
  if (cron === MODE_CRON.weekly) return "weekly";
  if (cron === MODE_CRON.daily) return "daily";
  return "custom";
}

export interface CronTaskRow {
  id: string;
  name?: string;
  cron?: string;
  prompt?: string;
  conversation_id?: string;
}

export interface DreamScheduleDeps {
  /** The injected upstream port (never the live connection — see `dream-runs.ts`). */
  request: (
    command: Record<string, unknown> & { type: string; request_id: string },
  ) => Promise<Record<string, unknown>>;
  newRequestId: () => string;
}

/**
 * The agent's dream task, however it is currently named. The primary anchor is
 * the fixed script path inside the task's prompt — a rename of the agent (and
 * so of the display-name task title) never orphans the schedule. The name still
 * matches too, for rows a caller lists without their prompt.
 */
async function listDreamTasks(
  deps: DreamScheduleDeps,
  agentId: string,
  taskName: string,
): Promise<CronTaskRow[]> {
  const list = await deps.request({
    type: "cron_list",
    request_id: `bff-dream-cron-list-${deps.newRequestId()}`,
    agent_id: agentId,
  });
  const marker = `/dream/${agentId}/run.sh`;
  const tasks = Array.isArray(list.tasks) ? (list.tasks as CronTaskRow[]) : [];
  return tasks.filter(
    (task) =>
      !!task &&
      (task.name === taskName || (typeof task.prompt === "string" && task.prompt.includes(marker))),
  );
}

/** Read which schedule mode an agent's dream task (if any) carries. */
export async function readScheduleMode(
  deps: DreamScheduleDeps,
  agentId: string,
  agentName: string,
): Promise<DreamScheduleRead> {
  const tasks = await listDreamTasks(deps, agentId, dreamTaskName(agentName));
  const task = tasks[0];
  if (!task) return "off";
  return modeFromCron(String(task.cron ?? ""));
}

export async function setDreamSchedule(
  deps: DreamScheduleDeps,
  options: { agentId: string; agentName: string; mode: DreamScheduleMode; scriptRoot: string },
): Promise<void> {
  const { agentId, agentName, mode, scriptRoot } = options;
  const taskName = dreamTaskName(agentName);
  const existing = (await listDreamTasks(deps, agentId, taskName))[0];

  if (mode === "off") {
    if (!existing) return;
    const done = await deps.request({
      type: "cron_delete",
      request_id: `bff-dream-cron-delete-${deps.newRequestId()}`,
      task_id: existing.id,
    });
    if (done?.success === false) throw new Error(String(done.error ?? "cron_delete failed"));
    return;
  }

  const body: Record<string, unknown> = {
    name: taskName,
    description: taskName,
    cron: MODE_CRON[mode],
    recurring: true,
    prompt: carrierBrief(scriptRoot, agentId, "auto"),
  };
  if (existing) {
    const updated = await deps.request({
      type: "cron_update",
      request_id: `bff-dream-cron-update-${deps.newRequestId()}`,
      task_id: existing.id,
      conversation_id: existing.conversation_id ?? "new",
      ...body,
    });
    if (updated?.success === false) throw new Error(String(updated.error ?? "cron_update failed"));
    return;
  }
  const added = await deps.request({
    type: "cron_add",
    request_id: `bff-dream-cron-add-${deps.newRequestId()}`,
    agent_id: agentId,
    // The task fires into a fresh conversation each time, like TasksTab's default.
    conversation_id: "new",
    // The BFF runs with the container's own clock — "server time" is literal here.
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...body,
  });
  if (added?.success === false) throw new Error(String(added.error ?? "cron_add failed"));
}
