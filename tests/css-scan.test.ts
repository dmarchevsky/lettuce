/**
 * The raw-value counter behind `design-audit` and `check-tokens`, offline.
 *
 * Its whole job is to tell the system (`var(--…)`) from a hand-picked value, and a
 * counter that miscounts reads as migration progress that did not happen, so the
 * boundary cases are pinned: a token inside `calc()`, a token's own definition, an
 * `#id` selector that looks like a colour, and React's unitless numbers.
 */
import { describe, expect, test } from "bun:test";
import {
  declarationHits,
  markupClasses,
  normalizeValue,
  scanCss,
  scanTsx,
  stylesheetClasses,
  surfaceOf,
} from "../scripts/lib/css-scan.ts";

describe("declarationHits", () => {
  test("a token is the system; a literal is raw", () => {
    expect(declarationHits("padding", "var(--pad-row-y) var(--pad-row-x)")).toEqual([]);
    expect(declarationHits("padding", "6px 10px")).toEqual([
      { category: "spacing", value: "6px" },
      { category: "spacing", value: "10px" },
    ]);
  });

  test("the literal px beside a token in calc() is still raw, the token is not", () => {
    expect(declarationHits("margin-left", "calc(var(--rail-w) + 2px)")).toEqual([
      { category: "spacing", value: "2px" },
    ]);
  });

  test("zero is not a choice, and a negative margin counts as its size", () => {
    expect(declarationHits("margin", "0 -4px 0 0px")).toEqual([
      { category: "spacing", value: "4px" },
    ]);
  });

  test("a token's own definition is not a raw use", () => {
    expect(declarationHits("--bg", "#0f1116")).toEqual([]);
  });

  test("colours anywhere in a value, spelled one way", () => {
    expect(declarationHits("border", "1px solid #FFF")).toEqual([
      { category: "colour", value: "#ffffff" },
    ]);
    expect(declarationHits("background", "rgba(0, 0, 0, .5)")).toEqual([
      { category: "colour", value: "rgba(0,0,0,0.5)" },
    ]);
    expect(
      declarationHits("border-color", "color-mix(in srgb, var(--bad) 45%, transparent)"),
    ).toEqual([]);
  });

  test("font sizes in px/em are raw, the tokens and keywords are not", () => {
    expect(declarationHits("font-size", "12.5px")).toEqual([
      { category: "font-size", value: "12.5px" },
    ]);
    expect(declarationHits("font-size", "var(--text-sm)")).toEqual([]);
    expect(declarationHits("font-size", "inherit")).toEqual([]);
    expect(declarationHits("font-family", "var(--font-mono)")).toEqual([]);
    expect(declarationHits("font-family", "Menlo, monospace")[0]?.category).toBe("font-family");
  });
});

describe("scanCss", () => {
  test("reads rules inside @media, skips comments, and an #id selector is not a colour", () => {
    const css = `/* color: #123456 */\n#add { margin: 0 }\n@media (max-width: 899px) {\n  .composer {\n    gap: 8px;\n    color: var(--text);\n  }\n}\n`;
    const hits = scanCss(css, "x.css");
    expect(hits).toEqual([
      {
        category: "spacing",
        value: "8px",
        surface: "conversation",
        file: "x.css",
        line: 5,
        selector: ".composer",
      },
    ]);
  });
});

describe("scanTsx", () => {
  test("React's unitless numbers are px, except where they are not lengths", () => {
    const hits = scanTsx(`<div style={{ padding: 8, opacity: 0.5, color: "#fff" }} />`, "x.tsx");
    expect(hits.map((h) => `${h.category} ${h.value}`)).toEqual(["spacing 8px", "colour #ffffff"]);
  });
});

describe("surfaceOf", () => {
  test("the first known class family decides", () => {
    expect(surfaceOf(".composer-field .send-in")).toBe("conversation");
    expect(surfaceOf(".settings-pane .field")).toBe("settings");
    expect(surfaceOf(".button.ghost:hover")).toBe("shared");
    expect(surfaceOf("nav.rail .rail-item")).toBe("navigation");
    expect(surfaceOf(".memory-tree li")).toBe("workspace");
    expect(surfaceOf(".git-commit-meta")).toBe("workspace");
    expect(surfaceOf(".frobnicate")).toBe("other");
  });

  test("normalizeValue merges spellings", () => {
    expect(normalizeValue("#ABC")).toBe("#aabbcc");
    expect(normalizeValue("RGBA(6, 8, 12, .92)")).toBe("rgba(6,8,12,0.92)");
  });
});

describe("coverage", () => {
  test("stylesheetClasses reads selectors only, with their surface", () => {
    const css =
      "/* .commented */ .tag.ok, .git-commit > .x { background: url(a.png); margin: .5em; }";
    const classes = stylesheetClasses(css);
    expect([...classes.keys()].sort()).toEqual(["git-commit", "ok", "tag", "x"]);
    expect(classes.get("git-commit")).toBe("workspace");
    expect(classes.get("tag")).toBe("shared");
  });
  test("markupClasses splits every class attribute", () => {
    const used = markupClasses('<p class="tag  ok"><span class="x">a</span></p>');
    expect([...used].sort()).toEqual(["ok", "tag", "x"]);
  });
});
