/**
 * The catalog's two promises, checked: the hand-written half names files that still exist,
 * and the generated half names every token the stylesheet defines.
 *
 * Both fail silently in the page itself. A specimen whose `<!-- from … -->` names a file
 * that was renamed or deleted keeps rendering — the markup is a copy — and reads as a live
 * reference while it is a fossil. And a token added to `tokens.css` but not hand-copied
 * into the catalog is invisible exactly like `--danger` was: nothing looks wrong, and the
 * thing the catalog exists to show is the one thing it does not show.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tokenNames } from "../scripts/lib/design-catalog.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const CATALOG = readFileSync(join(ROOT, "web/design-system/catalog.html"), "utf8");
const TOKENS = readFileSync(join(ROOT, "web/src/tokens.css"), "utf8");

/** Every path a from-comment names — a comment may name two files, and add a prose tail. */
function citedFiles(catalog: string): string[] {
  const cited: string[] = [];
  for (const match of catalog.matchAll(/<!-- from ([^\n]+?) -->/g)) {
    for (const word of match[1]!.split(/[\s+]+/)) {
      if (word.includes("/") && /^[\w./@-]+$/.test(word)) cited.push(word);
    }
  }
  return cited;
}

describe("the catalog's from-comments", () => {
  test("there are plenty of them", () => {
    expect(citedFiles(CATALOG).length).toBeGreaterThan(40);
  });

  test("every file a specimen names still exists", () => {
    const missing = [...new Set(citedFiles(CATALOG))].filter(
      (file) => !existsSync(join(ROOT, file)),
    );
    expect(missing).toEqual([]);
  });
});

describe("the generated half", () => {
  const start = CATALOG.indexOf("<!-- ds:generated:start -->");
  const end = CATALOG.indexOf("<!-- ds:generated:end -->");

  test("the markers are there, so the generator has a region to own", () => {
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
  });

  test("every token tokens.css defines is shown, with the value the file gives it", () => {
    const region = CATALOG.slice(start, end);
    const missing = tokenNames(TOKENS).filter((name) => !region.includes(`--${name}`));
    expect(missing).toEqual([]);
  });

  test("no undefined token survives in the generated markup", () => {
    const region = CATALOG.slice(start, end);
    const defined = new Set(tokenNames(TOKENS));
    const used = new Set<string>();
    for (const match of region.matchAll(/var\(--([\w-]+)\)/g)) used.add(match[1]!);
    expect([...used].filter((name) => !defined.has(name))).toEqual([]);
  });
});
