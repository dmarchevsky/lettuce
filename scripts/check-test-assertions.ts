/**
 * Tests that cannot fail are worse than no tests: they say "verified" while
 * checking nothing, and the suite stays green while the behavior rots. Every
 * finding of this class in the reflection ledger (r73, 13 hits; r90, 18 hits)
 * was caught by a human reading a diff, never by a tool — biome has no rule for
 * any of it (probed 2026-11: nursery `useExpect` and `noConditionalExpect` are
 * both silent). This is the grep-level gate that closes that gap: three cheap
 * static shapes, run as a stage of `bun run verify`.
 *
 * 1. **Matcher-less `expect(...)`** — `expect(path.endsWith(".gif"));` passes
 *    whatever the path is; only `expect(x).toBe(y)` can fail. A call not
 *    followed by a matcher chain is flagged.
 * 2. **Selector loops that pass on zero elements** — `querySelectorAll(sel)`
 *    matched by nothing makes `.forEach(assert)` iterate nothing; the classic
 *    vacuous assertion (`p.muted small`, fixed in ae7b293). Flag the direct
 *    `querySelectorAll(...).forEach(` chain in test files and ui-check.
 * 3. **Stacked sleep barriers** — two or more short (`≤50 ms`) `Bun.sleep`
 *    waits inside one `test` body assert on async state after fixed sleeps and
 *    lose under full-suite load (the pi.test.ts flakes, r90). Sequence on the
 *    file's own poll helper instead; keep at most one short barrier per test.
 *    Existing bodies are baselined by name — the ratchet holds the line where
 *    the class already stands, it cannot be joined silently.
 *
 * Comments and string/template literals are masked out before scanning, so a
 * quoted example never matches and positions stay exact.
 *
 * Usage: bun scripts/check-test-assertions.ts
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;

/** Where a matcher-less expect or a zero-element loop counts as vacuous. */
const FILE_GLOB = /\.test\.[cm]?[jt]sx?$/;
const ADDITIONAL_SCANNED = ["scripts/ui-check.ts"];

/** Short-sleep barrier baseline: file → exact test names allowed to stack. */
const TIMING_BASELINE: Record<string, string[]> = {};

interface Finding {
  file: string;
  line: number;
  rule: string;
  detail: string;
}

function trackedTestFiles(): string[] {
  const result = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: ROOT });
  if (result.exitCode !== 0) {
    console.error("git ls-files failed — is this a git checkout?");
    process.exit(1);
  }
  const files = result.stdout
    .toString()
    .split("\0")
    .filter((f) => f.length > 0 && (FILE_GLOB.test(f) || ADDITIONAL_SCANNED.includes(f)));
  return files;
}

/**
 * Return a copy of `text` with comment bodies and string/template-literal
 * interiors replaced by spaces (quotes, delimiters and every offset kept).
 * Scanning the mask cannot match prose or fixture text, and line/column
 * numbers still address the original.
 */
function mask(text: string): string {
  const out = text.split("");
  const blank = (from: number, to: number) => {
    for (let i = from; i < to && i < out.length; i++) if (out[i] !== "\n") out[i] = " ";
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      blank(i, end === -1 ? text.length : end);
      i = end === -1 ? text.length : end;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === "\\") j += 2;
        else if (text[j] === c) break;
        else j++;
      }
      blank(i + 1, j);
      i = j + 1;
      continue;
    }
    if (c === "/" && startsRegex(text, i)) {
      // A regex literal may hold quotes, parens and brackets — without this a
      // quote class like /["x]/ opens a phantom string and blanks the rest of
      // the file, silently blinding the checker (a review caught exactly this).
      let j = i + 1;
      let inClass = false;
      while (j < text.length) {
        const r = text[j];
        if (r === "\\") j += 2;
        else if (r === "\n")
          break; // not a regex after all — fall through as division
        else if (r === "[") {
          inClass = true;
          j++;
        } else if (r === "]") {
          inClass = false;
          j++;
        } else if (r === "/" && !inClass) break;
        else j++;
      }
      if (j < text.length && text[j] === "/") {
        blank(i + 1, j);
        i = j + 1;
        continue;
      }
    }
    if (c === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    i++;
  }
  return out.join("");
}

/**
 * Is the `/` at `i` the start of a regex literal (not a division)? Decided by
 * the previous significant character: a regex can only start where no operand
 * can end. Good enough for test code, which is all this scans.
 */
function startsRegex(text: string, i: number): boolean {
  let j = i - 1;
  while (j >= 0 && /\s/.test(text[j] ?? "")) j--;
  if (j < 0) return true;
  const prev = text[j] ?? "";
  if (/[=(!&|?{[,;:{}]/.test(prev)) return true;
  if (/[)\]'"`\w.]/.test(prev)) return false;
  return true; // operators like + - * % ^ ~ < >
}

/** Index just past the `)` closing the `(` at `open`, skipping strings/comments (text already masked). */
function closeParen(masked: string, open: number): number {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if (masked[i] === "(") depth++;
    else if (masked[i] === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

function checkExpectCalls(file: string, text: string, masked: string, findings: Finding[]): void {
  const open = /(?<![\w$.])expect\s*\(/g;
  for (const m of masked.matchAll(open)) {
    const close = closeParen(masked, m.index + m[0].length - 1);
    if (close === -1) continue;
    // A matcher chain (`.toBe`, `.not.toBe`, `.resolves.toThrow`…) always
    // starts with `.` right after the closing paren — comments between are
    // already masked to spaces. Anything else — `;` in particular — asserts
    // nothing.
    const next = masked.slice(close + 1).match(/^\s*(.)/);
    if (next && next[1] === ".") continue;
    findings.push({
      file,
      line: lineOf(text, m.index),
      rule: "matcher-less expect",
      detail: text
        .slice(m.index, close + 1)
        .replace(/\s+/g, " ")
        .slice(0, 90),
    });
  }
}

function checkVacuousSelectorLoops(
  file: string,
  text: string,
  masked: string,
  findings: Finding[],
): void {
  const loop = /\.querySelectorAll\s*(?:<[^>]*>)?\s*\([^)]*\)\s*\.forEach\s*\(/g;
  for (const m of masked.matchAll(loop)) {
    findings.push({
      file,
      line: lineOf(text, m.index),
      rule: "querySelectorAll(...).forEach (passes on zero matches)",
      detail:
        "assert the NodeList is non-empty, or iterate via a guard that fails when nothing matches",
    });
  }
}

/** Test bodies: `test("<name>"` / `it("<name>"`, located on the mask, named from the raw text. */
function testBodies(text: string, masked: string): { name: string; start: number; end: number }[] {
  const bodies: { name: string; start: number; end: number }[] = [];
  const head = /(?:^|\s)(?:test|it)\s*(?:\.\w+(?:\([^)]*\))?)?\s*\(\s*[`'"]/g;
  for (const m of masked.matchAll(head)) {
    const quoteAt = m.index + m[0].lastIndexOf(m[0][m[0].length - 1] ?? "");
    const quote = masked[quoteAt] ?? "";
    if (!"`'\"".includes(quote)) continue;
    const closeAt = masked.indexOf(quote, quoteAt + 1);
    if (closeAt === -1) continue;
    const name = text.slice(quoteAt + 1, closeAt); // raw: the mask blanked it
    const brace = masked.indexOf("{", closeAt);
    if (brace === -1) continue;
    let depth = 0;
    let end = brace;
    for (; end < masked.length; end++) {
      if (masked[end] === "{") depth++;
      else if (masked[end] === "}") {
        depth--;
        if (depth === 0) break;
      }
    }
    bodies.push({ name, start: brace, end });
  }
  return bodies;
}

function checkTimingBarriers(
  file: string,
  text: string,
  masked: string,
  findings: Finding[],
): void {
  const allowed = TIMING_BASELINE[file] ?? [];
  for (const body of testBodies(text, masked)) {
    const shorts = [
      ...masked.slice(body.start, body.end).matchAll(/Bun\.sleep\(\s*(\d+)\s*\)/g),
    ].filter((m) => Number(m[1]) <= 50);
    if (shorts.length < 2) continue;
    if (allowed.includes(body.name)) continue;
    const firstHit = shorts[0];
    if (!firstHit) continue;
    const first = masked.indexOf(firstHit[0], body.start);
    findings.push({
      file,
      line: lineOf(text, first),
      rule: `stacked sub-50ms sleep barriers (${shorts.length} in this test)`,
      detail: `poll the asserted condition with a helper bounded by one loose ceiling instead: ${JSON.stringify(
        body.name,
      )}`,
    });
  }
}

/** Every vacuous-test shape in one file's source. Exported for tests/. */
export function checkSource(file: string, text: string): Finding[] {
  const out: Finding[] = [];
  const masked = mask(text);
  checkExpectCalls(file, text, masked, out);
  checkVacuousSelectorLoops(file, text, masked, out);
  checkTimingBarriers(file, text, masked, out);
  return out;
}

if (import.meta.main) {
  const findings: Finding[] = [];
  let scanned = 0;

  for (const file of trackedTestFiles()) {
    let text: string;
    try {
      text = readFileSync(join(ROOT, file), "utf8");
    } catch {
      continue; // deleted-but-tracked or unreadable
    }
    scanned++;
    findings.push(...checkSource(file, text));
  }

  if (findings.length > 0) {
    console.error(
      `\n✗ check-test-assertions found ${findings.length} vacuous-test shape(s) ` +
        `(scanned ${scanned} test files):\n`,
    );
    for (const f of findings.slice(0, 40))
      console.error(`  - ${f.file}:${f.line}: ${f.rule} — ${f.detail}`);
    if (findings.length > 40) console.error(`  … and ${findings.length - 40} more`);
    console.error(
      "\n  Every one of these passes whether or not the behavior is there.\n" +
        "  Give each assertion a matcher that can fail, a loop that starts\n" +
        "  non-empty, and one loose ceiling instead of stacked short sleeps.\n",
    );
    process.exit(1);
  }

  console.log(`✓ test-assertions check green — ${scanned} test files, no vacuous shapes`);
}
