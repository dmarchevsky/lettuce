/**
 * The vacuous-test checker (r73, r90) must fire on the exact shapes reviews
 * kept catching by hand, and stay silent on their honest forms. Run under
 * `bun test` — the checker itself runs as a stage of `bun run verify`.
 */
import { expect, test } from "bun:test";
import { checkSource } from "../scripts/check-test-assertions.ts";

const rules = (file: string, src: string) => checkSource(file, src).map((f) => f.rule);

// ── matcher-less expect (r73) ──────────────────────────────────

test("a regex literal with a quote class does not blind the checker", () => {
  // Review must-fix: /["x]/ once opened a phantom string in the mask and
  // blanked the rest of the file, silently hiding the matcher-less expect
  // after it. Proven red before the regex-literal handling existed.
  const src = ['test("a", () => {', '  const re = /["x]/;', "  expect(bad());", "});", ""].join(
    "\n",
  );
  expect(rules("a.test.ts", src)).toContain("matcher-less expect");
});

test("a long comment between expect and its matcher is not a missing matcher", () => {
  // Review nice-to-have: the old 40-char look-ahead window flagged this; the
  // matcher test now scans to the first real character after masked comments.
  const src = [
    'test("a", () => {',
    "  expect(value) /* a comfortably long explanatory comment goes here */ .toBe(1);",
    "});",
    "",
  ].join("\n");
  expect(rules("a.test.ts", src)).toHaveLength(0);
});

test("expect(x) with no matcher is flagged", () => {
  const src = `test("a", () => {\n  const path = "x.gif";\n  expect(path.endsWith(".gif"));\n});\n`;
  expect(rules("a.test.ts", src)).toContain("matcher-less expect");
});

test("a real matcher chain passes, across lines and through not/resolves", () => {
  const src = [
    'test("a", () => {',
    '  expect(x).toBe("y");',
    '  expect(a).not.toContain("b");',
    "  await expect(f()).resolves.toEqual(1);",
    "});",
    "",
    'test("multiline matcher", async () => {\n  expect(\n    store.read(id),\n  ).resolves.toEqual({});\n});\n',
  ].join("\n");
  expect(rules("a.test.ts", src)).toHaveLength(0);
});

test("expect inside a comment or a string is not a call", () => {
  const src = [
    "// expect(broken());",
    "/* expect(alsoBroken()); */",
    'const doc = "expect(inString());";',
    'test("a", () => {',
    "  expect(x).toBe(y);",
    "});",
    "",
  ].join("\n");
  expect(rules("a.test.ts", src)).toHaveLength(0);
});

// ── zero-element selector loops (r73, the p.muted small form) ───────────────

test("querySelectorAll(...).forEach is flagged", () => {
  const src = [
    'test("a", () => {',
    '  document.querySelectorAll("p.muted small").forEach((el) => {',
    "    expect(el).toBeTruthy();",
    "  });",
    "});",
    "",
  ].join("\n");
  expect(rules("a.dom.test.tsx", src).some((r) => r.startsWith("querySelectorAll"))).toBe(true);
});

test("a length-guarded iteration is not flagged", () => {
  const src = [
    'test("a", () => {',
    '  const els = [...root.querySelectorAll("p")];',
    "  expect(els.length).toBeGreaterThan(0);",
    "  els.forEach((el) => expect(el).toBeTruthy());",
    "});",
    "",
  ].join("\n");
  expect(rules("a.dom.test.tsx", src)).toHaveLength(0);
});

// ── stacked sleep barriers (r90) ─────────────────────────────────────────

test("test.each counts too", () => {
  // Review nice-to-have: the head regex missed test.each bodies; stacked short
  // sleeps there must not hide.
  const src = [
    'test.each([1, 2])("case %s", async (n) => {',
    "  await Bun.sleep(20);",
    "  expect(a).toBe(n);",
    "  await Bun.sleep(30);",
    "  expect(b).toBe(n);",
    "});",
    "",
  ].join("\n");
  expect(rules("a.test.ts", src).some((r) => r.startsWith("stacked"))).toBe(true);
});

test("two short Bun.sleep barriers in one test are flagged", () => {
  const src = [
    'test("flaky", async () => {',
    "  await Bun.sleep(20);",
    "  expect(a).toBe(1);",
    "  await Bun.sleep(30);",
    "  expect(b).toBe(2);",
    "});",
    "",
  ].join("\n");
  expect(rules("a.test.ts", src).some((r) => r.startsWith("stacked"))).toBe(true);
});

test("one short barrier plus a poll helper is the allowed shape", () => {
  const src = [
    'test("bound", async () => {',
    "  await Bun.sleep(20);",
    "  expect(absence).toBe(0);",
    '  await waitFor("flush", () => disk.count === 4);',
    "  expect(disk.count).toBe(4);",
    "});",
    "",
  ].join("\n");
  expect(rules("a.test.ts", src)).toHaveLength(0);
});

test("long sleeps are sequencing with intent, not a flake bound", () => {
  const src = [
    'test("patient", async () => {',
    "  await Bun.sleep(100);",
    "  expect(a).toBe(1);",
    "  await Bun.sleep(100);",
    "  expect(b).toBe(2);",
    "});",
    "",
  ].join("\n");
  expect(rules("a.test.ts", src)).toHaveLength(0);
});
