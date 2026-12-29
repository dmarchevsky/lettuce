import { describe, expect, test } from "bun:test";
import type { WsProtocolMessage } from "@letta-ai/letta-code/app-server-protocol";
import { filterServedModels } from "./allowlist.ts";
import type { DefaultEffort } from "./default-effort.ts";
import { ProviderSight } from "./sight.ts";
import { startingLevel, storedEffort, withStartingLevels } from "./starting-level.ts";

const offers = (...efforts: string[]) =>
  efforts.map((effort) => ({ effort, modelId: `m-${effort}` }));

describe("startingLevel", () => {
  test("exact, then the next level up, then the nearest below", () => {
    const cases: [string[], DefaultEffort, string | null, string | null][] = [
      [["none", "low", "medium", "high"], "medium", null, "medium"],
      [["low", "high", "max"], "medium", null, "high"],
      [["none", "low", "medium"], "high", null, "medium"],
      [["low", "medium", "high"], "none", null, "low"],
      // The order the server lists them in is not the order they are ranked in.
      [["max", "high", "low"], "medium", null, "high"],
      // Model's default: what is published, by the same rule, and Medium without it.
      [["low", "high", "max"], "model", "max", "max"],
      [["none", "low", "medium", "high"], "model", "xhigh", "high"],
      [["none", "low", "medium", "high"], "model", "none", "none"],
      [["none", "low", "medium", "high"], "model", null, "medium"],
      // What is published counts for that choice alone.
      [["none", "low", "medium", "high"], "low", "high", "low"],
      // A level this list has never heard of is never rounded to.
      [["low", "ultra"], "medium", null, "low"],
      [["ultra", "mega"], "medium", null, "ultra"],
      // Nothing to choose, nothing to name.
      [["low"], "medium", null, null],
      [[], "medium", null, null],
    ];
    for (const [efforts, choice, published, expected] of cases) {
      expect({
        efforts,
        choice,
        published,
        starts: startingLevel(offers(...efforts), choice, published)?.effort ?? null,
      }).toEqual({ efforts, choice, published, starts: expected });
    }
  });
});

const entry = (handle: string, effort?: string) => ({
  id: effort ? `${handle}-${effort}` : handle,
  handle,
  updateArgs: effort ? { reasoning_effort: effort } : {},
});
const list = (...entries: ReturnType<typeof entry>[]) =>
  ({
    type: "list_models_response",
    success: true,
    entries,
    available_handles: [...new Set(entries.map((e) => e.handle))],
  }) as unknown as WsProtocolMessage;

describe("withStartingLevels", () => {
  const medium = (_: string, levels: ReturnType<typeof offers>) =>
    startingLevel(levels, "medium", null);

  test("each model with a choice is named its entry, and the frame is not mutated", () => {
    const frame = list(
      entry("p/a", "none"),
      entry("p/a", "medium"),
      entry("p/b", "low"),
      entry("p/c"),
    );
    const out = withStartingLevels(frame, medium as never);
    expect((out as unknown as Record<string, unknown>).__bff_starting_levels).toEqual({
      "p/a": "p/a-medium",
    });
    expect("__bff_starting_levels" in frame).toBe(false);
  });

  test("an unticked model leaves the list and keeps its starting level", () => {
    const frame = {
      ...(list(entry("p/a", "none"), entry("p/a", "medium"), entry("p/b")) as object),
      available_handles: ["p/a", "p/b"],
    } as unknown as WsProtocolMessage;
    // The order `index.ts` relays in: a preset can create an agent on a model like this.
    const out = filterServedModels(
      withStartingLevels(frame, medium as never),
      new Map([["p", new Set(["a"])]]),
    ) as unknown as Record<string, unknown>;
    expect(out.available_handles).toEqual(["p/b"]);
    expect(out.__bff_starting_levels).toEqual({ "p/a": "p/a-medium" });
  });

  test("a frame with nothing to say is passed on as it is", () => {
    const plain = list(entry("p/c"));
    expect(withStartingLevels(plain, medium as never)).toBe(plain);
    const other = { type: "sync_response" } as unknown as WsProtocolMessage;
    expect(withStartingLevels(other, medium as never)).toBe(other);
  });
});

describe("ProviderSight — levels", () => {
  test("a level that came or went is known, and is not a changed model list", () => {
    const sight = new ProviderSight({ request: async () => ({}), newRequestId: () => "t" });
    expect(sight.observe(list(entry("p/a", "low"), entry("p/a", "high"))).modelsChanged).toBe(true);
    expect(sight.levelsOf("p/a").map((level) => level.effort)).toEqual(["low", "high"]);
    // `modelsChanged` re-renders the providers mod, which a level has no part in.
    expect(sight.observe(list(entry("p/a"))).modelsChanged).toBe(false);
    expect(sight.levelsOf("p/a")).toEqual([]);
  });
});

describe("storedEffort", () => {
  test("it reads every shape the browser's twin reads", () => {
    expect(storedEffort({ reasoning: { reasoning_effort: "high" }, effort: "low" })).toBe("high");
    expect(storedEffort({ effort: "max" })).toBe("max");
    expect(storedEffort({ reasoning_effort: "low" })).toBe("low");
    expect(storedEffort({ thinking: { type: "disabled" }, effort: "high" })).toBe("none");
    expect(storedEffort({ thinking: { type: "enabled", budget_tokens: 4096 } })).toBeNull();
    for (const nothing of [null, undefined, "high", {}, { effort: "" }]) {
      expect(storedEffort(nothing)).toBeNull();
    }
  });
});
