/**
 * The dream routes, siblings of `runs/task-routes.ts` under the same `/api`
 * session gate `index.ts` puts in front of everything:
 *
 * - `GET  /api/agents/:id/dream` — status, last outcome, schedule mode.
 * - `POST /api/agents/:id/dream/run` — prepare a manual run (the browser then
 *   creates the run conversation and sends `launch_subagent` itself, the
 *   TasksTab shape — design.md D1).
 * - `POST /api/agents/:id/dream/schedule` — Off / Weekly / Daily.
 */

import type { Hono } from "hono";
import { isAgentId } from "../agents/id-list.ts";
import { errorMessage } from "../errors.ts";
import type { RouteEnv } from "../route-env.ts";
import { createDreamService, type DreamRequest, type LockProbe } from "./dream-runs.ts";
import type { DreamScheduleMode } from "./schedule.ts";

const MODES: DreamScheduleMode[] = ["off", "weekly", "daily"];

export interface DreamRouteDeps {
  /** The upstream port wired to the permanent connection by `index.ts`. */
  request: DreamRequest;
  /** Task-logs root; `TASK_LOG_DIR` default when absent. */
  root?: string;
  /** Injectable for tests; the real probe spawns `flock -n`. */
  lockProbe?: LockProbe;
  log?: (message: string) => void;
}

export function registerDreamRoutes<Env extends RouteEnv>(
  app: Hono<Env>,
  deps: DreamRouteDeps,
): void {
  const service = createDreamService({
    root: deps.root?.trim() || process.env.TASK_LOG_DIR?.trim() || "/var/lettuce/task-logs",
    request: deps.request,
    ...(deps.lockProbe ? { lockProbe: deps.lockProbe } : {}),
    ...(deps.log ? { log: deps.log } : {}),
  });

  /** An id the route may act on: shaped, then real (the app-server decides). */
  const knownAgent = async (id: string): Promise<boolean> => {
    if (!isAgentId(id)) return false;
    return (await service.agentName(id)) !== null;
  };

  app.get("/api/agents/:id/dream", async (c) => {
    const id = c.req.param("id") ?? "";
    if (!isAgentId(id)) return c.text("Not an agent id", 404);
    try {
      return c.json(await service.status(id));
    } catch (error) {
      return c.text(errorMessage(error), 500);
    }
  });

  app.post("/api/agents/:id/dream/run", async (c) => {
    const id = c.req.param("id") ?? "";
    if (!(await knownAgent(id))) return c.text("No such agent", 404);
    try {
      const prepared = await service.prepare(id);
      if (!prepared.ok) return c.text("A dream run is already active for this agent", 409);
      const { scriptPath, prompt, description } = prepared;
      return c.json({ scriptPath, prompt, description });
    } catch (error) {
      return c.text(errorMessage(error), 500);
    }
  });

  app.post("/api/agents/:id/dream/schedule", async (c) => {
    const id = c.req.param("id") ?? "";
    if (!(await knownAgent(id))) return c.text("No such agent", 404);
    let mode: unknown;
    try {
      mode = ((await c.req.json()) as { mode?: unknown })?.mode;
    } catch {
      return c.text("Expected a JSON body with a mode", 400);
    }
    if (typeof mode !== "string" || !MODES.includes(mode as DreamScheduleMode)) {
      return c.text("mode must be one of: off, weekly, daily", 400);
    }
    try {
      await service.setSchedule(id, mode as DreamScheduleMode);
      return c.json({ ok: true, schedule: mode });
    } catch (error) {
      return c.text(errorMessage(error), 502);
    }
  });
}
