/**
 * The staged-form case r18 merged in from r32: two consecutive fresh reviews each found three save-path defects
 * in this screen while 15 pure-helper tests stayed green — because the bugs lived in what the form *shows* and
 * what it *sends*, which a pure test of the parse helpers cannot see. These three assertions are the shape of
 * that class: invalid input disables Save, a rejected save keeps what was typed and says so, and a Save sends
 * exactly the parts that changed.
 *
 * The fakes below are the whole seam: `AgentsApi` and `SessionApi` are the props the component is handed, and the
 * step limit is a BFF `fetch`, so the test owns every call the save path can make.
 */
import { afterEach, expect, test } from "bun:test";
import type { AgentDetail, AgentsApi } from "../state/use-agents.ts";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, pick as setSelect, settle, type } from "../test/harness.tsx";
import { AgentGeneralSection } from "./AgentGeneralSection.tsx";
import { ToastLayer } from "./Toast.tsx";

interface Calls {
  updateAgent: Array<{ id: string; draft: unknown }>;
  saveAgentCompaction: Array<{ id: string; record: Record<string, unknown> }>;
  setAvatar: Array<{ id: string; pref: unknown }>;
  stepLimitWrites: Array<number | null>;
  autoArchiveWrites: Array<{ days: number | null; keepOpen: number | null }>;
  modelSaved: number;
}

interface Fixture {
  handle: Awaited<ReturnType<typeof mount>>;
  calls: Calls;
  /** The name / step-limit / drop-percent inputs and the Save button, by their labels. */
  field(label: string): HTMLElement;
  save(): HTMLButtonElement | null;
  toast(): string;
  /** The Auto-archive toggle-row button. */
  toggleRow(): HTMLButtonElement;
  hasField(label: string): boolean;
}

function detail(over: Partial<AgentDetail> = {}): AgentDetail {
  return {
    id: "a1",
    name: "Ada",
    system: "You are Ada.",
    modelHandle: null,
    effort: null,
    compaction: {
      mode: "sliding_window",
      slidingWindowPercent: 30,
      source: { mode: "sliding_window", sliding_window_percentage: 0.3 },
    },
    ...over,
  };
}

/** Mount the screen with every write recorded; `save` and `stepLimit` decide what fails. */
async function setup(
  options: {
    saveFails?: boolean;
    stepLimit?: number | null;
    /** The agent as stored, the `list_models` answer, and the level a model write reports. */
    agent?: Partial<AgentDetail>;
    list?: Record<string, unknown>;
    answers?: string | null;
    /** Holds the agent write open until it resolves. */
    pending?: Promise<void>;
    autoArchive?: { days: number | null; keepOpen: number | null };
  } = {},
): Promise<Fixture> {
  const calls: Calls = {
    updateAgent: [],
    saveAgentCompaction: [],
    setAvatar: [],
    stepLimitWrites: [],
    autoArchiveWrites: [],
    modelSaved: 0,
  };
  const agents = {
    agents: [],
    conversations: [],
    agentId: "a1",
    conversationId: null,
    loading: false,
    error: null,
    selectAgent: () => {},
    selectConversation: () => {},
    refreshAgents: async () => {},
    refreshConversations: async () => {},
    refreshAvatars: async () => {},
    avatars: {},
    pinned: new Set<string>(),
    setPinned: async () => {},
    retrieveAgent: async () => detail(options.agent),
    createAgent: async () => ({ id: "a2", faceFailed: false, levelFailed: false }),
    updateAgent: async (id: string, draft: { modelHandle: string | null }) => {
      calls.updateAgent.push({ id, draft });
      await options.pending;
      if (options.saveFails) throw new Error("upstream said no");
      return draft.modelHandle ? { effort: options.answers ?? null } : null;
    },
    saveAgentCompaction: async (id: string, record: Record<string, unknown>) => {
      calls.saveAgentCompaction.push({ id, record });
    },
    setAvatar: async (id: string, pref: unknown) => {
      // The pref is recorded, so a test can see exactly what Save staged for the face.
      calls.setAvatar.push({ id: `${id}`, pref });
      void pref;
    },
    deleteAgent: async () => {},
  } as unknown as AgentsApi;

  const session = {
    ready: true,
    request: async () => options.list ?? { entries: [] },
    send: () => {},
  } as unknown as SessionApi;

  const previousFetch = globalThis.fetch;
  // Two routes answer for the whole screen: the step-limit setting and the
  // auto-archive rule, each GET to read and PUT to write.
  globalThis.fetch = (async (url: unknown, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    if (String(url).includes("/api/agents/auto-archive/")) {
      if (method === "PUT") {
        const sent = JSON.parse(String(init?.body)) as {
          days: number | null;
          keepOpen: number | null;
        };
        calls.autoArchiveWrites.push(sent);
        return Response.json(sent);
      }
      return Response.json(options.autoArchive ?? { days: null, keepOpen: null });
    }
    if (method === "PUT") {
      const sent = JSON.parse(String(init?.body)) as { limit: number | null };
      calls.stepLimitWrites.push(sent.limit);
      return Response.json({ limit: sent.limit });
    }
    return Response.json({ limit: options.stepLimit ?? null });
  }) as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previousFetch;
  });

  const handle = await mount(
    <>
      <AgentGeneralSection
        session={session}
        agents={agents}
        agentId="a1"
        onModelSaved={() => {
          calls.modelSaved += 1;
        }}
      />
      <ToastLayer />
    </>,
  );
  await settle();

  return {
    handle,
    calls,
    field: (label) =>
      handle.all("label.field, div.field").find((el) => (el.textContent ?? "").startsWith(label)) ??
      (() => {
        throw new Error(`no field labelled ${label}`);
      })(),
    save: () => handle.button("Save"),
    toast: () => handle.find(".toast")?.textContent?.trim() ?? "",
    toggleRow: () =>
      handle
        .all("button.menu-row")
        .find((el) =>
          (el.textContent ?? "").includes("Auto-archive old conversations"),
        ) as HTMLButtonElement,
    hasField: (label) =>
      handle.all("label.field, div.field").some((el) => (el.textContent ?? "").startsWith(label)),
  };
}

test("an unparseable limit disables Save instead of saving as something else", async () => {
  // Loaded with a limit, so emptying the field is a real change and "no change" cannot be what disables Save.
  const f = await setup({ stepLimit: 8 });
  const limit = f.field("Model call limit").querySelector("input") as HTMLInputElement;
  expect(limit.value).toBe("8");

  await type(limit, "12");
  expect((f.save() as HTMLButtonElement).disabled).toBe(false);

  // "0" and junk are both not a limit — and neither may be sent as "no limit".
  await type(limit, "0");
  expect((f.save() as HTMLButtonElement).disabled).toBe(true);
  await type(limit, "1e");
  expect((f.save() as HTMLButtonElement).disabled).toBe(true);

  // Empty is a whole different thing: it *is* a value (no limit), so Save is offered and the write sends null.
  await type(limit, "");
  expect((f.save() as HTMLButtonElement).disabled).toBe(false);
  f.handle.unmount();
});

test("a rejected save keeps what was typed and says it failed", async () => {
  const f = await setup({ saveFails: true });
  const name = f.field("Name").querySelector("input") as HTMLInputElement;

  await type(name, "Ada Lovelace");
  await click(f.save()!);
  await settle();

  // The typed value survives: a form that resets on failure throws the edit away.
  expect(name.value).toBe("Ada Lovelace");
  expect(f.toast()).toContain("Could not save");
  expect(f.toast()).toContain("upstream said no");
  expect(f.calls.updateAgent.length).toBe(1);
  f.handle.unmount();
});

test("a name-only save sends the name and nothing else", async () => {
  const f = await setup();
  const name = f.field("Name").querySelector("input") as HTMLInputElement;

  await type(name, "Ada Lovelace");
  await click(f.save()!);
  await settle();

  expect(f.calls.updateAgent).toEqual([
    { id: "a1", draft: { name: "Ada Lovelace", system: "You are Ada.", modelHandle: null } },
  ]);
  // The compaction record is its own write: an untouched form must not rewrite it.
  expect(f.calls.saveAgentCompaction.length).toBe(0);
  expect(f.calls.setAvatar.length).toBe(0);
  expect(f.calls.stepLimitWrites.length).toBe(0);
  expect(f.toast()).toBe("Saved — agents see it on their next turn");
  f.handle.unmount();
});

test("a staged system-prompt edit rides the same Save (and typing into a <textarea> reaches React)", async () => {
  const f = await setup();
  const textarea = f.field("Base system prompt").querySelector("textarea") as HTMLTextAreaElement;
  expect(textarea.value).toBe("You are Ada.");

  // The harness's `type` must use the textarea's own value setter; the input one throws inside the
  // DOM after assigning, so the edit would land in the field and never reach React — Save would stay
  // disabled and the test would read like a broken form.
  await type(textarea, "You are Ada, and you check sources.");
  expect((f.save() as HTMLButtonElement).disabled).toBe(false);

  await click(f.save()!);
  await settle();

  expect(f.calls.updateAgent[0]?.draft).toMatchObject({
    system: "You are Ada, and you check sources.",
  });
  f.handle.unmount();
});

test("a mode switch that hides the percentage writes the loaded fraction, not junk", async () => {
  const f = await setup();
  const select = f.field("Compaction").querySelector("select") as HTMLSelectElement;
  expect(f.field("Drop per compaction (%)")).toBeDefined();

  const name = f.field("Name").querySelector("input") as HTMLInputElement;
  await type(name, "Ada Lovelace");
  // "all" has no drop-percentage field; whatever the hidden field held must not be sent as a new value.
  await type(f.field("Drop per compaction (%)").querySelector("input") as HTMLInputElement, "junk");
  await setSelect(select, "all");
  expect(
    f.handle.all("label.field").some((el) => (el.textContent ?? "").startsWith("Drop per")),
  ).toBe(false);

  await click(f.save()!);
  await settle();

  expect(f.calls.saveAgentCompaction.length).toBe(1);
  const record = f.calls.saveAgentCompaction[0]?.record ?? {};
  expect(record.mode).toBe("all");
  expect(record.sliding_window_percentage).toBeCloseTo(0.3, 5);
  f.handle.unmount();
});

/**
 * The Auto-archive group (Agent → General): staged like the step limit, but its
 * fields only exist while the staged toggle is on, and the toggle itself is the
 * chip-box `ToggleRow` — never a native checkbox (`lettuce-ui-conventions`).
 */
test("Auto-archive renders off and shows both rule fields when toggled on", async () => {
  const f = await setup();
  expect(f.handle.find(".toggle-row")).toBeDefined();
  expect(f.toggleRow().getAttribute("aria-pressed")).toBe("false");
  expect(f.hasField("Older than (days)")).toBe(false);
  expect(f.hasField("Keep open (at most)")).toBe(false);
  // Nothing staged: an untouched form offers no Save.
  expect(f.save()).toBeNull();

  await click(f.toggleRow());
  await settle();
  expect(f.toggleRow().getAttribute("aria-pressed")).toBe("true");
  expect(f.hasField("Older than (days)")).toBe(true);
  expect(f.hasField("Keep open (at most)")).toBe(true);
  f.handle.unmount();
});

test("Auto-archive with both rules empty blocks Save and asks for a number or the toggle off", async () => {
  const f = await setup();
  await click(f.toggleRow());
  await settle();

  const save = f.save();
  expect(save).not.toBeNull();
  expect((save as HTMLButtonElement).disabled).toBe(true);
  expect(f.handle.text("p.muted.small")).toContain(
    "Give one rule a number, or turn Auto-archive off.",
  );

  // One number is a rule: the empty side saves as off (null), not as junk.
  const days = f.field("Older than (days)").querySelector("input") as HTMLInputElement;
  await type(days, "10");
  expect((f.save() as HTMLButtonElement).disabled).toBe(false);

  await click(f.save()!);
  await settle();
  expect(f.calls.autoArchiveWrites).toEqual([{ days: 10, keepOpen: null }]);
  expect(f.toast()).toBe("Saved");
  f.handle.unmount();
});

test("a stored rule comes back staged: the toggle on with its numbers", async () => {
  const f = await setup({ autoArchive: { days: 10, keepOpen: 20 } });
  expect(f.toggleRow().getAttribute("aria-pressed")).toBe("true");
  expect((f.field("Older than (days)").querySelector("input") as HTMLInputElement).value).toBe(
    "10",
  );
  expect((f.field("Keep open (at most)").querySelector("input") as HTMLInputElement).value).toBe(
    "20",
  );
  // Loaded, not dirty: Save is not offered until something is staged again.
  expect(f.save()).toBeNull();
  f.handle.unmount();
});

test("a bad number blocks Save and names the shape while it shows", async () => {
  const f = await setup({ autoArchive: { days: 10, keepOpen: null } });
  const days = f.field("Older than (days)").querySelector("input") as HTMLInputElement;

  // "0" is not a rule: Save waits instead of writing it as "off".
  await type(days, "0");
  expect((f.save() as HTMLButtonElement).disabled).toBe(true);
  expect(f.field("Older than (days)").textContent ?? "").toContain(
    "A whole number 1–365, or empty to turn this rule off.",
  );
  f.handle.unmount();
});

test("junk left in the hidden fields does not block the clearing save", async () => {
  // The review's invisible-Save-blocker case: junk typed while the toggle was
  // on, then the toggle off. The fields are gone; the only visible truth must
  // be that Save is offered and sends the clear, not the junk.
  const f = await setup({ autoArchive: { days: 10, keepOpen: null } });
  const days = f.field("Older than (days)").querySelector("input") as HTMLInputElement;
  await type(days, "abc");
  expect((f.save() as HTMLButtonElement).disabled).toBe(true);

  await click(f.toggleRow());
  await settle();
  expect(f.hasField("Older than (days)")).toBe(false);
  const save = f.save();
  expect(save).not.toBeNull();
  expect((save as HTMLButtonElement).disabled).toBe(false);

  await click(save!);
  await settle();
  expect(f.calls.autoArchiveWrites).toEqual([{ days: null, keepOpen: null }]);
  expect(f.toast()).toBe("Saved");
  f.handle.unmount();
});

/**
 * Thinking effort: staged with the model, listed from that model's own entries, and
 * saved by naming the entry that carries the level.
 */
const levels = (handle: string, ...efforts: string[]) =>
  efforts.map((effort) => ({
    id: `${handle}-${effort}`,
    handle,
    label: handle.split("/").pop(),
    updateArgs: { reasoning_effort: effort },
  }));
const GLM = "openrouter/z-ai/glm-5.3";
const MIMO = "openrouter/xiaomi/mimo-v2.6-pro";
const LIST = {
  entries: [
    ...levels(GLM, "low", "high", "max"),
    ...levels(MIMO, "none", "low", "medium", "high"),
    { id: "llama/gemma", handle: "llama/gemma", label: "gemma", updateArgs: {} },
  ],
  available_handles: [GLM, MIMO, "llama/gemma"],
  __bff_starting_levels: { [GLM]: `${GLM}-high`, [MIMO]: `${MIMO}-medium` },
};
const effortSelect = (f: Fixture) =>
  f.field("Thinking effort").querySelector("select") as HTMLSelectElement;
const optionsOf = (select: HTMLSelectElement) =>
  Array.from(select.options).map((option) => option.textContent);
const pickModel = async (f: Fixture, label: string) => {
  await click(f.handle.find("button.field-trigger")!);
  await settle();
  await click(
    f.handle
      .all("button.menu-row")
      .find((el) => el.querySelector(".menu-row-title")?.textContent === label)!,
  );
  await settle();
};

test("the field lists the model's levels and a level-only save sends that level's entry", async () => {
  // The answer differs from the pick on purpose: the field has to repeat the answer.
  const f = await setup({
    agent: { modelHandle: GLM, effort: "high" },
    list: LIST,
    answers: "low",
  });
  expect(optionsOf(effortSelect(f))).toEqual(["Low", "High", "Max"]);
  expect(effortSelect(f).value).toBe("high");
  expect(f.save()).toBeNull();
  expect(f.field("Thinking effort").textContent).toContain(
    "Conversations with their own level are not affected",
  );

  await setSelect(effortSelect(f), "max");
  await click(f.save()!);
  await settle();
  expect(f.calls.updateAgent.map((call) => call.draft)).toEqual([
    { name: "Ada", system: "You are Ada.", modelHandle: GLM, modelId: `${GLM}-max` },
  ]);
  expect(effortSelect(f).value).toBe("low");
  expect(f.save()).toBeNull();
  // The composer shows this agent's level, so it is told to read it again.
  expect(f.calls.modelSaved).toBe(1);
  f.handle.unmount();
});

test("a level picked while a save is in flight stays staged", async () => {
  let release: () => void = () => {};
  const f = await setup({
    agent: { modelHandle: GLM, effort: "low" },
    list: LIST,
    pending: new Promise<void>((resolve) => {
      release = resolve;
    }),
  });
  await type(f.field("Name").querySelector("input")!, "Grace");
  await click(f.save()!);
  await setSelect(effortSelect(f), "max");
  release();
  await settle();
  expect(effortSelect(f).value).toBe("max");
  // Still unsaved, so it is still offered to save.
  await click(f.save()!);
  await settle();
  expect(f.calls.updateAgent.at(-1)?.draft).toEqual({
    name: "Grace",
    system: "You are Ada.",
    modelHandle: GLM,
    modelId: `${GLM}-max`,
  });
  f.handle.unmount();
});

test("changing the model re-lists the levels, and a model with none hides the field", async () => {
  const f = await setup({ agent: { modelHandle: GLM, effort: "max" }, list: LIST, answers: null });
  // Max is not offered there, so the level the model starts on is preselected.
  await pickModel(f, "mimo-v2.6-pro");
  expect(optionsOf(effortSelect(f))).toEqual(["Off", "Low", "Medium", "High"]);
  expect(effortSelect(f).value).toBe("medium");
  // One it does offer is kept across the next pick, and the saved model brings back its own.
  await setSelect(effortSelect(f), "low");
  await pickModel(f, "glm-5.3");
  expect(effortSelect(f).value).toBe("max");
  expect(f.save()).toBeNull();

  await pickModel(f, "gemma");
  expect(f.hasField("Thinking effort")).toBe(false);
  await click(f.save()!);
  await settle();
  expect(f.calls.updateAgent.map((call) => call.draft)).toEqual([
    { name: "Ada", system: "You are Ada.", modelHandle: "llama/gemma", modelId: null },
  ]);
  f.handle.unmount();
});

test("a level the new model offers is kept when the model changes", async () => {
  const f = await setup({ agent: { modelHandle: GLM, effort: "low" }, list: LIST });
  await pickModel(f, "mimo-v2.6-pro");
  expect(effortSelect(f).value).toBe("low");
  f.handle.unmount();
});

test("an agent that stores no level says so, and saving another field stores none", async () => {
  const f = await setup({
    agent: { modelHandle: MIMO, effort: null },
    list: LIST,
    answers: "high",
  });
  expect(optionsOf(effortSelect(f))[0]).toBe("Not set (Off)");
  expect(effortSelect(f).value).toBe("");

  await type(f.field("Name").querySelector("input") as HTMLInputElement, "Ada Lovelace");
  await click(f.save()!);
  await settle();
  expect(f.calls.updateAgent.map((call) => call.draft)).toEqual([
    { name: "Ada Lovelace", system: "You are Ada.", modelHandle: null },
  ]);
  expect(f.calls.modelSaved).toBe(0);

  // Once a level is stored the entry goes: `update_model` has no way back to nothing.
  await setSelect(effortSelect(f), "high");
  await click(f.save()!);
  await settle();
  expect(optionsOf(effortSelect(f))).toEqual(["Off", "Low", "Medium", "High"]);
  expect(effortSelect(f).value).toBe("high");
  f.handle.unmount();
});

test("a stored level the model does not offer is shown as that, not as another", async () => {
  const f = await setup({ agent: { modelHandle: GLM, effort: "medium" }, list: LIST });
  expect(effortSelect(f).value).toBe("medium");
  expect(optionsOf(effortSelect(f))[0]).toBe("Medium (not offered by this model)");
  f.handle.unmount();
});

test("a model that is no longer served has no levels to list", async () => {
  const f = await setup({ agent: { modelHandle: "llama/gone", effort: "high" }, list: LIST });
  expect(f.hasField("Thinking effort")).toBe(false);
  f.handle.unmount();
});
