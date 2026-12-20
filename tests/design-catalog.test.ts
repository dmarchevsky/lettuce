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
import { markupClasses, stylesheetClasses, webSourceFiles } from "../scripts/lib/css-scan.ts";
import { parseTokens, tokenNames } from "../scripts/lib/design-catalog.ts";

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

  test("every token tokens.css defines is shown with the value the file gives it", () => {
    // The table copies the value out of `tokens.css`, so the copy is the thing to check:
    // a token whose row still prints an old value is the catalog lying about a scale, and
    // a test that only greps the name would stay green forever.
    const region = CATALOG.slice(start, end);
    const wrong: string[] = [];
    for (const token of parseTokens(TOKENS)) {
      const at = region.indexOf(`>--${token.name}<`);
      if (at < 0) {
        wrong.push(`${token.name}: not shown`);
        continue;
      }
      const row = region.slice(at, at + 400);
      if (!row.includes(token.value)) wrong.push(`${token.name}: row does not read ${token.value}`);
      if (token.touch && !row.includes(token.touch))
        wrong.push(`${token.name}: the touch override ${token.touch} is not shown`);
    }
    expect(wrong).toEqual([]);
  });

  test("the catalog is the app the version says it is", () => {
    // One specimen, the About section, carries a fact that is not markup: the running
    // version, read from `VERSION` by the fixture. A release that forgets to re-run the
    // generator leaves the catalog describing the previous release, and nothing else
    // about it looks wrong.
    const version = readFileSync(join(ROOT, "VERSION"), "utf8").trim();
    expect(
      CATALOG,
      `the catalog still prints an older release than VERSION ${version} — regenerate it with: bun run design-catalog`,
    ).toContain(version);
  });

  test("no class survives in the catalog that no rule defines", () => {
    // The other direction of the same silence: a specimen that keeps a class the
    // stylesheet stopped defining renders unstyled, and looks like the app is
    // unstyled. `deny-reason` sat here after the rename that removed it.
    const styled = stylesheetClasses(readFileSync(join(ROOT, "web/src/styles.css"), "utf8"));
    // A class only a component writes is still a class the page can carry (`state-thinking`
    // is set from a status), so the components count as its definition.
    const components = webSourceFiles(ROOT)
      .map((f) => f.text)
      .join("\n");
    // A class assembled at runtime (`state-${snap.state}`, `mode-${permissionMode ?? "unknown"}`)
    // has no literal to grep for, so the prefix a template builds counts as its definition.
    const dynamic = [...components.matchAll(/([a-z][a-z0-9-]*)-\$\{/g)].map((m) => `${m[1]}-`);
    const shown = markupClasses(CATALOG);
    const own = new Set(
      [...CATALOG.matchAll(/\.([a-z][\w-]*)\s*[{,:]/g)].map((m) => m[1] as string),
    );
    const orphans = [...shown].filter(
      (name) =>
        !styled.has(name) &&
        !own.has(name) &&
        !name.startsWith("ds-") &&
        !dynamic.some((prefix) => name.startsWith(prefix)) &&
        // A class token in a component, not a substring of a longer name: renaming a rule
        // to `pi-card-saidth` must not look like the old `pi-card-said` still being used.
        !new RegExp(`[^\\w-]${name}[^\\w-]`).test(components),
    );
    expect(orphans).toEqual([]);
  });

  test("the catalog is one document, not a splice of two", () => {
    // A graft that pastes a specimen in twice, or half a specimen, leaves HTML a browser
    // forgives and a reader cannot trust — and every other check in this file walks straight
    // past it. Only the body: the head's <style> block is CSS, whose `>` combinators read as
    // tags, and all the specimen markup a bad splice damages lives under <body>.
    const html = CATALOG.slice(CATALOG.indexOf("<body"), CATALOG.lastIndexOf("</body>") + 7);
    const voids = new Set(["br", "img", "input", "meta", "link", "hr", "source", "path"]);
    const stack: string[] = [];
    for (const m of html.matchAll(/<\/?([a-zA-Z][\w-]*)([^>]*)>/g)) {
      const name = (m[1] ?? "").toLowerCase();
      if (!name || voids.has(name) || m[0].endsWith("/>")) continue;
      if (m[0][1] === "/") expect(stack.pop(), `</${name}> closes nothing`).toBe(name);
      else stack.push(name);
    }
    expect(stack, "unclosed elements in the catalog").toEqual([]);
    // Two specimens under one caption is one specimen pasted twice.
    const captions = [...html.matchAll(/<figcaption><strong>([^<]+)<\/strong>/g)].map((m) => m[1]);
    expect(
      captions.filter((c, i) => captions.indexOf(c) !== i),
      "duplicate specimens",
    ).toEqual([]);
  });
  test("no undefined token survives in the generated markup", () => {
    const region = CATALOG.slice(start, end);
    const defined = new Set(tokenNames(TOKENS));
    const used = new Set<string>();
    for (const match of region.matchAll(/var\(--([\w-]+)\)/g)) used.add(match[1]!);
    expect([...used].filter((name) => !defined.has(name))).toEqual([]);
  });
});
