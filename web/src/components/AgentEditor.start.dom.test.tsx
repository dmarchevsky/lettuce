/**
 * The New agent dialog's "Start from": one list, two kinds of beginning. What is asserted is
 * which of the two a choice really runs, since an agent can be named exactly like a preset.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { AGENT_PRESETS, type AgentDraft, type AgentsApi } from "../state/use-agents.ts";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, pick, type RenderHandle, settle, type } from "../test/harness.tsx";
import { AgentEditor, copyGaps } from "./AgentEditor.tsx";

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = (async () => Response.json({})) as unknown as typeof globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const COMPLETE = { notCopied: [], notExecutable: [], sameReflection: true };
let calls: unknown[][] = [];
let closed = 0;

async function dialog(clone?: AgentsApi["cloneAgent"]): Promise<RenderHandle> {
  calls = [];
  closed = 0;
  const agents = {
    agents: [
      { id: "a1", name: "Marvin" },
      { id: "a2", name: "memo" },
      { id: "a3", name: "Retired" },
    ],
    archivedAgents: new Set(["a3"]),
    createAgent: async (preset: string, draft: AgentDraft) => {
      calls.push(["preset", preset, draft.name, draft.modelHandle]);
      return { id: "n", faceFailed: false };
    },
    cloneAgent:
      clone ??
      (async (source: string, draft: AgentDraft) => {
        calls.push(["copy", source, draft.name, draft.modelHandle]);
        return { id: "n", faceFailed: false, ...COMPLETE };
      }),
  } as unknown as AgentsApi;
  const session = {
    ready: false,
    request: async () => ({}),
    onFrame: () => () => {},
  } as unknown as SessionApi;
  const handle = await mount(
    <AgentEditor session={session} agents={agents} onClose={() => (closed += 1)} />,
  );
  await type(handle.find("input")!, "Fresh");
  return handle;
}

const create = async (h: RenderHandle) => {
  await click(h.button("Create")!);
  await settle();
};
const help = (h: RenderHandle) => h.text("label.field select + .small");

test("presets and the agents on show are two groups, starting on memo", async () => {
  const h = await dialog();
  const groups = h
    .all("optgroup")
    .map((group) => [
      group.getAttribute("label"),
      ...Array.from(group.querySelectorAll("option")).map((option) => option.textContent),
    ]);
  expect(groups).toEqual([
    ["Presets", ...AGENT_PRESETS],
    ["Copy an agent", "Marvin", "memo"],
  ]);
  expect((h.find("select") as HTMLSelectElement).value).toBe("preset:memo");
  expect(h.text(".trigger-value")).toBe("Preset default");
  await create(h);
  expect(calls).toEqual([["preset", "memo", "Fresh", null]]);
  expect(closed).toBe(1);
});

test("choosing an agent says what comes along and whose model it keeps", async () => {
  const h = await dialog();
  await pick(h.find("select")!, "agent:a1");
  expect(help(h)).toBe("Copies Marvin's memory and settings, not its conversations or files.");
  expect(h.text(".trigger-value")).toBe("Same as Marvin");
  await create(h);
  expect(calls).toEqual([["copy", "a1", "Fresh", null]]);
});

test("an agent named like a preset is still copied", async () => {
  const h = await dialog();
  await pick(h.find("select")!, "agent:a2");
  await create(h);
  expect(calls).toEqual([["copy", "a2", "Fresh", null]]);
});

test("a running copy cannot be closed away from; a preset still can", async () => {
  let finish: (value: Awaited<ReturnType<AgentsApi["cloneAgent"]>>) => void = () => {};
  const h = await dialog(() => new Promise((resolve) => (finish = resolve)));
  await pick(h.find("select")!, "agent:a1");
  await click(h.button("Create")!);
  expect(h.button("Cancel")!.disabled).toBe(true);
  await click(h.find(".sheet-close")!);
  await click(h.find(".sheet-scrim")!);
  expect(closed).toBe(0);
  finish({ id: "n", faceFailed: false, ...COMPLETE });
  await settle();
  expect(closed).toBe(1);

  const preset = await dialog();
  expect(preset.button("Cancel")!.disabled).toBe(false);
  await click(preset.button("Cancel")!);
  expect(closed).toBe(1);
});

test("what a copy could not bring along is said briefly", () => {
  expect(copyGaps(COMPLETE)).toEqual([]);
  expect(
    copyGaps({ notCopied: ["linked.md"], notExecutable: ["a.sh", "b.sh"], sameReflection: false }),
  ).toEqual([
    "linked.md was not copied",
    "a.sh and 1 more lost the executable flag",
    "its Reflection settings were not copied",
  ]);
});

test("a failed copy keeps the dialog, what was typed, and says why", async () => {
  const h = await dialog(async () => {
    throw new Error("Could not copy Marvin: disk full.");
  });
  await pick(h.find("select")!, "agent:a1");
  await create(h);
  expect(h.text(".sheet-status")).toBe("Could not copy Marvin: disk full.");
  expect((h.find("input") as HTMLInputElement).value).toBe("Fresh");
  expect(h.button("Create")!.disabled).toBe(false);
  expect(closed).toBe(0);
});
