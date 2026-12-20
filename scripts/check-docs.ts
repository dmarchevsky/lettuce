/**
 * Asserts the engineering guide and the skills stay honest.
 *
 * `AGENTS.md` is in every session's context, and the moment a pointer in it is
 * stale an agent burns a turn chasing a file that is not there. Everything here
 * is an assertion, not a suggestion:
 *
 *   - `AGENTS.md` is the context file, `CLAUDE.md` is a symlink to it, and the
 *     whole guide stays inside its context budget (a small overage is a warning;
 *     the fix it names is always a paragraph moved into a skill).
 *   - every `docs/x.md#anchor` reference in the guide, the skills and the docs
 *     resolves to a real heading (GitHub's slug rules).
 *   - every relative markdown link resolves to a file that exists.
 *   - the anchor and link scans read prose outside code: fenced blocks are
 *     stripped for both, inline code spans for the link scan, so a changelog
 *     entry may write `` `![dog](generated/x.png)` `` to describe a bug without
 *     the gate demanding it link the file it quotes.
 *   - every repo path mentioned in the guide or a skill exists.
 *   - every `bun run <name>` in the guide is a real script.
 *   - every skill has valid frontmatter — one a real YAML parser accepts, not just
 *     the regexes here — and is named in the guide so it is actually discoverable.
 *   - every `.class` and `--token` the UI suites and the UI skills cite still exists
 *     in `web/src` (delegated to `check-ui-claims.ts`, which also reports assertions
 *     that can no longer fail).
 *
 * Usage: bun scripts/check-docs.ts [--print-size]
 */

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const ROOT = resolve(new URL("..", import.meta.url).pathname);

/**
 * The always-loaded guide's budget. 81 KB → ~35 KB on 2026-10-02 (task-scoped mechanics moved to
 * `.agents/skills/`), ~28 KB on 2026-10-05, and ~19 KB on 2026-12-08 (the docs diet: duplicated rules
 * single-sourced, stories cut to a clause). This number is that state plus room to grow, not a target.
 * Raise it only by deleting something else, and say what you added.
 */
export const SIZE_BUDGET_BYTES = 22_000;

/**
 * How far past the budget still passes with a warning. A fold that lands 1 byte over spends more on
 * red runs than the byte is worth — the overage itself is the finding, not a reason to hunt single
 * bytes. Past this band the budget fails, and the only honest fix is the one the message names.
 */
export const SIZE_OVERAGE_TOLERANCE_BYTES = Math.round(SIZE_BUDGET_BYTES * 0.05);

const GUIDE = "AGENTS.md";

/**
 * Replace fenced code blocks — always — and inline code spans (with `inline: true`) with spaces.
 *
 * The prose scans must not read quoted markdown as markup: a changelog line that says the broken
 * image read `![dog](generated/x.png)` describes the bug, it does not link the file. Offsets are
 * preserved (characters become spaces, newlines stay) so a failure still cites the right line.
 * Inline references stay checkable on purpose: a real `docs/x.md#anchor` written inside backticks
 * is still a reference, only whole example blocks are dropped even for the anchor scan.
 */
export function stripCode(md: string, { inline = false }: { inline?: boolean } = {}): string {
  const blank = (s: string): string => s.replace(/[^\n]/g, " ");
  const lines = md.split("\n");
  // Blank a fence only once its closer is found. A fence that never closes is malformed prose,
  // not a quoted example — blanking its open-to-EOF tail would switch the scans off for the
  // rest of the file in silence, the one failure mode a docs gate must not have.
  let open = -1;
  let fence = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      const marker = close?.[1];
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) {
        for (let j = open; j <= i; j++) lines[j] = blank(lines[j] ?? "");
        fence = "";
      }
      continue;
    }
    const start = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (start?.[1]) {
      fence = start[1];
      open = i;
    }
  }
  let out = lines.join("\n");
  if (inline) {
    // A run of N backticks opens a span that closes on the next run of exactly N, content not
    // starting or ending in a backtick — the CommonMark shortcut, in one regex. Known trade-off:
    // unlike CommonMark it can pair two spans across a blank line; the lazy match limits the
    // damage to the prose between them, and no scanned file here does that (block examples
    // use fences).
    out = out.replace(/(`+)(?:[^`]|[^`][\s\S]*?[^`])\1(?!`)/g, blank);
  }
  return out;
}

export type BudgetVerdict =
  | { level: "ok" }
  | { level: "warn"; message: string }
  | { level: "fail"; message: string };

/**
 * The budget call for one guide size, as one verdict so the overage is reported once.
 *
 * Four red runs once chased 158 → 25 → 24 → 1 → 2 bytes because the gate said "over" and never said
 * where to cut. So: a small overage keeps the warning tier it already prints, and every "over" names
 * the fix that actually works — move a paragraph into a skill, in one pass, not article-shaving.
 */
export function reviewGuideBudget(size: number): BudgetVerdict {
  const plural = (n: number): string => `${n} byte${n === 1 ? "" : "s"}`;
  const over = size - SIZE_BUDGET_BYTES;
  if (over > SIZE_OVERAGE_TOLERANCE_BYTES) {
    return {
      level: "fail",
      message:
        `${GUIDE} is ${plural(over)} over its context budget (${size} of ${SIZE_BUDGET_BYTES} bytes) — ` +
        "the fix is to move a whole task-scoped paragraph into .agents/skills/, in one pass, " +
        "and say what you added; do not trim byte by byte.",
    };
  }
  if (over > 0) {
    return {
      level: "warn",
      message:
        `${GUIDE} is ${plural(over)} over its budget (${size} of ${SIZE_BUDGET_BYTES} bytes) — inside the ` +
        `${plural(SIZE_OVERAGE_TOLERANCE_BYTES)} tolerance, so green; the real fix stays to move ` +
        "a paragraph into .agents/skills/.",
    };
  }
  const headroom = SIZE_BUDGET_BYTES - size;
  if (headroom < SIZE_OVERAGE_TOLERANCE_BYTES) {
    return {
      level: "warn",
      message:
        `${GUIDE} has ${plural(headroom)} of headroom left (${((size / SIZE_BUDGET_BYTES) * 100).toFixed(1)}% of budget) —` +
        " a new paragraph needs a matching trim; move task-scoped prose into .agents/skills/ to buy room.",
    };
  }
  return { level: "ok" };
}

const failures: string[] = [];
const notes: string[] = [];

function check(ok: boolean, label: string, detail?: string) {
  if (!ok) failures.push(detail ? `${label} — ${detail}` : label);
}

/**
 * Is this frontmatter value a scalar a real YAML parser will read as a string?
 *
 * Pi parses `SKILL.md` frontmatter with the `yaml` package, and a plain (unquoted)
 * YAML scalar may not contain `": "` — `description: a: b` is a nested mapping,
 * which errors out as "Nested mappings are not allowed in compact mappings" and
 * drops the *whole file*: pi loads no skill from it, with no warning in the UI.
 * On 2026-10-04 that silently killed all twelve `lettuce-*` skills at once, while
 * the regex below happily read the description back out. Quote the value (single
 * quotes, doubling any `'`) when it needs a colon.
 */
function isYamlScalar(value: string): boolean {
  if (value === "") return true;
  const first = value[0] ?? "";
  if (first === "'" || first === '"') return true; // quoted: colons are inert inside
  // Anchors, aliases, block scalars and flow collections are not plain scalars.
  if ("[&*!|>`{[".includes(first)) return false;
  return !value.includes(": ") && !value.endsWith(":");
}

/** GitHub's anchor rules: lowercase, drop punctuation, spaces to hyphens. */
function slug(heading: string): string {
  return heading
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

function headingsOf(text: string): Set<string> {
  const set = new Set<string>();
  for (const line of text.split("\n")) {
    const match = /^#{1,6}\s+(.*)$/.exec(line);
    if (match?.[1]) set.add(slug(match[1]));
  }
  return set;
}

function read(path: string): string {
  return readFileSync(join(ROOT, path), "utf-8");
}

const LINK = /\[[^\]]*\]\(([^)\s]+)\)/g;

/**
 * The link hrefs a file really asserts, read from prose with inline code and fenced
 * blocks blanked — so quoted syntax like `` `![dog](generated/x.png)` `` is never a claim.
 */
export function linksIn(text: string): string[] {
  const hrefs: string[] = [];
  for (const match of stripCode(text, { inline: true }).matchAll(LINK)) {
    const href = match[1];
    if (href) hrefs.push(href);
  }
  return hrefs;
}

/** `docs/x.md#anchor`, `../../../docs/x.md#anchor`, `[text](x.md#anchor)`. */
const MD_REF =
  /(?:\.\.?\/|[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.<>{}*-]+)*\/)?([A-Za-z0-9_.-]+\.md)(#([a-zA-Z0-9_-]+))?/g;

/** Bare `persona.md`-style mentions of files that are not ours to check. */
function looksLikeOurDoc(from: string, full: string): boolean {
  if (full.startsWith("./") || full.startsWith("../")) return true;
  const first = full.split("/")[0] ?? "";
  if (
    ["docs", "docker", "bff", "web", "scripts", ".agents", ".pi"].includes(first) ||
    ["README.md", "AGENTS.md", "CHANGELOG.md"].includes(full)
  ) {
    return true;
  }
  // A relative link written from a skill or prompt two levels down.
  return existsSync(resolve(dirname(join(ROOT, from)), full.split("#")[0] ?? full));
}

/**
 * Only slash-bearing paths are checked. A bare `turn-errors.ts` is a name, not
 * a path, and half of them live in the container or upstream.
 */
const PATH_REF = /`((?:bff|web|docker|docs|scripts|\.pi|\.agents)\/[A-Za-z0-9_./*{}<>-]*)`/g;

/**
 * The other direction: a real script the guide never mentions.
 *
 * `bun run check-release-hygiene` enforced the changelog rule for weeks before `AGENTS.md` named
 * it, which is how a gate becomes folklore — the rule survives in prose while nobody reads the
 * tool that enforces it. The self-explanatory ones are exempt because a row would only restate the
 * name; everything else owes one.
 */
const COMMANDS_EXEMPT = new Set([
  "lint",
  "format",
  "typecheck",
  "test",
  "build",
  "dev",
  "build-info",
  "screenshots",
]);

function main(): void {
  /** Files whose prose references get the anchor and path checks. */
  const SCANNED = [
    "AGENTS.md",
    "README.md",
    "CHANGELOG.md",
    "docs/upstream-notes.md",
    "docs/CONFIGURATION.md",
  ];
  for (const dir of [".agents/skills", ".pi/prompts"]) {
    const abs = join(ROOT, dir);
    if (!existsSync(abs)) continue;
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      // Skills are directories with a SKILL.md; prompt templates are flat .md files.
      // Both are harness prose every session reads, so both get the same checks.
      const file = entry.isDirectory()
        ? join(dir, entry.name, "SKILL.md")
        : entry.isFile() && entry.name.endsWith(".md")
          ? join(dir, entry.name)
          : "";
      if (file && existsSync(join(ROOT, file))) SCANNED.push(file);
    }
  }

  /** Paths that are legitimately absent: gitignored, generated, or inside the container. */
  const ABSENT_OK = [
    "docker/.env",
    "docker/secrets/",
    "node_modules/",
    "web/dist/",
    "dist/",
    ".ui-check/",
    "web/dist",
    ".pi/remote-pi",
    ".pi/npm/",
    ".pi/git/",
    ".pi/sessions/",
    ".pi/settings.json",
    ".pi/skills/",
    ".pi/goals/",
    ".pi/plans/",
    ".claude/",
  ];

  // ---------------------------------------------------------------- guide shape

  const guidePath = join(ROOT, GUIDE);
  check(existsSync(guidePath), `${GUIDE} exists`);
  let guideText = "";
  if (existsSync(guidePath)) {
    guideText = read(GUIDE);
    const verdict = reviewGuideBudget(Buffer.byteLength(guideText));
    if (verdict.level === "fail") check(false, verdict.message);
    else if (verdict.level === "warn") console.log(`  ! ${verdict.message}`);
    const claude = join(ROOT, "CLAUDE.md");
    const isSymlink = existsSync(claude) && lstatSync(claude).isSymbolicLink();
    check(
      isSymlink && realpathSync(claude) === realpathSync(guidePath),
      "CLAUDE.md is a symlink to AGENTS.md",
      "Pi loads the first of AGENTS.md / CLAUDE.md per directory, so two real files means one " +
        "silently wins. Keep CLAUDE.md a symlink.",
    );
  }

  // ------------------------------------------------------------------- anchors

  const anchors = new Map<string, Set<string>>();
  function headings(file: string): Set<string> | null {
    const abs = join(ROOT, file);
    if (!existsSync(abs) || !statSync(abs).isFile()) return null;
    if (!anchors.has(file)) anchors.set(file, headingsOf(read(file)));
    return anchors.get(file) ?? null;
  }

  for (const from of SCANNED) {
    if (!existsSync(join(ROOT, from))) continue;
    // Fenced blocks only: an example in a block is not a claim, but a real reference an agent
    // typed inside inline code is, and silently un-checking it would weaken the gate.
    const text = stripCode(read(from));
    for (const match of text.matchAll(MD_REF)) {
      const [, file, , anchor] = match;
      if (!file) continue;
      const full = match[0];
      if (/node_modules|letta-code|package\.json/.test(full)) continue;
      if (/[*<>{}]/.test(full)) continue; // a glob or template path, e.g. lettuce-*/SKILL.md
      // A match that starts mid-token (`.agents/skills/lettuce-*/SKILL.md`) is part
      // of a glob or template, not a reference to one file.
      const before = text[(match.index ?? 0) - 1];
      if (before === "/" || before === "*" || before === "<") continue;
      if (!looksLikeOurDoc(from, full)) continue;
      // References are either relative to the file or root-relative; try both.
      const bare = (full.split("#")[0] ?? full) || ".";
      const target = [resolve(dirname(join(ROOT, from)), bare), resolve(ROOT, bare)].find(
        (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
      );
      if (!target) {
        failures.push(`${from}: references ${full}, which does not exist`);
        continue;
      }
      if (!anchor) continue;
      const rel = relative(ROOT, target).split(sep).join("/");
      const known = headings(rel);
      check(
        known?.has(anchor) ?? false,
        `${from}: anchor #${anchor} resolves in ${file}`,
        known ? `headings there: ${[...known].slice(0, 8).join(", ")}…` : `${file} is unreadable`,
      );
    }
  }

  // ------------------------------------------------------- relative md links []()

  for (const from of SCANNED) {
    if (!existsSync(join(ROOT, from))) continue;
    for (const href of linksIn(read(from))) {
      if (/^(https?:|mailto:|#)/.test(href)) continue;
      const [path, anchor] = href.split("#");
      if (!path) continue;
      const target = resolve(dirname(join(ROOT, from)), path);
      check(existsSync(target), `${from}: link ${href} points at a file`);
      if (anchor && existsSync(target)) {
        const rel = relative(ROOT, target).split(sep).join("/");
        check(headings(rel)?.has(anchor) ?? false, `${from}: link ${href} points at a heading`);
      }
    }
  }

  // -------------------------------------------------------------- repo paths

  for (const from of SCANNED) {
    if (!existsSync(join(ROOT, from))) continue;
    const text = read(from);
    const seen = new Set<string>();
    for (const match of text.matchAll(PATH_REF)) {
      const path = match[1] ?? "";
      if (seen.has(path)) continue;
      seen.add(path);
      if (/[<>*{}]/.test(path)) continue; // template or glob, not one path
      if (ABSENT_OK.some((prefix) => path.startsWith(prefix))) continue;
      if (path.startsWith("letta-code/")) continue; // the read-only upstream checkout
      if (path === "SKILL.md") continue;
      const exists =
        existsSync(join(ROOT, path)) ||
        existsSync(join(ROOT, path, "index.ts")) ||
        // `connection-lifecycle.ts` style mentions of files we name but do not own.
        existsSync(join(ROOT, "letta-code", path));
      check(exists, `${from}: path ${path} does not exist`);
    }
  }

  // ------------------------------------------------------------- commands table

  let scriptNames: string[] = [];
  try {
    scriptNames = Object.keys(JSON.parse(read("package.json")).scripts as Record<string, string>);
  } catch {
    check(
      false,
      "package.json parses with a scripts object",
      "the commands table check lost its input",
    );
  }
  const scripts = new Set(scriptNames);
  for (const from of SCANNED) {
    if (!existsSync(join(ROOT, from))) continue;
    for (const match of read(from).matchAll(/bun run ([a-z][a-z-]+)/g)) {
      const name = match[1];
      if (!name) continue;
      check(scripts.has(name), `${from}: bun run ${name} is a real script`);
    }
  }

  for (const name of scripts) {
    if (COMMANDS_EXEMPT.has(name)) continue;
    check(
      guideText.includes(name),
      `${GUIDE}: mentions bun run ${name}`,
      "add a row to the Commands table, or add the name to COMMANDS_EXEMPT in scripts/check-docs.ts " +
        "if the name says everything",
    );
  }

  // ------------------------------------------------------------------- skills

  const skillDirs = readdirSync(join(ROOT, ".agents/skills"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  check(skillDirs.length > 0, "at least one skill exists");
  for (const dir of skillDirs) {
    const file = `.agents/skills/${dir}/SKILL.md`;
    const text = read(file);
    const front = /^---\n([\s\S]*?)\n---\n/.exec(text);
    check(!!front, `${file}: has frontmatter`);
    if (!front) continue;
    const name = /^name:\s*(.+)$/m.exec(front[1] ?? "")?.[1]?.trim();
    const description = /^description:\s*(.+)$/m.exec(front[1] ?? "")?.[1]?.trim();
    check(name === dir, `${file}: name matches its directory`, `name: ${name}`);
    check(!!description && description.length > 40, `${file}: has a real description`);
    check(
      !!description && description.length <= 1024,
      `${file}: description is within pi's 1024-character limit`,
      `${description?.length ?? 0} chars`,
    );
    // Every key must be a scalar pi's YAML parser will accept, not just one the
    // regex above can pull out of the raw text.
    for (const line of (front[1] ?? "").split("\n")) {
      const kv = /^([A-Za-z][A-Za-z0-9_-]*):(.*)$/.exec(line.trim());
      if (!kv) continue;
      check(
        isYamlScalar(kv[2]?.trim() ?? ""),
        `${file}: ${kv[1]} is a YAML scalar`,
        "an unquoted `: ` fails the whole file to parse and the skill never loads — quote the value",
      );
    }
    check(
      guideText.includes(dir),
      `${file}: is named in ${GUIDE}`,
      "an unreferenced skill is invisible to the index table",
    );
  }

  // ------------------------------------------------------------- UI claims

  // The UI suites assert against the running app, so a selector whose class was
  // deleted does not fail — it passes forever on an empty result set. That is a
  // docs-of-code problem as much as a test problem: the suite claims something the
  // app no longer does. The checker is its own script (it parses scripts, not
  // prose), run here so it lands in tier 1 and in CI's hygiene job.
  {
    const claimsScript = join(ROOT, "scripts", "check-ui-claims.ts");
    if (existsSync(claimsScript)) {
      const run = Bun.spawnSync([process.execPath, "scripts/check-ui-claims.ts"], { cwd: ROOT });
      // `spawnSync` gives bytes, not text: `run.stdoutText` is undefined here (that
      // helper belongs to the async subprocess), and reading it once printed
      // `undefinedundefined` as the "reason" for every failure this sub-check
      // reported — a red gate with no lead in it.
      const decode = (bytes: ArrayBuffer | ArrayBufferView | null): string =>
        bytes === null ? "" : new TextDecoder().decode(bytes);
      const out = `${decode(run.stdout)}${decode(run.stderr)}`.trim();
      check(
        run.exitCode === 0,
        "the UI suites and the UI skills cite selectors/tokens that exist",
        out.split("\n").slice(-14).join("\n      "),
      );
      for (const line of out.split("\n")) {
        if (line.trim().startsWith("!")) console.log(`  ${line.trim()}`);
      }
    } else {
      check(false, "scripts/check-ui-claims.ts exists", "the UI-claim gate lost its script");
    }
  }

  // --------------------------------------------------------------------- report

  if (existsSync(join(ROOT, GUIDE))) {
    const size = Buffer.byteLength(guideText);
    notes.push(
      `${GUIDE}: ${(size / 1024).toFixed(1)} KB of ~${(size / 4 / 1024).toFixed(1)}k tokens, ` +
        `budget ${(SIZE_BUDGET_BYTES / 1024).toFixed(0)} KB; ${skillDirs.length} skills in .agents/skills/`,
    );
  }

  if (process.argv.includes("--print-size")) {
    for (const note of notes) console.log(note);
  }

  if (failures.length > 0) {
    console.log(`\n✗ check-docs found ${failures.length} problem(s):`);
    for (const failure of failures) console.log(`  - ${failure}`);
    process.exit(1);
  }

  console.log(`✓ docs check green — ${notes.join("; ")}`);
}

if (import.meta.main) main();
