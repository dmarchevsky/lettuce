import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDreamService } from "./dream-runs.ts";

const suite = mkdtempSync(join(tmpdir(), "dream-status-"));

function fakeUpstream(options: { name?: string | null; tasks?: Record<string, unknown>[] }) {
  return async (command: Record<string, unknown> & { type: string; request_id: string }) => {
    if (command.type === "agent_retrieve") {
      if (options.name === null) return { success: true, agent: null };
      return { success: true, agent: { name: options.name ?? "Aria" } };
    }
    if (command.type === "cron_list") return { success: true, tasks: options.tasks ?? [] };
    return { success: true };
  };
}

/** Write one run directory's result.json the way the run script writes it. */
function fixtureRun(
  root: string,
  agentId: string,
  runName: string,
  result: Record<string, unknown>,
): void {
  const dir = join(root, "dream", agentId, "runs", runName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "result.json"), JSON.stringify(result));
}

describe("dream status", () => {
  test("an active lock refuses a second prepare", async () => {
    const root = join(suite, "locked");
    const service = createDreamService({
      root,
      request: fakeUpstream({}),
      lockProbe: async () => true,
    });
    const refused = await service.prepare("agent-A");
    expect(refused).toEqual({ ok: false, reason: "locked" });

    // With the lock free, prepare composes the fixed files and the launch brief.
    const free = createDreamService({
      root,
      request: fakeUpstream({ name: "Aria" }),
      lockProbe: async () => false,
    });
    const ok = await free.prepare("agent-A");
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.scriptPath).toBe(join(root, "dream", "agent-A", "run.sh"));
    expect(ok.description).toBe("Lettuce dream — Aria");
    expect(ok.prompt).toContain(`sh ${join(root, "dream", "agent-A", "run.sh")} manual`);
    expect(ok.prompt).toContain("RESULT");
  });

  test("status composes the lock result.json and schedule", async () => {
    const root = join(suite, "status");
    fixtureRun(root, "agent-A", "20260101T040000Z-11", {
      carrier: "manual",
      status: "completed",
      conversations: 7,
      files_committed: 4,
    });
    fixtureRun(root, "agent-A", "20260102T040000Z-12", {
      carrier: "auto",
      status: "failed",
      conversations: 0,
      files_committed: 0,
      error: "letta dream failed: out of context",
    });
    const service = createDreamService({
      root,
      request: fakeUpstream({
        name: "Aria",
        tasks: [{ id: "t1", name: "Lettuce dream — Aria", cron: "0 4 * * 1" }],
      }),
      lockProbe: async () => false,
    });
    const status = await service.status("agent-A");
    expect(status).toEqual({
      state: "failed",
      outcome: {
        conversations: 0,
        filesCommitted: 0,
        at: "2026-01-02T04:00:00Z",
        carrier: "auto",
        error: "letta dream failed: out of context",
      },
      schedule: "weekly",
    });

    // The lock outranks the record: a running run is "running" whatever the
    // last finished one was.
    const running = createDreamService({
      root,
      request: fakeUpstream({
        name: "Aria",
        tasks: [{ id: "t1", name: "Lettuce dream — Aria", cron: "0 4 * * 1" }],
      }),
      lockProbe: async () => true,
    });
    const runStatus = await running.status("agent-A");
    expect(runStatus.state).toBe("running");
    expect(runStatus.schedule).toBe("weekly");

    // No runs at all, no task: idle, off.
    const fresh = createDreamService({
      root: join(suite, "fresh"),
      request: fakeUpstream({ name: "Aria" }),
      lockProbe: async () => false,
    });
    expect(await fresh.status("agent-A")).toEqual({ state: "idle", schedule: "off" });
  });

  test("a busy start never masks the finished run's outcome", async () => {
    // The scheduled firing met the manual run and refused (busy); the manual
    // run's own record is older by name but is the only finished truth.
    const root = join(suite, "busy-masks");
    fixtureRun(root, "agent-A", "20260101T040000Z-000011", {
      carrier: "manual",
      status: "completed",
      conversations: 7,
      files_committed: 4,
    });
    fixtureRun(root, "agent-A", "20260102T040000Z-000012", {
      carrier: "auto",
      status: "busy",
      conversations: 0,
      files_committed: 0,
    });
    const service = createDreamService({
      root,
      request: fakeUpstream({ name: "Aria" }),
      lockProbe: async () => false,
    });
    expect(await service.status("agent-A")).toEqual({
      state: "completed",
      outcome: {
        conversations: 7,
        filesCommitted: 4,
        at: "2026-01-01T04:00:00Z",
        carrier: "manual",
      },
      schedule: "off",
    });
  });
});
