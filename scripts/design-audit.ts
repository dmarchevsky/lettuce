/**
 * What the UI hand-picks today, by category and surface: the evidence behind the
 * scales in `web/src/tokens.css` and the table in `web/design-system/README.md`.
 *
 * Report only. It reads `web/src` (the stylesheets and TSX inline styles, via
 * `scripts/lib/css-scan.ts`) and prints, for each category, every raw value with
 * its count, how the count splits across surfaces, and where it first appears.
 * Re-run it before proposing a new token: a token is a cluster this report shows,
 * not a value someone liked.
 *
 * Usage: bun scripts/design-audit.ts [--category font-size] [--surface settings] [--md] [--tokens]
 *        bun scripts/design-audit.ts --coverage [--surface workspace]
 *   --md        a markdown table per category (what the README carries)
 *   --tokens    count web/src/tokens.css too (by default its definitions are the system, not raw use)
 *   --coverage  which classes web/src/styles.css styles that web/design-system/catalog.html never
 *               shows, per surface: where the catalog is still silent. Many are states and
 *               modifiers (`.streaming`, `.paused`) a static page can only show when written in.
 */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  CATEGORIES,
  type Category,
  declaredReason,
  type Hit,
  markupClasses,
  SURFACES,
  type Surface,
  scanWeb,
  splitDeclared,
  stylesheetClasses,
  tally,
} from "./lib/css-scan.ts";

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(name);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(name);
  const value = at >= 0 ? argv[at + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
};

const onlyCategory = option("--category") as Category | undefined;
const onlySurface = option("--surface") as Surface | undefined;
if (onlyCategory && !CATEGORIES.includes(onlyCategory)) {
  console.error(`✗ --category wants one of ${CATEGORIES.join(", ")}`);
  process.exit(2);
}
if (onlySurface && !SURFACES.includes(onlySurface)) {
  console.error(`✗ --surface wants one of ${SURFACES.join(", ")}`);
  process.exit(2);
}

if (flag("--coverage")) {
  const styled = stylesheetClasses(readFileSync(join(ROOT, "web/src/styles.css"), "utf8"));
  const shown = markupClasses(readFileSync(join(ROOT, "web/design-system/catalog.html"), "utf8"));
  let total = 0;
  let covered = 0;
  for (const surface of SURFACES) {
    if (onlySurface && surface !== onlySurface) continue;
    const names = [...styled].filter(([, s]) => s === surface).map(([name]) => name);
    const missing = names.filter((name) => !shown.has(name)).sort();
    total += names.length;
    covered += names.length - missing.length;
    console.log(`\n${surface}: ${names.length - missing.length} of ${names.length} classes shown`);
    if (missing.length) console.log(`  not shown: ${missing.join(" ")}`);
  }
  console.log(`\ncatalog shows ${covered} of ${total} styled classes`);
  process.exit(0);
}

const hits = scanWeb(ROOT, { includeTokens: flag("--tokens") }).filter(
  (h) =>
    (!onlyCategory || h.category === onlyCategory) && (!onlySurface || h.surface === onlySurface),
);

const split = (group: Hit[]) =>
  SURFACES.map((s) => [s, group.filter((h) => h.surface === s).length] as const)
    .filter(([, n]) => n)
    .map(([s, n]) => `${s} ${n}`)
    .join(", ");
const where = (group: Hit[]) =>
  group
    .slice(0, 3)
    .map((h) => `${h.file}:${h.line}`)
    .join(", ");

for (const category of CATEGORIES) {
  if (onlyCategory && category !== onlyCategory) continue;
  const rows = tally(hits.filter((h) => h.category === category));
  if (!rows.length) {
    // "nothing hand-picked in this category" is the answer a flow wants to grep for, so a
    // named category says it out loud instead of printing nothing at all.
    if (onlyCategory)
      console.log(`
${category}: 0 distinct, 0 uses`);
    continue;
  }
  const total = rows.reduce((n, [, g]) => n + g.length, 0);
  if (flag("--md")) {
    console.log(`\n**${category}** (${rows.length} distinct, ${total} uses)\n`);
    console.log("| value | uses | surfaces |\n|---|---|---|");
    for (const [value, group] of rows)
      console.log(`| \`${value}\` | ${group.length} | ${split(group)} |`);
  } else {
    console.log(`\n${category}: ${rows.length} distinct, ${total} uses`);
    for (const [value, group] of rows)
      console.log(
        `  ${String(group.length).padStart(4)}  ${value.padEnd(28)} ${split(group).padEnd(48)} ${where(group)}`,
      );
  }
}

/**
 * The other half of an honest total: values the system keeps on purpose, each with the
 * reason that makes it a decision rather than debt. `check-tokens --strict` counts
 * these apart, so a migrated surface reads zero without the hairlines being pretend.
 */
const declared = splitDeclared(hits).declared;
if (declared.length) {
  const rows = new Map<string, { category: Category; value: string; why: string; group: Hit[] }>();
  for (const h of declared) {
    const key = `${h.category}:${h.value}`;
    const row = rows.get(key) ?? {
      category: h.category,
      value: h.value,
      why: declaredReason(h) ?? "",
      group: [],
    };
    row.group.push(h);
    rows.set(key, row);
  }
  const ordered = [...rows.values()].sort((a, b) => b.group.length - a.group.length);
  console.log(`\ndeclared exceptions: ${declared.length} uses the system keeps on purpose\n`);
  for (const row of ordered) {
    const line = `${String(row.group.length).padStart(4)}  ${row.category} ${row.value.padEnd(24)} ${row.why}`;
    console.log(
      flag("--md")
        ? `- \`${row.value}\` (${row.category}) ×${row.group.length} — ${row.why}`
        : line,
    );
  }
}
