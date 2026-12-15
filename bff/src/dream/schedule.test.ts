import { describe, expect, test } from "bun:test";
import { dreamTaskName, readScheduleMode, setDreamSchedule } from "./schedule.ts";

interface Sent {
  type: string;
  [key: string]: unknown;
}

/** A fake sender that answers `cron_list` with a fixed task list. */
function fakeUpstream(tasks: Record<string, unknown>[]) {
  const sent: Sent[] = [];
  return {
    sent,
    request: async (command: Record<string, unknown> & { type: string; request_id: string }) => {
      sent.push({ ...command });
      if (command.type === "cron_list") return { success: true, tasks };
      return { success: true };
    },
  };
}

const base = {
  agentId: "agent-A",
  agentName: "Aria",
  scriptRoot: "/var/lettuce/task-logs",
};

describe("dream schedule", () => {
  test("weekly keeps one dream cron task and off deletes it", async () => {
    const up = fakeUpstream([]);
    const deps = { request: up.request, newRequestId: () => "1" };

    await setDreamSchedule(deps, { ...base, mode: "weekly" });
    const add = up.sent.find((c) => c.type === "cron_add");
    expect(add).toBeDefined();
    expect(add).toMatchObject({
      agent_id: "agent-A",
      name: dreamTaskName("Aria"),
      description: "Lettuce dream — Aria",
      conversation_id: "new",
      cron: "0 4 * * 1",
      recurring: true,
    });
    // The task's prompt names the fixed script path and the auto carrier.
    expect(String(add?.prompt)).toContain("sh /var/lettuce/task-logs/dream/agent-A/run.sh auto");

    // Off, with the task now present (as a re-apply would list it): it is deleted.
    const existing = [
      { id: "task_7", name: dreamTaskName("Aria"), cron: "0 4 * * 1", conversation_id: "conv_x" },
    ];
    const off = fakeUpstream(existing);
    await setDreamSchedule(
      { request: off.request, newRequestId: () => "2" },
      {
        ...base,
        mode: "off",
      },
    );
    expect(off.sent.some((c) => c.type === "cron_add")).toBe(false);
    expect(off.sent.find((c) => c.type === "cron_delete")).toMatchObject({ task_id: "task_7" });

    // Re-setting the mode re-creates the task in place (cron_update) — one task, current prompt.
    const again = fakeUpstream(existing);
    await setDreamSchedule(
      { request: again.request, newRequestId: () => "3" },
      {
        ...base,
        mode: "daily",
      },
    );
    const update = again.sent.find((c) => c.type === "cron_update");
    expect(update).toMatchObject({ task_id: "task_7", cron: "0 4 * * *", recurring: true });
    expect(again.sent.some((c) => c.type === "cron_add")).toBe(false);
  });

  test("a renamed agent's task is still found by the script path in its prompt", async () => {
    // The display name in the task title is cosmetic; the prompt is the anchor.
    const up = fakeUpstream([
      {
        id: "task_9",
        name: "Lettuce dream — Old Name",
        cron: "0 4 * * *",
        prompt:
          "With the Bash tool, run exactly `sh /var/lettuce/task-logs/dream/agent-A/run.sh auto`.",
      },
    ]);
    const deps = { request: up.request, newRequestId: () => "1" };
    expect(await readScheduleMode(deps, "agent-A", "Aria")).toBe("daily");

    await setDreamSchedule(deps, { ...base, mode: "off" });
    expect(up.sent.find((c) => c.type === "cron_delete")).toMatchObject({ task_id: "task_9" });
    expect(up.sent.some((c) => c.type === "cron_add")).toBe(false);
  });
});
