/**
 * The Model sheet with a thinking control in it — mounted rather than read, because
 * every claim here is about what the sheet shows and what it sends: that the levels
 * listed are the ones this model advertises, that the marked one is the one the
 * app-server stores, that picking a level sends that level's own catalog entry,
 * that the label after a write is the server's answer rather than the click, and
 * that a model with nothing to choose gets no section at all.
 *
 * The list the fake session answers with is `ai-proxy/Qwen3.8-Flash-Next` as a live
 * app-server sends it — five entries, one handle, the level inside each entry's
 * `updateArgs` — so the parse-and-collapse path is exercised, not stubbed away.
 * The parent around the sheet owns `currentModel` the way `App.tsx` does: the sheet
 * writes, calls `refresh`, and the parent's re-read is what re-renders the label.
 * `answersWith` is how a test makes the server disagree with the click, which is the
 * only way to tell a read-back from a guess.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { useState } from "react";
import type { RuntimeScope } from "../lib/protocol.ts";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, type RenderHandle, settle } from "../test/harness.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { ToastLayer } from "./Toast.tsx";

const SCOPE: RuntimeScope = { agent_id: "agent-1", conversation_id: "conv-1" };
const QWEN = "ai-proxy/Qwen3.8-Flash-Next";

/**
 * What `GET /api/providers/model-status` answers for the handle in force. The sheet
 * asks that rather than reading its own list, because the list it is shown is already
 * trimmed by a connection's picks: absent can mean gone or merely unticked.
 */
let DEFAULT_MODEL: string | null = null;
let STATUS = { served: false, hidden: false };
const realFetch = globalThis.fetch;
// Installed per test and put back after it: the dom suite runs in one process, so a
// stub left in place is an order dependency the next file silently inherits — and a
// stub installed once at module load and restored after the first test leaves every
// later test reaching the network.
beforeEach(() => {
  globalThis.fetch = (async () =>
    Response.json({
      ...STATUS,
      default: DEFAULT_MODEL,
      defaultServed: DEFAULT_MODEL !== null,
    })) as unknown as typeof globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** One `list_models` entry; a level rides in `updateArgs` and nowhere else. */
function entry(handle: string, label: string, effort?: string) {
  const short = label.toLowerCase();
  return {
    id: effort ? `${short}-${effort}` : short,
    handle,
    label,
    description: "",
    updateArgs: {
      provider_type: "ai-proxy",
      ...(effort ? { reasoning_effort: effort, enable_reasoner: effort !== "none" } : {}),
      parallel_tool_calls: true,
    },
  };
}

const QWEN_LEVELS = ["none", "minimal", "low", "medium", "high"];
const QWEN_LIST = QWEN_LEVELS.map((effort) => entry(QWEN, "Qwen3.8-Flash-Next", effort));

/** The level a given catalog entry carries — what the app-server would report back. */
function levelOf(entries: ReturnType<typeof entry>[], modelId: string): string | null {
  const hit = entries.find((candidate) => candidate.id === modelId) as
    | { updateArgs?: { reasoning_effort?: string } }
    | undefined;
  return hit?.updateArgs?.reasoning_effort ?? null;
}

/** The mounted sheet, plus the writes it sent. */
type Sheet = RenderHandle & { sent: Array<Record<string, string>> };

/**
 * Mount the sheet over a fake session. `stored` is the level the conversation
 * arrives with (null = nothing stored); `answersWith`,
 * when set, is the level every `update_model` reports back regardless of the ask.
 */
async function sheet(options: {
  entries: ReturnType<typeof entry>[];
  available: string[];
  stored: string | null;
  answersWith?: string | null;
  /** What the BFF adds: handle → the entry it starts on by the default effort. */
  starting?: Record<string, string>;
  /** The handle the conversation arrives with; the first served one by default. */
  current?: string | null;
  /** `"absent"` is a server too old to report availability at all; `"pending"` is a
   * list that has not arrived, which is the state a warning must never speak from. */
  availability?: "filtered" | "absent" | "pending";
}): Promise<Sheet> {
  const sent: Array<Record<string, string>> = [];
  /** What the fake app-server holds after the last write — the read-back source. */
  let stored = options.stored;

  const session = {
    ready: true,
    request: async (type: string, body?: Record<string, unknown>) => {
      if (type === "list_models") {
        if (options.availability === "pending") return new Promise<never>(() => {});
        return {
          entries: options.entries,
          __bff_starting_levels: options.starting ?? {},
          ...(options.availability === "absent" ? {} : { available_handles: options.available }),
        };
      }
      if (type === "update_model") {
        const payload = (body?.payload ?? {}) as Record<string, string>;
        sent.push(payload);
        stored =
          options.answersWith === undefined
            ? levelOf(options.entries, payload.model_id ?? "")
            : options.answersWith;
        return {
          success: true,
          model_handle: payload.model_handle,
          model_settings: stored ? { reasoning: { reasoning_effort: stored } } : {},
        };
      }
      return {};
    },
    send: () => {},
  } as unknown as SessionApi;

  function Parent() {
    const [effort, setEffort] = useState<string | null>(stored);
    const currentModel = {
      handle: options.current === undefined ? (options.available[0] ?? null) : options.current,
      setHandle: () => {},
      thinking: { effort, source: effort ? ("conversation" as const) : ("none" as const) },
      // The re-read: exactly what `useCurrentModel().refresh()` does upstream, here
      // reading the level the fake server decided on.
      refresh: () => setEffort(stored),
    };
    return (
      <>
        <ModelPicker
          session={session}
          scope={SCOPE}
          currentModel={currentModel}
          toolsetPreference={null}
          availableToolsets={[]}
          onClose={() => {}}
        />
        <ToastLayer />
      </>
    );
  }

  const handle = await mount(<Parent />);
  await settle();
  return Object.assign(handle, { sent });
}

/** The Thinking disclosure element, or undefined when the sheet has none. */
const disclosure = (h: RenderHandle) =>
  h
    .all("details.menu-collapsible")
    .find((el) => el.querySelector(".menu-section")?.textContent?.includes("Thinking") ?? false);

const value = (h: RenderHandle) =>
  disclosure(h)?.querySelector(".menu-section-value")?.textContent ?? null;

const titlesIn = (root: Element | undefined) =>
  Array.from(root?.querySelectorAll(".menu-row-title") ?? []).map(
    (el) => el.textContent?.trim() ?? "",
  );

const levelTitles = (h: RenderHandle) => titlesIn(disclosure(h));

const markedTitles = (h: RenderHandle) =>
  Array.from(disclosure(h)?.querySelectorAll("button.menu-row[aria-current='true']") ?? []).map(
    (el) => el.querySelector(".menu-row-title")?.textContent?.trim() ?? "",
  );

const levelRow = (h: RenderHandle, title: string) =>
  Array.from(disclosure(h)?.querySelectorAll("button.menu-row") ?? []).find(
    (el) => el.querySelector(".menu-row-title")?.textContent?.trim() === title,
  );

/** A model row: the provider sections hold those, the disclosure holds the levels. */
const modelRow = (h: RenderHandle, label: string) =>
  h
    .all("section .menu-list button.menu-row")
    .find((el) => el.querySelector(".menu-row-title")?.textContent?.trim() === label);

describe("the thinking disclosure", () => {
  test("it lists the levels this model advertises and marks the one in force", async () => {
    const h = await sheet({ entries: QWEN_LIST, available: [QWEN], stored: "low" });
    expect(disclosure(h)).toBeDefined();
    // The header names the level without anything being expanded, and it opens
    // collapsed like the toolset section under it.
    expect(value(h)).toBe("Low");
    expect(disclosure(h)!.hasAttribute("open")).toBe(false);
    expect(levelTitles(h)).toEqual(["Off", "Minimal", "Low", "Medium", "High"]);
    expect(markedTitles(h)).toEqual(["Low"]);
  });

  test("nothing stored reads Not set, and Not set (Off) on OpenRouter", async () => {
    const h = await sheet({ entries: QWEN_LIST, available: [QWEN], stored: null });
    expect(value(h)).toBe("Not set");
    expect(markedTitles(h)).toEqual([]);
    // `none` is a choice someone made; nothing stored is not that, and the two must
    // not render the same row as selected.
    const off = levelRow(h, "Off");
    expect(off?.getAttribute("aria-current")).not.toBe("true");

    // There a request without a level is sent with thinking off, so the header says so.
    const mimo = "openrouter/xiaomi/mimo-v2.6-pro";
    const routed = await sheet({
      entries: ["none", "medium", "high"].map((effort) => entry(mimo, "mimo", effort)),
      available: [mimo],
      stored: null,
    });
    expect(value(routed)).toBe("Not set (Off)");
    expect(markedTitles(routed)).toEqual([]);
  });

  test("a model with nothing to choose gets no section at all", async () => {
    const h = await sheet({
      entries: [entry("llama.cpp/gemma3n-e4b", "gemma3n-e4b")],
      available: ["llama.cpp/gemma3n-e4b"],
      stored: null,
    });
    expect(disclosure(h)).toBeUndefined();
    expect(h.all("details.menu-collapsible").length).toBe(0);
  });

  test("picking a level sends that level's own entry, with the plain handle", async () => {
    const h = await sheet({ entries: QWEN_LIST, available: [QWEN], stored: "high" });
    const medium = levelRow(h, "Medium");
    expect(medium).toBeDefined();
    await click(medium!);
    expect(h.sent).toEqual([{ model_id: "qwen3.8-flash-next-medium", model_handle: QWEN }]);
    expect(h.text(".toast")).toContain("Thinking set to Medium");
  });

  test("the level shown after a write is the app-server's answer, not the click", async () => {
    // The server refuses to move off `high` and says so; the sheet has to repeat that
    // rather than what was tapped. An optimistic label is the lie this feature
    // exists to end.
    const h = await sheet({
      entries: QWEN_LIST,
      available: [QWEN],
      stored: "low",
      answersWith: "high",
    });
    expect(markedTitles(h)).toEqual(["Low"]);
    await click(levelRow(h, "Minimal")!);
    expect(value(h)).toBe("High");
    expect(markedTitles(h)).toEqual(["High"]);
  });

  test("a model switch keeps the level when the new model advertises it", async () => {
    const entries = [
      ...QWEN_LEVELS.map((effort) => entry("p/Wide", "Wide", effort)),
      ...["none", "low", "high"].map((effort) => entry("p/Narrow", "Narrow", effort)),
    ];
    const h = await sheet({ entries, available: ["p/Wide", "p/Narrow"], stored: "low" });
    await click(modelRow(h, "Narrow")!);
    expect(h.sent).toEqual([{ model_id: "narrow-low", model_handle: "p/Narrow" }]);
    // …and the sheet agrees with itself afterwards: the disclosure still names the
    // level, because the parent re-read it rather than trusting the click.
    expect(value(h)).toBe("Low");
    expect(markedTitles(h)).toEqual(["Low"]);
  });

  test("a model that cannot take the level starts on the default effort, and says so", async () => {
    const entries = [
      ...["low", "medium", "high"].map((effort) => entry("p/Wide", "Wide", effort)),
      ...["none", "medium", "max"].map((effort) => entry("p/Narrow", "Narrow", effort)),
    ];
    const h = await sheet({
      entries,
      available: ["p/Wide", "p/Narrow"],
      stored: "high",
      starting: { "p/Narrow": "narrow-medium" },
    });
    await click(modelRow(h, "Narrow")!);
    // `high` is not offered, so the entry the BFF says the model starts on is what goes,
    // not its last one, and the toast names the level applied, not the one lost.
    expect(h.sent).toEqual([{ model_id: "narrow-medium", model_handle: "p/Narrow" }]);
    expect(h.text(".toast")).toContain("Switched to Narrow · Medium");
    // The header follows the answer: `High` is gone from this conversation, and a
    // label left behind would be the same lie the feature exists to stop.
    expect(value(h)).toBe("Medium");
    expect(markedTitles(h)).toEqual(["Medium"]);
  });

  test("with no level in force a switch starts on the default effort", async () => {
    const h = await sheet({
      entries: [entry("p/Plain", "Plain"), ...QWEN_LIST],
      available: ["p/Plain", QWEN],
      stored: null,
      starting: { [QWEN]: "qwen3.8-flash-next-medium" },
    });
    await click(modelRow(h, "Qwen3.8-Flash-Next")!);
    expect(h.sent).toEqual([{ model_id: "qwen3.8-flash-next-medium", model_handle: QWEN }]);
    expect(h.text(".toast")).toContain("Switched to Qwen3.8-Flash-Next · Medium");
  });

  test("a switch to a model with nothing to choose names no level", async () => {
    // Its one entry carries a level, which the app-server duly reports back.
    const h = await sheet({
      entries: [...QWEN_LIST, entry("p/Solo", "Solo", "high")],
      available: [QWEN, "p/Solo"],
      stored: "low",
    });
    await click(modelRow(h, "Solo")!);
    expect(h.text(".toast")).toContain("Switched to Solo.");
  });
});

/** Everything the sheet claims in a warning line, as one string. */
const warnings = (h: RenderHandle) =>
  Array.from(h.all("p.warning"))
    .map((el) => el.textContent?.trim() ?? "")
    .join(" ");

/** A row outside the disclosures — the model list and the fallback offer. */
const sheetRow = (h: RenderHandle, title: string) =>
  h
    .all("ul.menu-list button.menu-row")
    .find((el) => el.querySelector(".menu-row-title")?.textContent?.trim() === title);

describe("a model the endpoints no longer serve", () => {
  const WIDE = [entry("p/Wide", "Wide")];

  test("it is named, the default is named with it, and one tap moves to it", async () => {
    DEFAULT_MODEL = "p/Wide";
    STATUS = { served: false, hidden: false };
    try {
      const h = await sheet({
        entries: WIDE,
        available: ["p/Wide"],
        stored: null,
        current: "p/Gone",
      });
      expect(warnings(h)).toContain("p/Gone is no longer served by any endpoint.");
      expect(warnings(h)).toContain("The default model is Wide.");
      // The way out is the row, not the sentence: one tap, and it is the default.
      await click(sheetRow(h, "Switch to Wide")!);
      expect(h.sent).toEqual([{ model_id: "wide", model_handle: "p/Wide" }]);
      // The dead handle is not left behind as a second choice beside it.
      expect(sheetRow(h, "p/Gone (not in the list)")).toBeUndefined();
    } finally {
      DEFAULT_MODEL = null;
    }
  });

  test("nothing is said while the list is still on its way", async () => {
    STATUS = { served: false, hidden: false };
    const h = await sheet({
      entries: WIDE,
      available: ["p/Wide"],
      availability: "pending",
      stored: null,
      current: "p/Healthy",
    });
    // An empty list is not a list that excludes anything: warning on this state is
    // how a healthy model gets told it is gone on every open.
    expect(warnings(h)).not.toContain("no longer served");
    expect(h.text(".menu-list, p")).toContain("Loading models");
  });

  test("a model merely left out of a connection's picks is not called gone", async () => {
    // The browser never sees it, so its own list would say "gone" about a model the
    // endpoint still answers for. Only the server knows the difference.
    STATUS = { served: true, hidden: true };
    const h = await sheet({
      entries: WIDE,
      available: ["p/Wide"],
      stored: null,
      current: "p/Unticked",
    });
    expect(warnings(h)).not.toContain("no longer served");
    expect(sheetRow(h, "p/Unticked (not in the list)")).toBeDefined();
  });

  test("with no default to offer it stays selectable instead", async () => {
    STATUS = { served: false, hidden: false };
    const h = await sheet({
      entries: WIDE,
      available: ["p/Wide"],
      stored: null,
      current: "p/Gone",
    });
    expect(warnings(h)).toContain("no longer served by any endpoint");
    // Picking its own name back must remain possible: an endpoint that stopped
    // listing a model can still answer for it, and the agent is not to be moved
    // onto a different model by something that only failed to mention it.
    expect(sheetRow(h, "p/Gone (not in the list)")).toBeDefined();
  });

  test("nothing is claimed when the server reported no availability", async () => {
    STATUS = { served: false, hidden: false };
    const h = await sheet({
      entries: WIDE,
      available: [],
      availability: "absent",
      stored: null,
      current: "p/Gone",
    });
    // The list is the built-in one, so its silence about a handle proves nothing.
    expect(warnings(h)).not.toContain("no longer served");
    expect(warnings(h)).toContain("does not report model availability");
    expect(sheetRow(h, "p/Gone (not in the list)")).toBeDefined();
  });
});
