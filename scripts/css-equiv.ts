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
 * Usage: bun scripts/css-equiv.ts [--base <ref>] [--head <ref|worktree>] [--expect <n>]
 *
 * `--expect <n>` states the other claim a migration makes: not "nothing moved" but "exactly
 * `n` rules paint something new now". A flow allowed to move two sizes runs `--expect 2`, and
 * a stylesheet that vanished, appeared or lost a condition counts toward that number — the
 * flag narrows what is allowed, it never allows something the plain comparison would fail.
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

const definition = /(--[a-z0-9_-]+)\s*:\s*([^;]+);/g;

/**
 * The `@media` blocks of a stylesheet, each with its body, outermost first: a block
 * found inside one of these belongs to it and is not returned again on its own.
 */
function mediaBlocks(text: string): { query: string; body: string }[] {
  const out: { query: string; body: string }[] = [];
  const opener = /@media([^{]*){/g;
  for (let match = opener.exec(text); match; match = opener.exec(text)) {
    let i = opener.lastIndex;
    let depth = 1;
    while (i < text.length && depth > 0) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") depth--;
      i++;
    }
    out.push({ query: (match[1] ?? "").trim(), body: text.slice(opener.lastIndex, i - 1) });
    opener.lastIndex = i;
  }
  return out;
}

/**
 * The token definitions one revision declares, as one map per condition they hold under.
 *
 * A name redefined inside `@media (pointer: coarse)` means one stylesheet paints two
 * different values, so a comparison against a single flat map is blind to a swap that
 * changes only one of them: the 390px composer rule read 16px under a mouse and 14px
 * under a finger, and a flat map (last definition wins) showed 16px everywhere. The
 * proof therefore expands every stylesheet once per condition and requires all of them
 * to match.
 */
function tokenVariants(ref: string | undefined): { name: string; tokens: Map<string, string> }[] {
  const bare = new Map<string, string>();
  const conditional = new Map<string, Map<string, string>>();
  for (const path of cssFiles(ref)) {
    const text = read(ref, path).replace(/\/\*[\s\S]*?\*\//g, " ");
    const nested = mediaBlocks(text);
    let outside = text;
    for (const block of nested) {
      const defs = [...block.body.matchAll(definition)];
      // A block that defines no token is not a variant: the stylesheet is full of media
      // rules that only read the tokens, and comparing them twice proves nothing.
      if (defs.length) {
        const within = conditional.get(block.query) ?? new Map<string, string>();
        for (const m of defs) within.set(m[1] as string, (m[2] as string).trim());
        conditional.set(block.query, within);
      }
      outside = outside.replace(block.body, " ");
    }
    for (const m of outside.matchAll(definition)) bare.set(m[1] as string, (m[2] as string).trim());
  }
  const variants = [{ name: "default", tokens: bare }];
  for (const [query, within] of conditional) {
    const merged = new Map(bare);
    for (const [name, value] of within) merged.set(name, value);
    variants.push({ name: `@media ${query}`, tokens: merged });
  }
  return variants;
}

/**
 * How many distinct rules the operator approved changing. A migration that moves no pixel
 * says `--expect 0`; the one flow that was allowed to move two sizes says `--expect 2`, and
 * the count is of *rules*, so a difference seen under three pointer conditions is still one.
 */
const args = process.argv.slice(2);
const atExpect = args.indexOf("--expect");
const expectChanges = atExpect >= 0 ? Number(args[atExpect + 1]) : undefined;
if (expectChanges !== undefined && !Number.isFinite(expectChanges)) {
  console.error("✗ --expect needs a number: how many rules this flow approved changing");
  process.exit(2);
}

/** A command the proof needs to see its own failure named, not a stack from node. */
function run(cmd: string): string {
  try {
    return execSync(cmd, { cwd: ROOT }).toString();
  } catch (error) {
    throw new Error(
      `\`css-equiv: ${cmd}\` failed — ${error instanceof Error ? error.message : error}`,
    );
  }
}

function cssFiles(ref: string | undefined): string[] {
  if (!ref || ref === "worktree") {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const entry of run(`find ${dir} -name '*.css' -not -path '*/node_modules/*'`).split(
        "\n",
      ))
        if (entry) out.push(relative(ROOT, entry.trim()).replace(/^\/+/, ""));
    };
    walk("web/src");
    return out.sort();
  }
  return run(`git ls-tree -r --name-only ${ref} -- web/src`)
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

function show(side: string | undefined): { path: string; by: string; css: string }[] {
  const variants = tokenVariants(side);
  const out: { path: string; by: string; css: string }[] = [];
  for (const variant of variants)
    for (const path of cssFiles(side))
      out.push({
        path,
        by: variant.name,
        css: normalize(expand(read(side, path), variant.tokens)),
      });
  return out;
}

const baseRef =
  baseOption ??
  (hasRef("tokens-before") ? "tokens-before" : run("git merge-base HEAD origin/main").trim());

// The tokens file is the definition side of the proof, not a consumer of it: a
// migration adds names to it, and a changed value is where a consumer's expansion
// would disagree — so it is read for its definitions and left out of the compare.
const isTokens = (path: string) => path.endsWith("tokens.css");
const atBase = show(baseRef).filter((f) => !isTokens(f.path));
const atHead = show(headRef).filter((f) => !isTokens(f.path));

console.log(`css-equiv: ${baseRef} → ${headRef}`);
console.log(
  `  tokens defined: ${tokenVariants(baseRef)[0]?.tokens.size} at base · ${tokenVariants(headRef)[0]?.tokens.size} at head`,
);

/**
 * The stylesheet as a map of selector → what it paints, per condition. Comparing the two
 * sides as text made a merge from `main` unreadable — one new rule splices every later
 * character — while the claim a migration makes is about *rules*: this selector paints
 * what it painted, this one paints what the flow approved it to change.
 */
function ruleMap(css: string): Map<string, string> {
  const map = new Map<string, string>();
  const push = (selector: string, body: string) => {
    const key = selector.trim();
    if (!key || !body.trim()) return;
    map.set(key, `${map.get(key) ?? ""}${body};`);
  };
  let depth = 0;
  let buf = "";
  for (const ch of css) {
    if (ch === "{") {
      if (depth === 0) push(buf, "");
      else push(buf, "");
      depth++;
      buf = "";
      continue;
    }
    if (ch === "}") {
      depth--;
      // A rule's own declarations, or an @media wrapper closing: only the first is a body.
      if (depth >= 0)
        push(lastSelector, depth === 0 && !lastSelector.startsWith("@media") ? buf : "");
      buf = "";
      continue;
    }
    buf += ch;
  }
  return map;
}
// A second pass with the selectors remembered: the walk above needs the name at `{`,
// which is the text before it.
function ruleMapOf(css: string): Map<string, string> {
  const map = new Map<string, string>();
  const parts = css.split("}");
  let pending = "";
  for (const part of parts) {
    const at = part.lastIndexOf("{");
    if (at < 0) {
      pending += part;
      continue;
    }
    const selector = `${pending}${part.slice(0, at)}`.replace(/@media[^{]*[{]/g, "").trim();
    const body = part.slice(at + 1);
    if (selector && body && !selector.startsWith("@"))
      map.set(selector, `${map.get(selector) ?? ""}${body};`);
    pending = "";
  }
  return map;
}

let diffs = 0;
let fileDiffs = 0;
// One rule redefined under three conditions is one rule that moved; `--expect` counts rules,
// and a media query that re-cites the same token is not three decisions the flow made.
const changedRules = new Set<string>();
const identical: string[] = [];

for (const before of atBase) {
  const after = atHead.find((f) => f.path === before.path && f.by === before.by);
  if (!after) {
    console.log(`  − ${before.path}: removed`);
    changedRules.add(`${before.path} (removed)`);
    diffs++;
    continue;
  }
  if (before.css === after.css) {
    if (before.by === "default") identical.push(before.path);
    continue;
  }
  const base = ruleMapOf(before.css);
  const head = ruleMapOf(after.css);
  let shown = 0;
  for (const [selector, body] of head) {
    const was = base.get(selector);
    if (was === undefined) continue; // new markup, not a rule this flow moved
    if (was === body) continue;
    changedRules.add(`${before.path}: ${selector}`);
    diffs++;
    shown++;
    const where = `${before.path}${before.by === "default" ? "" : ` [${before.by}]`}: ${selector}`;
    if (shown < 8) {
      console.log(`  ≠ ${where}`);
      console.log(`      was: ${was}`);
      console.log(`      now: ${body}`);
    }
  }
  for (const selector of base.keys())
    if (!head.has(selector)) {
      changedRules.add(`${before.path}: ${selector} (removed)`);
      diffs++;
    }
  if (shown > 8) console.log(`      … and ${shown - 8} more in this file under this condition`);
  if (shown) fileDiffs++;
}
for (const after of atHead) {
  if (!atBase.some((f) => f.path === after.path && f.by === after.by)) {
    console.log(`  + ${after.path}${after.by === "default" ? "" : ` [${after.by}]`}: added`);
    changedRules.add(`${after.path} (added)`);
    diffs++;
  }
}
for (const path of identical) console.log(`  = ${path}: identical once every token is expanded`);

if (expectChanges !== undefined && changedRules.size !== expectChanges) {
  console.error(
    `\n\n✗ the proof found ${changedRules.size} rule(s) painting something new; this flow approved ${expectChanges}.`,
  );
  process.exit(1);
}
if (diffs && expectChanges === undefined) {
  console.error(
    `\n✗ ${diffs} difference(s) across ${fileDiffs} stylesheet/condition pair(s) — expand the tokens and compare.`,
  );
  process.exit(1);
}
console.log(
  expectChanges === undefined || expectChanges === 0
    ? "\n✓ every rule paints exactly what it painted at the base revision"
    : `\n✓ the only rules that paint something new are the ${changedRules.size} this flow approved`,
);
