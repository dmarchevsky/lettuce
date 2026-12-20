/**
 * The `--section` filter, offline.
 *
 * This is the filter that once walked a plan step's `--section settings` down two
 * unrelated sections, skipped the fourteen bodies it was meant to prove, and
 * printed `✓ ui-check passed` (reflection r133). Substring matching is the bug;
 * these tests are why it cannot come back: a needle either names a section or the
 * run is told so before a browser launches.
 */
import { describe, expect, test } from "bun:test";
import {
  matchedSections,
  sectionName,
  sectionTitles,
  unmatchedFilters,
} from "../scripts/lib/ui-sections.ts";

/** The real list at the real viewports: the filter is pinned against what ships. */
const TITLES = sectionTitles(390, 1200);

describe("matchedSections", () => {
  test("an empty filter selects every section, in order", () => {
    expect(matchedSections([], TITLES)).toEqual(TITLES);
  });

  test("a whole title selects exactly its section", () => {
    expect(matchedSections(["Settings deep link"], TITLES)).toEqual(["Settings deep link"]);
    expect(matchedSections(["About update row"], TITLES)).toEqual(["About update row"]);
  });

  test("a name matches whatever title carries it, case-insensitively", () => {
    expect(matchedSections(["phone"], TITLES)).toEqual(["Phone (390px)"]);
    expect(matchedSections(["SKILL READER"], TITLES)).toEqual(["Skill reader (390 and 1200)"]);
  });

  test("the word inside a title is not a match — this is the r133 mistake", () => {
    // `settings` is a substring of two titles and the name of none. Under substring
    // matching it ran those two and called the run green.
    expect(matchedSections(["settings"], TITLES)).toEqual([]);
    expect(matchedSections(["pi"], TITLES)).toEqual([]);
    expect(matchedSections(["about"], TITLES)).toEqual([]);
  });

  test("a comma list keeps suite order and drops the rest", () => {
    expect(matchedSections(["activity indicators", "Phone"], TITLES)).toEqual([
      "Phone (390px)",
      "Activity indicators",
    ]);
  });
});

describe("unmatchedFilters", () => {
  test("names every needle that matches no section", () => {
    expect(unmatchedFilters(["settings", "Phone", "nope"], TITLES)).toEqual(["settings", "nope"]);
  });

  test("accepts a title or its name, and ignores blanks", () => {
    expect(unmatchedFilters(["Phone (390px)", "skill reader", ""], TITLES)).toEqual([]);
  });
});

describe("sectionTitles", () => {
  test("names the viewport each width-bound section measures", () => {
    expect(sectionTitles(390, 1200)[0]).toBe("Phone (390px)");
    expect(sectionTitles(390, 1200)[1]).toBe("Desktop (1200px)");
    expect(sectionTitles(390, 1200).at(-1)).toBe("Skill reader (390 and 1200)");
  });
});

describe("sectionName", () => {
  test("drops the viewport parenthetical and nothing else", () => {
    expect(sectionName("Phone (390px)")).toBe("phone");
    expect(sectionName("Skill reader (390 and 1200)")).toBe("skill reader");
    expect(sectionName("Context gauge")).toBe("context gauge");
  });
});
