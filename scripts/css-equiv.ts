/**
 * Prove that a token migration moved no pixel.
 *
 * The design-system migration is ~600 spellings of the same values — `12px` becomes
 * `var(--space-3)`, `rgba(6,8,12,0.72)` becomes `var(--scrim)` — and "trust me, it is
 * the same" is not a review. This script decides it: it takes the stylesheets at two
 * revisions, expands every `var(--…)` against that revision's own `tokens.css`,
 * normalises the ways a colour can be spelled, and compares. Identical output means
 * the tokens carry the same values the rules used to hand-pick, in the same order, in
 * the same rules. Anything else prints the first differences and exits 1.
 *
 * It compares the source stylesheets rather than the built bundle on purpose: the
 * bundler passes custom properties through untouched, and this way the proof needs no
 * build and points at the file a reviewer can read.
 *
 * Usage: bun scripts/css-equiv.ts [--base <ref>] [--head <ref|worktree>]
 *
 * `--base` defaults to the tag `tokens-before` when the branch has one — the revision
 * marked before the first migration commit, so a flow's visible fixes do not show up
 * as failures of a claim they never made — and otherwise to the merge-base with
 * `origin/main`.
 */

import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const argv = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(name);
  const value = at >= 0 ? argv[at + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
};

const hasRef = (ref: string) => {
  try {
    execSync(`git rev-parse --verify --quiet ${ref}`, { cwd: ROOT, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

const baseOption = option("--base");
const headRef = option("--head") ?? "worktree";

const read = (ref: string | undefined, path: string): string => {
  if (!ref || ref === "worktree") return readFileSync(join(ROOT, path), "utf-8");
  try {
    return execSync(`git show ${ref}:${path}`, {
      cwd: ROOT,
      maxBuffer: 64 * 1024 * 1024,
    }).toString();
  } catch {
    return "";
  }
};

/** The token definitions one revision declares, across every stylesheet it has. */
function tokensAt(ref: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  const list = cssFiles(ref);
  for (const path of list)
    for (const m of read(ref, path).matchAll(/(--[a-z0-9_-]+)\s*:\s*([^;]+);/g))
      map.set(m[1] as string, (m[2] as string).trim());
  return map;
}

function cssFiles(ref: string | undefined): string[] {
  if (!ref || ref === "worktree") {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const entry of execSync(`find ${dir} -name '*.css' -not -path '*/node_modules/*'`, {
        cwd: ROOT,
      })
        .toString()
        .split("\n"))
        if (entry) out.push(relative(ROOT, entry.trim()).replace(/^\/+/, ""));
    };
    walk("web/src");
    return out.sort();
  }
  return execSync(`git ls-tree -r --name-only ${ref} -- web/src`, { cwd: ROOT })
    .toString()
    .split("\n")
    .filter((p) => p.endsWith(".css"))
    .sort();
}

function expand(text: string, tokens: Map<string, string>): string {
  let out = text;
  for (let round = 0; round < 8; round++) {
    const next = out.replace(
      /var\(\s*(--[a-z0-9_-]+)\s*(?:,\s*([^()]*?))?\s*\)/g,
      (all, name, fallback) => {
        const value = tokens.get(name as string);
        return value ?? (fallback as string) ?? all;
      },
    );
    if (next === out) break;
    out = next;
  }
  return out;
}

/** One spelling per colour, so `rgba(0, 0, 0, .55)` and `rgb(0 0 0 / 55%)` compare equal. */
function normalizeColours(text: string): string {
  return text.replace(/rgba?\(([^)]*)\)/g, (all, inner: string) => {
    const parts = inner
      .replace(/\//g, " / ")
      .split(/[\s,]+/)
      .filter(Boolean);
    if (parts.length < 3 || parts.some((p) => !/^(?:\d+%?|0?\.\d+|1(\.0+)?)$/.test(p))) return all;
    const channel = (p: string) =>
      p.endsWith("%") ? String(Math.round((parseFloat(p) / 100) * 255)) : p;
    const [red, green, blue] = parts as [string, string, string];
    const [r, g, b] = [channel(red), channel(green), channel(blue)];
    let alpha = parts[4] ?? parts[3];
    if (alpha === undefined) return `rgb(${r} ${g} ${b})`.toLowerCase();
    alpha = alpha.endsWith("%") ? String(parseFloat(alpha) / 100) : alpha;
    if (/^0?\.?\d+$/.test(alpha)) alpha = String(parseFloat(alpha));
    return `rgb(${r} ${g} ${b} / ${alpha})`.toLowerCase();
  });
}

function normalize(text: string): string {
  const noComments = text
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
  return (
    normalizeColours(noComments)
      .replace(/#([0-9a-f])([0-9a-f])([0-9a-f])(?![0-9a-f])/g, "#$1$1$2$2$3$3")
      // A token taken back is the same length pulled the other way: the stylesheet now
      // says which measure it reverses, and that is what the proof must not trip over.
      // Folded before the space-stripping below, which would glue the shorthand apart.
      .replace(/calc\((-?\d*\.?\d+px)\s*\*\s*-1\)/g, "-$1")
      .replace(/\s*([{}:;,()])\s*/g, "$1")
      .trim()
  );
}

function show(side: string | undefined): { path: string; css: string }[] {
  const tokens = tokensAt(side);
  return cssFiles(side).map((path) => ({
    path,
    css: normalize(expand(read(side, path), tokens)),
  }));
}

const baseRef =
  baseOption ??
  (hasRef("tokens-before")
    ? "tokens-before"
    : execSync("git merge-base HEAD origin/main", { cwd: ROOT }).toString().trim());

// The tokens file is the definition side of the proof, not a consumer of it: a
// migration adds names to it, and a changed value is where a consumer's expansion
// would disagree — so it is read for its definitions and left out of the compare.
const isTokens = (path: string) => path.endsWith("tokens.css");
const atBase = show(baseRef).filter((f) => !isTokens(f.path));
const atHead = show(headRef).filter((f) => !isTokens(f.path));

console.log(`css-equiv: ${baseRef} → ${headRef}`);
console.log(
  `  tokens defined: ${tokensAt(baseRef).size} at base · ${tokensAt(headRef).size} at head`,
);

let diffs = 0;
for (const before of atBase) {
  const after = atHead.find((f) => f.path === before.path);
  if (!after) {
    console.log(`  − ${before.path}: removed`);
    diffs++;
    continue;
  }
  if (before.css === after.css) {
    console.log(`  = ${before.path}: identical once every token is expanded`);
    continue;
  }
  let at = 0;
  while (at < before.css.length && before.css[at] === after.css[at]) at++;
  console.log(`  ≠ ${before.path}: differs from character ${at}`);
  console.log(`      base: …${before.css.slice(Math.max(0, at - 60), at + 60)}…`);
  console.log(`      head: …${after.css.slice(Math.max(0, at - 60), at + 60)}…`);
  diffs++;
  if (diffs >= 8) break;
}

if (diffs) {
  console.error(
    `\n✗ ${diffs} stylesheet(s) changed what they paint — expand the tokens and compare.`,
  );
  process.exit(1);
}
console.log("\n✓ every rule paints exactly what it painted at the base revision");
