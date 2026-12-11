/**
 * The one reader of "which raw values does the UI still hand-pick", shared by
 * `scripts/design-audit.ts` (the evidence behind `web/src/tokens.css`) and
 * `scripts/check-tokens.ts` (the running total the migration works down).
 *
 * It is a counter, not a CSS parser: comments go, then every innermost
 * `selector { declarations }` block is read. That is enough for a stylesheet with
 * no nesting beyond `@media`, and an `@media` wrapper is skipped by construction
 * (its `{` is followed by a rule, not declarations). A value that goes through
 * `var(--…)` is the system working and is never counted.
 *
 * Surfaces come from the rule's first class: the same family names the
 * stylesheet's own sections use. A rule the map does not know is `other`, which is
 * the honest answer and stays visible in every report.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export type Category = "colour" | "font-size" | "font-family" | "spacing" | "radius" | "shadow";
export type Surface = "conversation" | "settings" | "workspace" | "shared" | "navigation" | "other";

export interface Hit {
  category: Category;
  /** Normalized: lower-case, single spaces, `#abc` widened to `#aabbcc`. */
  value: string;
  surface: Surface;
  file: string;
  line: number;
  selector: string;
}

/**
 * First-class family → surface. "shared" is the control kit both surfaces are
 * built from (a `.button` in a Settings section and in a question card is one
 * control), so it is its own bucket rather than double-counted.
 */
const SURFACE_FAMILIES: Record<Exclude<Surface, "other">, string[]> = {
  conversation: [
    // the remote-Pi run card, the channel-send card and the working line all sit in the transcript
    "pi",
    "chan",
    "wl",
    "history",
    "entry",
    "composer",
    "tool",
    "md",
    "msg",
    "working",
    "steps",
    "question",
    "bubble",
    "user",
    "role",
    "queued",
    "attach",
    "delivery",
    "ctx",
    "conversation",
    "conversations",
    "messages",
    "message",
    "subagent",
    "activity",
    "limit",
    "notice",
    "approval",
    "run",
    "narration",
    "reasoning",
    "image",
    "drawer",
    "sidebar",
    "grow",
    "send",
    "stop",
    "transcript",
    "copy",
    "convo",
    "steer",
    "resume",
    "jump",
    "queue",
    "suggestions",
    "deny",
    "lightbox",
    "code",
    "model",
    "panel",
  ],
  settings: [
    "settings",
    "section",
    "kv",
    "codex",
    "claude",
    "skill",
    "skills",
    "mcp",
    "provider",
    "providers",
    "update",
    "endpoint",
    "secret",
    "secrets",
    "google",
    "access",
    "signin",
    "about",
    "notifications",
    "web",
    "images",
    "telegram",
    "reflection",
    "prov",
  ],
  // The other panes: Files (and its git sheets), Tasks, Runs and the Agent pane's memory and tools.
  workspace: [
    "file",
    "files",
    "git",
    "diff",
    "task",
    "tasks",
    "memory",
    "mg",
    "filters",
    "path",
    "sort",
    "match",
    "scope",
  ],
  shared: [
    "button",
    "field",
    "chip",
    "link",
    "pill",
    "tag",
    "warn",
    "warning",
    "bad",
    "ok",
    "flat",
    "ghost",
    "list",
    "row",
    "sel",
    "picker",
    "icon",
    "sheet",
    "menu",
    "muted",
    "small",
    "pad",
    "mono",
    "danger",
    "inline",
    "compact",
    "status",
    "spinner",
    "empty",
    "fill",
    "on",
    "active",
    "toast",
    "badge",
  ],
  navigation: [
    "where",
    "shell",
    "title",
    "col",
    "tab",
    "rail",
    "switcher",
    "topbar",
    "bottombar",
    "hdr",
    "pane",
    "avatar",
    "nav",
    "app",
    "agent",
    "bar",
  ],
};

const FAMILY_TO_SURFACE = new Map<string, Surface>(
  (Object.entries(SURFACE_FAMILIES) as [Surface, string[]][]).flatMap(([surface, families]) =>
    families.map((family) => [family, surface] as [string, Surface]),
  ),
);

/** The surface a selector belongs to: its first class's family (`.composer-send` → composer). */
export function surfaceOf(selector: string): Surface {
  for (const match of selector.matchAll(/\.([a-z][a-z0-9_]*)/gi)) {
    const family = (match[1] as string).toLowerCase();
    const surface = FAMILY_TO_SURFACE.get(family);
    if (surface) return surface;
  }
  return "other";
}

const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\([^)]*\)/gi;
const PX = /(?<![\w.-])-?\d*\.?\d+px\b/g;

/** `#ABC` → `#aabbcc`, `rgba(0, 0,0,.5)` → `rgba(0,0,0,0.5)`: one spelling per value, so counts merge. */
export function normalizeValue(raw: string): string {
  const v = raw.trim().toLowerCase().replace(/\s+/g, " ");
  const short = v.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  if (/^(?:rgba?|hsla?)\(/.test(v))
    return v
      .replace(/\s*,\s*/g, ",")
      .replace(/\s+/g, " ")
      .replace(/(?<=[,( ])\.(\d)/g, "0.$1");
  return v;
}

const SPACING_PROPS =
  /^(?:padding|margin|gap|row-gap|column-gap)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?$/;

/**
 * `var(--name, fallback)` paints the fallback when the name is missing, so the fallback is
 * a hand-picked value like any other: unwrapped, `var(--pad, 13px)` is a 13px with a
 * token-shaped excuse. Nested `var()` inside a fallback stays a `var()`, which is the
 * system and is not counted.
 */
function unwrapFallbacks(value: string): string {
  let out = value;
  for (let guard = 0; guard < 6; guard++) {
    const next = out.replace(/var\(\s*--[a-z0-9_-]+\s*,\s*([^()]*(?:\([^()]*\)[^()]*)*)\)/gi, "$1");
    if (next === out) break;
    out = next;
  }
  return out;
}

/** The raw values one declaration hand-picks. `var(--…)` and `calc()` built from tokens are the system. */
export function declarationHits(
  prop: string,
  rawValue: string,
): { category: Category; value: string }[] {
  const p = prop.trim().toLowerCase();
  if (p.startsWith("--")) return []; // a token's own definition is not a raw use
  const v = unwrapFallbacks(rawValue.replace(/!important/i, "").trim());
  const out: { category: Category; value: string }[] = [];
  if (p === "font-family") {
    if (!/^(?:var\(|inherit\b|initial\b|unset\b)/i.test(v))
      out.push({ category: "font-family", value: normalizeValue(v) });
    return out;
  }
  if (p === "font-size") {
    if (/^-?\d*\.?\d+(?:px|rem|em)$/i.test(v))
      out.push({ category: "font-size", value: normalizeValue(v) });
    return out;
  }
  if (p === "box-shadow" || p === "text-shadow") {
    if (!/^(?:none|var\(|inherit\b)/i.test(v))
      out.push({ category: "shadow", value: normalizeValue(v) });
    return out;
  }
  if (p === "border-radius" || /^border-(?:top|bottom)-(?:left|right)-radius$/.test(p)) {
    for (const m of v.matchAll(PX))
      if (!/^-?0?\.?0+px$/.test(m[0])) out.push({ category: "radius", value: m[0] });
    return out;
  }
  if (SPACING_PROPS.test(p)) {
    // a token inside calc() is the system; only the literal px around it are raw
    for (const m of v.replace(/var\([^)]*\)/g, "").matchAll(PX))
      if (!/^-?0?\.?0+px$/.test(m[0]))
        out.push({ category: "spacing", value: m[0].replace(/^-/, "") });
  }
  for (const m of v.replace(/var\([^)]*\)/g, "").matchAll(COLOUR))
    out.push({ category: "colour", value: normalizeValue(m[0]) });
  return out;
}

/** Every raw value in one stylesheet's text. Line numbers are the declaration's. */
export function scanCss(text: string, file: string): Hit[] {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const hits: Hit[] = [];
  for (const block of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (block[1] as string).trim().replace(/\s+/g, " ");
    if (selector.startsWith("@") || /^(?:from|to|\d+%)/.test(selector)) continue;
    const surface = surfaceOf(selector);
    let at = (block.index ?? 0) + (block[1] as string).length + 1;
    for (const decl of (block[2] as string).split(";")) {
      const colon = decl.indexOf(":");
      if (colon > 0) {
        const line = clean.slice(0, at + decl.search(/\S|$/)).split("\n").length;
        for (const hit of declarationHits(decl.slice(0, colon), decl.slice(colon + 1)))
          hits.push({ ...hit, surface, file, line, selector });
      }
      at += decl.length + 1;
    }
  }
  return hits;
}

/** React `style={{ … }}` literals: `fontSize: 12`, `color: "#fff"`, `padding: 8`. Inline styles have no selector. */
export function scanTsx(text: string, file: string): Hit[] {
  const hits: Hit[] = [];
  for (const m of text.matchAll(/style=\{\{([\s\S]*?)\}\}/g)) {
    const line = text.slice(0, m.index).split("\n").length;
    for (const pair of (m[1] as string).matchAll(
      /([a-zA-Z]+)\s*:\s*("[^"]*"|'[^']*'|`[^`]*`|-?\d*\.?\d+)/g,
    )) {
      const prop = (pair[1] as string).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
      const raw = (pair[2] as string).replace(/^["'`]|["'`]$/g, "");
      // a bare number is px in React for every length property
      const value =
        /^-?\d*\.?\d+$/.test(raw) && prop !== "opacity" && prop !== "z-index" && prop !== "flex"
          ? `${raw}px`
          : raw;
      for (const hit of declarationHits(prop, value))
        hits.push({ ...hit, surface: "other", file, line, selector: "style={{…}}" });
    }
  }
  return hits;
}

function walk(dir: string, keep: (name: string) => boolean, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith("."))
      continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, keep, out);
    else if (keep(entry.name)) out.push(path);
  }
  return out;
}

/** The raw values across `web/src`: every stylesheet but the tokens file, and every TSX inline style. */
export function scanWeb(root: string, opts: { includeTokens?: boolean } = {}): Hit[] {
  const src = join(root, "web", "src");
  const hits: Hit[] = [];
  for (const path of walk(src, (n) => n.endsWith(".css"))) {
    if (!opts.includeTokens && path.endsWith(join("web", "src", "tokens.css"))) continue;
    hits.push(...scanCss(readFileSync(path, "utf-8"), relative(root, path)));
  }
  for (const path of walk(src, (n) => n.endsWith(".tsx") && !n.includes(".test.")))
    hits.push(...scanTsx(readFileSync(path, "utf-8"), relative(root, path)));
  return hits;
}

/**
 * A value the system keeps on purpose, with the reason the audit prints beside it.
 *
 * This is what lets `check-tokens --strict` mean *zero* rather than *nothing
 * anybody bothered to migrate*: a hairline and a 5px optical nudge are decisions,
 * and a report that counts them as debt is a report nobody can finish. The rule is
 * that a decision is written down here, once, with its reason — never that it is
 * allowed silently. An unlisted off-scale value is raw and fails the gate.
 */
export interface DeclaredUse {
  values: string[];
  why: string;
}

export const DECLARED_EXCEPTIONS: Partial<Record<Category, DeclaredUse[]>> = {
  spacing: [
    { values: ["1px"], why: "a hairline's own weight, not spacing rhythm" },
    {
      values: ["3px", "5px", "7px", "9px", "11px"],
      why: "an optical nudge chosen against the 2px scale",
    },
    {
      // The README's line: 18px and up are layout sizes, not the spacing scale.
      // 24px is on the scale (`--space-6`), so it is not listed here.
      values: ["18px", "20px", "26px", "32px", "34px", "52px", "74px", "880px"],
      why: "a layout size, not the spacing scale",
    },
  ],
  "font-size": [
    {
      values: ["1em", "1.05em", "1.1em", "0.9em", "0.85rem", "0.9rem"],
      why: "relative to the markdown it sits in, on purpose",
    },
  ],
  shadow: [
    {
      values: [
        "0 2px 5px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.18)",
        "0 4px 10px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.18)",
      ],
      why: "the send button's bevel: its own elevation, named in the stylesheet",
    },
    {
      values: ["0 0 0 4px color-mix(in srgb, var(--ok) 22%, transparent)"],
      why: "the `.link-dot.ok` halo: a status ring, not elevation",
    },
    {
      values: ["0 4px 14px rgba(0,0,0,0.4)", "0 10px 30px rgba(0,0,0,0.5)"],
      why: "its own elevation; folding it into `--shadow-pop` changes pixels and waits for a visible flow",
    },
    {
      values: [
        "inset 0 0 0 1px color-mix(in srgb, var(--bad) 45%, transparent)",
        "inset 0 0 0 1px var(--border)",
        "inset 0 2px 0 var(--accent)",
        "inset 3px 0 0 var(--accent)",
      ],
      why: "an inset rule that paints a border or an accent bar, not depth",
    },
  ],
};

const DECLARED_BY_VALUE = new Map<string, string>(
  (["colour", "font-family", "font-size", "spacing", "radius", "shadow"] as Category[]).flatMap(
    (category) =>
      (DECLARED_EXCEPTIONS[category] ?? []).flatMap((use) =>
        use.values.map((value) => [`${category}:${value}`, use.why] as [string, string]),
      ),
  ),
);

/** Why a counted value is a decision rather than debt — or null, so it is debt. */
export function declaredReason(hit: Hit): string | null {
  return DECLARED_BY_VALUE.get(`${hit.category}:${hit.value}`) ?? null;
}

/** The values `check-tokens` counts: raw debt only, declared exceptions apart. */
export function splitDeclared(hits: Hit[]): { debt: Hit[]; declared: Hit[] } {
  const debt: Hit[] = [];
  const declared: Hit[] = [];
  for (const hit of hits) (declaredReason(hit) ? declared : debt).push(hit);
  return { debt, declared };
}

/**
 * Every `var(--…)` a stylesheet or component reads that nothing defines, and that
 * carries no fallback. An invalid custom property silently drops the declaration
 * that used it — which is how a delete button lost its background and nobody
 * noticed. A use with a fallback (`var(--x, 4px)`) is honest about its own default.
 */
export function undefinedTokens(
  files: { file: string; text: string }[],
): { name: string; file: string; line: number }[] {
  const defined = new Set<string>();
  for (const f of files)
    for (const m of f.text.matchAll(/(--[a-z0-9_-]+)\s*:/gi)) defined.add(m[1] as string);
  const missing: { name: string; file: string; line: number }[] = [];
  for (const f of files) {
    // A comment that names a token is prose about it, not a use of it.
    const text = f.text
      .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "))
      .replace(/^\s*\/\/.*$/gm, " ");
    for (const m of text.matchAll(/var\(\s*(--[a-z0-9_-]+)\s*(,|\))/gi)) {
      const name = m[1] as string;
      if (defined.has(name)) continue;
      // `,` means a fallback followed: the rule said what it would do anyway. A name set
      // only at runtime is legitimate (`--d` on a memory row's style) and only ever reaches
      // this path with a fallback, so the fallback keeps its exemption — the value inside
      // it is counted as a raw value by `declarationHits` instead.
      if (m[2] === ",") continue;
      missing.push({ name, file: f.file, line: text.slice(0, m.index).split("\n").length });
    }
  }
  return missing;
}

/** The files the scanners read: every stylesheet and every non-test component. */
export function webSourceFiles(
  root: string,
  opts: { includeTokens?: boolean } = {},
): { file: string; text: string }[] {
  const src = join(root, "web", "src");
  const out: { file: string; text: string }[] = [];
  for (const path of walk(src, (n) => n.endsWith(".css"))) {
    if (!opts.includeTokens && path.endsWith(join("web", "src", "tokens.css"))) continue;
    out.push({ file: relative(root, path), text: readFileSync(path, "utf-8") });
  }
  for (const path of walk(src, (n) => n.endsWith(".tsx") && !n.includes(".test.")))
    out.push({ file: relative(root, path), text: readFileSync(path, "utf-8") });
  return out;
}

/** value → hits, most used first. */
export function tally(hits: Hit[]): [string, Hit[]][] {
  const byValue = new Map<string, Hit[]>();
  for (const hit of hits) byValue.set(hit.value, [...(byValue.get(hit.value) ?? []), hit]);
  return [...byValue.entries()].sort(
    (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
  );
}

/**
 * Every class a stylesheet styles, with the surface its family belongs to. Selectors
 * only: comments and declaration bodies go first, so a `url(a.png)` or a `.5em` in a
 * value is never read as a class.
 */
export function stylesheetClasses(css: string): Map<string, Surface> {
  const selectors = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{[^{}]*\}/g, "{}");
  const classes = new Map<string, Surface>();
  for (const match of selectors.matchAll(/\.([a-z][\w-]*)/gi)) {
    const name = match[1] as string;
    if (!classes.has(name)) classes.set(name, surfaceOf(`.${name}`));
  }
  return classes;
}

/** Every class a page's markup uses (`class="a b"`). */
export function markupClasses(html: string): Set<string> {
  const used = new Set<string>();
  for (const match of html.matchAll(/\bclass="([^"]*)"/g))
    for (const name of (match[1] as string).split(/\s+/)) if (name) used.add(name);
  return used;
}

export const CATEGORIES: Category[] = [
  "colour",
  "font-size",
  "font-family",
  "spacing",
  "radius",
  "shadow",
];
export const SURFACES: Surface[] = [
  "conversation",
  "settings",
  "workspace",
  "shared",
  "navigation",
  "other",
];
