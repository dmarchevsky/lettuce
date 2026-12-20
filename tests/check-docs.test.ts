/**
 * The docs gate must fire on the claims prose actually makes, and stay quiet on
 * syntax that is quoted as an example — and its AGENTS.md budget call must name
 * the fix instead of starting a byte hunt. Run under `bun test`.
 */
import { expect, test } from "bun:test";
import {
  SIZE_BUDGET_BYTES as BUDGET,
  linksIn,
  reviewGuideBudget,
  stripCode,
  SIZE_OVERAGE_TOLERANCE_BYTES as TOLERANCE,
} from "../scripts/check-docs.ts";

test("quoted markdown inside inline code is never a link claim", () => {
  const changelogLine = "Fixed `![dog](generated/x.png)` rendering on result cards.";
  expect(linksIn(changelogLine)).toEqual([]);
  // The same syntax in prose stays a claim the gate must check.
  expect(linksIn("See the [guide](docs/upstream-notes.md) for details.")).toEqual([
    "docs/upstream-notes.md",
  ]);
});

test("fenced blocks are stripped; prose between them survives", () => {
  const md = [
    "before [a](x.md)",
    "```md",
    "![dog](generated/x.png)",
    "[b](missing.md)",
    "```",
    "after [c](y.md)",
  ].join("\n");
  expect(linksIn(md)).toEqual(["x.md", "y.md"]);
});

test("an unclosed fence does not switch the scans off for the rest of the file", () => {
  // A stray fence line is malformed prose, not a quoted example: the gate must stay on below it.
  const md = "prose [a](x.md)\n```\nnever closed [b](y.md)";
  expect(linksIn(md)).toEqual(["x.md", "y.md"]);
});

test("tilde fences close like backtick fences", () => {
  const md = "before [a](x.md)\n~~~\n[b](missing.md)\n~~~\nafter [c](y.md)";
  expect(linksIn(md)).toEqual(["x.md", "y.md"]);
});

test("stripCode blanks code without moving text, and can keep inline spans", () => {
  const md = "a `q.md#x` b\n\n```sh\nfenced.md\n```\n\nc";
  const fenced = stripCode(md);
  expect(fenced.length).toBe(md.length);
  expect(fenced).toContain("`q.md#x`"); // inline references stay checkable by default
  expect(fenced).not.toContain("fenced.md");
  const both = stripCode(md, { inline: true });
  expect(both).not.toContain("q.md");
  expect(both.startsWith("a ")).toBe(true);
  expect(both.endsWith("\n\nc")).toBe(true);
});

test("a one-byte overage is a warning, not a red gate", () => {
  const verdict = reviewGuideBudget(BUDGET + 1);
  expect(verdict.level).toBe("warn");
  expect(verdict.level === "warn" && verdict.message).toContain("1 byte over");
});

test("an overage past the tolerance fails and names the only fix", () => {
  const verdict = reviewGuideBudget(BUDGET + TOLERANCE + 1);
  expect(verdict.level).toBe("fail");
  expect(verdict.level === "fail" && verdict.message).toContain(`${TOLERANCE + 1} bytes over`);
  expect(verdict.level === "fail" && verdict.message).toContain(".agents/skills/");
});

test("headroom inside the warning band still warns; comfortable size is quiet", () => {
  const tight = reviewGuideBudget(BUDGET - 1);
  expect(tight.level).toBe("warn");
  expect(tight.level === "warn" && tight.message).toContain("of headroom left");
  expect(reviewGuideBudget(BUDGET - TOLERANCE - 1).level).toBe("ok");
  // Exactly at budget is no room at all: it stays in the warning tier, as it did before.
  expect(reviewGuideBudget(BUDGET).level).toBe("warn");
});
