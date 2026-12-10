/**
 * How much of the UI still hand-picks what `web/src/tokens.css` names: raw colours,
 * font families, font sizes and spacing outside the tokens file, per surface.
 *
 * A REPORT for now: it prints the totals and the worst offenders and exits 0,
 * because the stylesheet predates the type and spacing scales and is full of raw
 * px until the migration (web/design-system/README.md, "Migration") moves each
 * surface onto them. The totals are the migration's progress bar. `--strict`
 * exits 1 on any raw value in the surfaces named with `--surface`, which is how a
 * migrated surface stays migrated: the playbook's `flow-check tokens` gains the
 * flag for it once its migration lands.
 *
 * Usage: bun scripts/check-tokens.ts [--surface settings,conversation] [--strict] [--top 5]
 */

import { resolve } from "node:path";
import { CATEGORIES, type Hit, SURFACES, type Surface, scanWeb, tally } from "./lib/css-scan.ts";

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
const hits = scanWeb(ROOT).filter((h) => counted.has(h.category));
const surfaces = named.length ? named : SURFACES;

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
console.log(
  `\ntotal ${total}. Tokens: web/src/tokens.css · catalog: web/design-system/catalog.html`,
);

function where(group: Hit[]): string {
  const h = group[0] as Hit;
  return `${h.file}:${h.line} (${h.selector.slice(0, 40)})`;
}

if (strict && failing) {
  console.error(
    `✗ ${failing} raw values in ${named.join(", ")}: use the tokens (bun scripts/design-audit.ts --surface …)`,
  );
  process.exit(1);
}
