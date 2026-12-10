/**
 * How much of the UI still hand-picks what `web/src/tokens.css` names: raw colours,
 * font families, font sizes and spacing outside the tokens file, per surface.
 *
 * A gate for a migrated surface and a report for the rest. It prints the totals and
 * the worst offenders, and it fails the flow on two things whatever the totals are: a
 * `var(--…)` nothing defines (an invalid custom property silently drops the
 * declaration that used it), and any raw value in a surface named with `--surface
 * --strict` — which is how a migrated surface stays migrated. The playbook's
 * `flow-check tokens` gains the flag for a surface once its migration lands
 * (web/design-system/README.md, "Migration"). A value declared in `css-scan.ts` is a
 * decision, not debt, and is counted apart.
 *
 * Usage: bun scripts/check-tokens.ts [--surface settings,conversation] [--strict] [--top 5]
 */

import { resolve } from "node:path";
import {
  CATEGORIES,
  type Hit,
  SURFACES,
  type Surface,
  scanWeb,
  splitDeclared,
  tally,
  undefinedTokens,
  webSourceFiles,
} from "./lib/css-scan.ts";

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const argv = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(name);
  const value = at >= 0 ? argv[at + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
};

const named = (option("--surface") ?? "").split(",").filter(Boolean) as Surface[];
const unknown = named.filter((s) => !SURFACES.includes(s));
if (unknown.length) {
  console.error(`✗ unknown surface ${unknown.join(", ")}: one of ${SURFACES.join(", ")}`);
  process.exit(2);
}
const strict = argv.includes("--strict");
if (strict && !named.length) {
  console.error("✗ --strict needs --surface: only a migrated surface can be held to zero");
  process.exit(2);
}
const top = Number(option("--top") ?? 3);

// Shadows and radii are reported by the audit, not counted here: most of them are
// one-of-a-kind on purpose (a focus ring, the send button's bevel) until the
// migration names them.
const counted = new Set(["colour", "font-family", "font-size", "spacing"]);
const all = scanWeb(ROOT).filter((h) => counted.has(h.category));
// A declared exception is a decision written down in `css-scan.ts`, not debt: this is
// what lets a migrated surface read as zero without pretending the hairlines away.
const { debt, declared } = splitDeclared(all);
const hits = debt;
const surfaces = named.length ? named : SURFACES;

// An undefined custom property silently drops the declaration that used it, so it
// fails the flow whatever the migration's totals look like.
const undefinedUses = undefinedTokens(webSourceFiles(ROOT, { includeTokens: true }));
if (undefinedUses.length) {
  console.error("✗ an undefined custom property — the rule using it paints nothing:");
  for (const use of undefinedUses.slice(0, 12))
    console.error(`   var(${use.name})  ${use.file}:${use.line}`);
  if (undefinedUses.length > 12) console.error(`   … ${undefinedUses.length - 12} more`);
}

let failing = 0;
console.log("raw values outside web/src/tokens.css (colour · font · size · spacing)\n");
for (const surface of surfaces) {
  const mine = hits.filter((h) => h.surface === surface);
  const by = (c: string) => mine.filter((h) => h.category === c).length;
  console.log(
    `${surface.padEnd(13)} ${String(mine.length).padStart(4)}   ` +
      CATEGORIES.filter((c) => counted.has(c))
        .map((c) => `${c} ${by(c)}`)
        .join(" · "),
  );
  for (const [value, group] of tally(mine).slice(0, top))
    console.log(
      `${"".padEnd(20)}${String(group.length).padStart(3)} × ${value}  e.g. ${where(group)}`,
    );
  if (strict) failing += mine.length;
}
const total = hits.filter((h) => surfaces.includes(h.surface)).length;
const declaredTotal = declared.filter((h) => surfaces.includes(h.surface)).length;
console.log(
  `\ntotal ${total} to migrate` +
    (declaredTotal
      ? `, ${declaredTotal} declared exceptions (bun scripts/design-audit.ts prints each with its reason)`
      : "") +
    ". Tokens: web/src/tokens.css · catalog: web/design-system/catalog.html",
);

function where(group: Hit[]): string {
  const h = group[0] as Hit;
  return `${h.file}:${h.line} (${h.selector.slice(0, 40)})`;
}

if (undefinedUses.length || (strict && failing)) {
  if (strict && failing)
    console.error(
      `✗ ${failing} raw values in ${named.join(", ")}: use the tokens (bun scripts/design-audit.ts --surface …)`,
    );
  process.exit(1);
}
