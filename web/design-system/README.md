# The lettuce design system

lettuce already had a look: dark, square, two voices (`--accent` for you, `--agent` for the agent),
and a density that grows for a fingertip. This folder writes that look down, so new UI is built from
it instead of rediscovering it. It changes nothing on screen: the build's CSS has the same rules in
the same order, plus token definitions that no rule reads yet.

| What | Where |
|---|---|
| The values | [`web/src/tokens.css`](../src/tokens.css), imported first by `web/src/styles.css` |
| Every token and control, rendered | [`catalog.html`](catalog.html): open it in a browser, or render it (below) |
| The rules of the look | the `lettuce-ui-conventions` skill (faces, rails, drawer, Settings, chip boxes) |
| What is still hand-picked | `bun run check-tokens` (totals per surface), `bun run design-audit` (every value) |

## The playbook points here

`.dev-flow/project.md` names the system for dev-flow (0.118.0 or later):

- `designSystem = web/src/styles.css`: every `--ui` mockup links it (it carries the tokens through
  its import). Approve? refuses a mockup that links none of it, or whose own CSS sets a colour or a
  font family.
- `designCatalog = web/design-system/catalog.html`: the plan stage builds mockups from these controls,
  and a control the catalog lacks becomes a requirement of its own.
- `mockupWidths = 390, 1280`: every mockup screen at both widths. Render the 390 one with `--touch`.

## The tokens

**Colour, radius and density** were already tokens (41 of them, 631 `var(--…)` uses); they moved
into `tokens.css` unchanged. The touch values of the density tokens (`--control-h` 40px,
`--menu-row-h` 44px, the row and entry padding) now sit beside the desktop ones. Custom properties
cascade on `:root` alone, so the move changed no pixel; the touch *rules* stay at the end of
`styles.css`, after the rules they override.

**Type, spacing and elevation** are new, and every value is one the stylesheet already uses. They
come from `bun run design-audit`, clustered:

| Scale | Tokens | Folded in |
|---|---|---|
| Text | `--text-2xs` 10 · `--text-xs` 11 · `--text-sm` 12 · `--text-row` 12.5 · `--text-md` 13 · `--text-ui` 14 · `--text-body` 15 · `--text-title` 16 | 9.5px → 10 |
| Glyphs | `--glyph` 17 · `--glyph-lg` 20 | 21px → 20 |
| Faces | `--font-sans`, `--font-mono` (8 rules spelled the mono stack out), `--leading` 1.5 | |
| Spacing | `--space-0_5` 2 · `--space-1` 4 · `--space-1_5` 6 · `--space-2` 8 · `--space-2_5` 10 · `--space-3` 12 · `--space-3_5` 14 · `--space-4` 16 · `--space-6` 24 | |
| Elevation | `--shadow-pop` (menus, toasts, jump pill) · `--shadow-sheet` · `--shadow-drawer` · `--ring` (composite-field focus) | 0 4px 14px / 0 10px 30px → pop |
| Scrims | `--scrim` (sheets) · `--scrim-strong` (lightbox) · `--inset-shade` (code chips in copy) | |

Two steps are not round, on purpose: **12.5px** is the rail-row scale the conventions name, and
**16px** is the floor below which iOS Safari zooms a focused field. Glyph sizes are emoji and icons set
as text; they are not reading text and stay off the type scale.

## What the audit found

Raw values outside `tokens.css` (`bun run design-audit`, 2026-12-10):

| Category | Distinct | Uses | Note |
|---|---|---|---|
| colour | 6 | 7 | four become `--scrim*` / `--inset-shade`; `#fff` and `#e6e9f0` on the attachment-remove and lightbox-close buttons sit over a photo, not the theme |
| font-size | 17 | 136 | 12px (51), 13px (26), 14px (18) lead; five `em`/`rem` sizes in markdown and Pi files are relative on purpose or one-offs |
| font-family | 1 | 8 | the mono stack → `--font-mono` |
| spacing | 23 | 554 | the 2px steps 2–16 are 474 of them; 1/3/5/7/9px are optical nudges (60); 18–880px are layout sizes, not spacing |
| radius | 4 | 9 | `4px` ×5, `2px` ×2, `3px`, `10px`: exceptions to "square everywhere" that have no name yet |
| shadow | 13 | 14 | four become elevation tokens; the send button's bevel and the `.link-dot.ok` halo stay their own |

**A bug it surfaced:** `.avatar-lib-del` uses `var(--danger)`, which no rule defines, so its background
falls back to nothing (the same bug the failure toast had; see the comment on `.toast.bad`). It is
left alone here because this change moves no pixel; the fix is `var(--bad)`.

By surface, raw colour, font and spacing values (`bun run check-tokens`): conversation 256,
settings 106, shared controls 125, navigation 149, other panes 69. Surfaces are read from each rule's
first class (`scripts/lib/css-scan.ts`): `.entry`, `.composer`, `.tool`, `.md`, the drawer… are
the conversation; `.settings-*`, `.section-*` and the per-section classes are Settings; `.button`,
`.field`, `.tag`, `.menu-row`, `.sheet` are the shared controls both are built from.

## Migration

Not done here, so that this change could prove it moved nothing. One flow per surface, each moving
its raw sizes and spacing onto the tokens and deciding its one-offs:

1. **Shared controls**: `.button`, `.field`, `.tag`, `.menu-row`, `.sheet`, `.link`. First, because
   both surfaces are built from them.
2. **Settings**: the section rules, the pane bar, the section chips and the Settings rail cells.
3. **Conversation transcript**: `.entry`, `.bubble`, `.md`, the steps and tool rails, the question card.
4. **Composer and drawer**: `.composer*`, the working line, `.sidebar` and the conversation rows.
5. **Radius exceptions**: name each `4px` / `2px` / `3px` / `10px` radius or make it square.

When a surface reaches zero, the playbook's `flow-check tokens` gains
`--strict --surface <name>` for it, so it stays there.

## Rendering the catalog

```sh
bun scripts/mockup.ts web/design-system/catalog.html --width 1280 --height 8000 --out web/design-system/renders/catalog-1280.png
bun scripts/mockup.ts web/design-system/catalog.html --width 390 --height 8192 --touch --out web/design-system/renders/catalog-390.png
```

`--touch` matters: without it a 390px render is the phone *layout* at desktop *density*, with every
`(pointer: coarse)` rule switched off. `renders/` is ignored by git; the HTML is the catalog.

Phone-only and desktop-only specimens show only at their width, as in the app: the drawer, the main
rail, the Settings rail and the header band are desktop; the section chips, the phone header and the
bottom bar are phone. `:hover` and `:focus` cannot be forced in a static page, so those states are
left to `ui-check`.

## Keeping it true

- The catalog's markup was captured from the app running against the screenshots fixture (synthetic
  data, as for the README images) or copied from the component each specimen names. When a component's
  markup changes, update its specimen: each one carries a `<!-- from … -->` comment naming its source.
- Token values in the catalog are read live from `tokens.css`, so they cannot drift.
- A new control goes into the catalog in the flow that adds it (the playbook's `(ui)` checklist item).
- A new token is a cluster the audit shows, not a value someone liked.
