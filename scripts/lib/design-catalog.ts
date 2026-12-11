/**
 * The part of the catalog generator that is worth testing without a browser: reading
 * `web/src/tokens.css` and deciding which scale each token belongs to.
 *
 * `scripts/design-catalog.ts` renders what this returns; `tests/design-catalog.test.ts`
 * holds the catalog to it, so a token nobody grouped is a failing test rather than a token
 * the catalog never shows. The groups are the ones `web/design-system/README.md` prints.
 */

export type Group = "colour" | "type" | "spacing" | "density" | "radius" | "elevation";

/** First match wins, and a token that matches none is an error — that decision is the point. */
const GROUP_OF: [RegExp, Group][] = [
  [
    /^--(bg|surface|surface-2|border|text|muted|accent|agent|ok|warn|bad|on-accent|on-image|on-image-dim|on-image-bg)$/,
    "colour",
  ],
  [
    /^--(text-(2xs|xs|sm|row|md|ui|body|title|input)|leading|glyph|glyph-lg|font-sans|font-mono)$/,
    "type",
  ],
  [/^--space-/, "spacing"],
  [
    /^--(control-h|control-font|menu-row-h|topbar-h|bar-h|rail-w|rail-w-collapsed|rail-row|avatar-face|drawer-w|pad-row-y|pad-row-x|bubble-y|bubble-x|entry-gap|disabled)$/,
    "density",
  ],
  [/^--radius/, "radius"],
  [/^--(shadow-pop|shadow-sheet|shadow-drawer|ring|scrim|scrim-strong|inset-shade)$/, "elevation"],
];

export interface Token {
  name: string;
  /** The value the `:root` rule gives it, verbatim from the file. */
  value: string;
  /** The comment the file carries beside it, squeezed onto one line. */
  note: string;
  /** The value the touch rules give back, when they override it. */
  touch?: string;
  group: Group;
}

/** A block comment squeezed onto one line and cut at its first sentence. */
export function oneLine(comment: string): string {
  const cleaned = comment
    .replace(/\/\*|\*\//g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s*]+|[\s*]+$/g, "")
    .trim();
  const sentence = cleaned.split(/(?<=[a-z])\. /)[0] ?? cleaned;
  return sentence.length > 130 ? `${sentence.slice(0, 127)}…` : sentence;
}

/**
 * Every `--name: value;` in the file, in file order, each with the comment above it and —
 * when a `@media` rule overrides it for touch — that value too.
 *
 * Depth is tracked rather than guessed from indentation, because the file nests `:root`
 * inside the media block it overrides from, and a token defined there is the *same* token
 * with a fingertip value, not a second one.
 */
export function parseTokens(css: string): Token[] {
  const out: Token[] = [];
  const byName = new Map<string, Token>();
  let comment = "";
  let open = "";
  let depth = 0;
  let mediaDepth = 0;
  for (const raw of css.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("@media")) mediaDepth = depth + 1;
    if (line.startsWith("/*")) open = `${open} ${line}`;
    if (open !== "") {
      if (line.includes("*/")) {
        comment = oneLine(`${open} ${line.slice(0, line.indexOf("*/"))}`);
        open = "";
      } else if (line !== "") {
        open = `${open} ${line}`;
        continue;
      } else {
        continue;
      }
    }
    depth += (raw.match(/\{/g) ?? []).length - (raw.match(/\}/g) ?? []).length;
    if (mediaDepth && depth < mediaDepth) mediaDepth = 0;
    const decl = /^(-{2}[\w-]+)\s*:\s*([^;]+);/.exec(line);
    if (!decl || depth === 0) continue;
    const name = decl[1]!.replace(/^--/, "");
    const value = decl[2]!.trim();
    const rule = GROUP_OF.find(([re]) => re.test(`--${name}`));
    if (!rule) {
      throw new Error(
        `--${name} is defined in tokens.css but belongs to no group in scripts/lib/design-catalog.ts. ` +
          "Say which scale it is on (colour, type, spacing, density, radius, elevation) — " +
          "that decision is what the catalog's grouping means.",
      );
    }
    const existing = byName.get(name);
    if (existing) {
      if (mediaDepth) existing.touch = value;
      continue;
    }
    const token: Token = { name, value, note: comment, group: rule[1] };
    if (mediaDepth) token.touch = value;
    byName.set(name, token);
    out.push(token);
    comment = "";
  }
  return out;
}

/** Every name the file defines, in file order. */
export function tokenNames(css: string): string[] {
  return parseTokens(css).map((token) => token.name);
}
