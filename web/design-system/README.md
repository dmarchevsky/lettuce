# The lettuce design system

lettuce already had a look: dark, square, two voices (`--accent` for you, `--agent` for the agent),
and a density that grows for a fingertip. This folder writes that look down, so new UI is built from
it instead of rediscovering it. It changes nothing on screen: the build's CSS has the same rules in
the same order, plus token definitions that no rule reads yet.

| What | Where |
|---|---|
| The values | [`web/src/tokens.css`](../src/tokens.css), imported first by `web/src/styles.css` |
| Every token and control, rendered | [`catalog.html`](catalog.html): open it in a browser, or render it (below) |
| What the catalog does not show yet | `bun run design-audit --coverage` (styled classes it never uses, per surface) |
| The rules of the look | the `lettuce-ui-conventions` skill (faces, rails, drawer, Settings, chip boxes) |
| What is hand-picked on purpose | `bun run check-tokens` (totals per surface), `bun run design-audit` (every value, with its reason) |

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

## What the audit found (2026-12-10)

What the first full audit measured, before the migration. Raw values outside `tokens.css`:

| Category | Distinct | Uses | Note |
|---|---|---|---|
| colour | 6 | 7 | four become `--scrim*` / `--inset-shade`; `#fff` and `#e6e9f0` on the attachment-remove and lightbox-close buttons sit over a photo, not the theme |
| font-size | 17 | 136 | 12px (51), 13px (26), 14px (18) lead; five `em`/`rem` sizes in markdown and Pi files are relative on purpose or one-offs |
| font-family | 1 | 8 | the mono stack → `--font-mono` |
| spacing | 23 | 554 | the 2px steps 2–16 are 474 of them; 1/3/5/7/9px are optical nudges (60); 18–880px are layout sizes, not spacing |
| radius | 4 | 9 | `4px` ×5, `2px` ×2, `3px`, `10px`: exceptions to "square everywhere", now named (`--radius-control`, `--radius-bar`, `--radius-bar-large`, `--radius-pop`) |
| shadow | 13 | 14 | four become elevation tokens; the send button's bevel and the `.link-dot.ok` halo stay their own |

**Two bugs it surfaced**, both since fixed:

- `.avatar-lib-del` used `var(--danger)`, which no rule defines, so its background fell back to
  nothing (the same bug the failure toast had; see the comment on `.toast.bad`). It paints
  `var(--bad)` now, and `check-tokens` fails on an undefined custom property so it cannot come back.
- The git history sheet printed branch names in `.tag`, and `.tag::first-letter` capitalises a status
  word, so `main` read "Main" and `trip/itinerary` "Trip/itinerary". `.tag.type` turns that off, and
  every name in a tag carries it: the git refs, the provider headers, the MCP tags, a slash command's
  typed arguments — five sites, two of which the audit did not know about.

**Not a token, on purpose:** the avatar palette (`web/src/lib/agent-tint.ts`). A chosen tint is stored,
and the BFF accepts only a `#rrggbb` literal, so the sixteen tints are data. The catalog paints its
swatches from that data rather than styling them.

By surface, every raw value the stylesheets still hand-pick (`bun run check-tokens`) is a
**declared exception**: the debt is zero on all six surfaces. Surfaces are read from each rule's
first class (`scripts/lib/css-scan.ts`), so a rule belongs to one surface and only one:

| Surface | Families (examples) |
|---|---|
| conversation | `.entry`, `.composer`, `.tool`, `.md`, `.queue`, the working line, the Pi run and channel-send cards |
| settings | `.settings-*`, `.section-*` and the per-section classes (`.skill-*`, `.update-*`, `.mcp-*`) |
| workspace | the other panes: Files (`.file-*`, `.git-*`), Tasks (`.task`), Runs, the Agent pane's memory tree |
| shared | `.button`, `.field`, `.tag`, `.menu-row`, `.sheet`, `.toast`: the controls every surface is built from |
| navigation | the rails, the switcher, the header band, the bottom bar |

## What is hand-picked on purpose

A raw value is either **debt** (a token exists and the rule ignored it) or a **declared
exception** (the system keeps it, and `scripts/lib/css-scan.ts` says why). Debt is zero
everywhere, and `check-tokens --strict --surface <name>` proves it per surface — and the playbook's
`flow-check tokens` runs it over all six, so a raw value landing on a migrated surface fails the flow
that introduced it instead of sitting in a report nobody reads. `bun run design-audit` prints
the 85 declared uses with their reasons (80 of them in the four categories the gate counts, plus the
five shadows it leaves to judgement):

| Category | Declared | Why |
|---|---|---|
| colour | 0 | every colour is a token — including the three that sit over somebody's photograph rather than over the theme (`--on-image`, `--on-image-dim`, `--on-image-bg`) |
| font-size | 7 | sizes relative to the markdown they sit in (`em`/`rem`): they scale with the prose, not the app |
| font-family | 0 | |
| spacing | 72 | optical nudges (3/5/7/9px) chosen against a 2px scale, and layout sizes that were never rhythm |
| border-radius | 0 | the exceptions to "square everywhere" are named — `--radius-control`, `--radius-bar`, `--radius-bar-large`, `--radius-pop` — each with its reason beside it in `tokens.css` |
| box-shadow | declared 5, reported 9 | focus rings and inset rules that paint a border rather than depth, the send button's bevel, and elevations that stay their own until a flow that can approve a visible change folds them into `--shadow-*` |

One limit is worth saying out loud: an exception is declared by **category and value**, not by the
selector that uses it, so a *new* `padding: 9px` in a migrated surface passes as the same decision
rather than as a new one. It is the difference between "this nudge exists" and "this nudge belongs
here", and the scanner does not yet know the second. One level down it does know: a fallback inside
`var(--x, …)` — even `var(--x, calc(1px + 2px))` — is unwrapped and counted, so a typo'd name
cannot hide a raw value there, while a fallback nested deeper than that is past what the unwrap
reads.

Radii, shadows and font weights stay **advisory** in the gate (counted by the audit, not
fatal): a focus ring is one-of-a-kind on purpose. Two rules are fatal wherever they appear:

- a `var(--name)` nothing defines, because an invalid custom property silently drops the
  declaration that used it — which is how `--danger` sat unpainted for a release;
- for a surface named `--strict`, any raw value at all.

And a token swap that changes what a rule paints is a design change, not a refactor:
`bun scripts/css-equiv.ts --base <ref> [--head <ref>]` expands every token and compares the
result, once per condition a token is redefined under — a pointer or width override is a second
rendering, and a swap that only shows up in one of them is a change. So "this commit moved no
pixel" is a fact the machine checks. `--expect <n>` states the other claim: exactly `n` rules
paint something new, which is how a flow that was allowed to move two sizes proves it moved
those two and no others.

## What the catalog shows

The catalog has **two halves**, and they are honest in different ways.

Everything between `<!-- ds:generated:start -->` and `<!-- ds:generated:end -->` is **written
by `bun scripts/design-catalog.ts`**: the token table and the state specimens. Do not hand-edit
that region. Everything outside the markers is **hand-written composed markup** — one row
showing a button in five variants, a toggle off/on/disabled — which no capture can produce,
and each specimen names its source in a `from` comment of its own.

| Section | Half | Specimens |
|---|---|---|
| `#tokens` | generated | every name `web/src/tokens.css` defines, grouped colour / type / spacing / density / radius / elevation, each with the value read from the file and the touch value beside it when touch overrides it |
| `#states-transcript` | generated | the remote-Pi run card (running and failed), the channel-send card (sent and failed), a message image and the lightbox, the context gauge and its sheet, and the states only a live turn has (`.streaming`, `.thinking`, `.undelivered`, `.queued.paused`, the permission-mode colours) |
| `#states-panes` | generated | the Memory pane (including a row whose frame carries no size) and the skill source groups |
| `#states-settings` | generated | the Settings sections a compose token gates plus the ones with a state to show, each captured through its own deep link: Remote Pi, Claude Code workers, Image generation, About |
| `#states-channels` | generated | the three channel panes, each captured through its own deep link in the state its own account file makes: Telegram with a pairing waiting, Slack with its two token tails, WhatsApp with a device linked on this machine |
| `#states-touch` | generated | the composer, a bottom sheet and the phone bar, captured at 390 **with a coarse pointer** — the only way `--control-h`, `--control-font` and the bottom sheet appear at their phone values |
| `#settings` | hand-written | a section's list and pane bar, a provider's model list (published, held back, no longer served), toggle rows, buttons and links, fields, tags and lights, callouts, key-value rows, a code block, the skills list, the About update row, the Settings rail (desktop), the section chips (phone) |
| `#conversation` | hand-written | the header band (desktop) and phone header, the transcript with a tool's In/Out rail, the question card, the approval sheet, the composer idle, working and with attachments, queued messages, the drawer, the conversation menu, the main rail (desktop), the bottom bar (phone) |
| `#workspace` | hand-written | Files (path bar, search, sortable list), the file viewer, git history, the branch picker, the task list and its edit sheet, the run list and a run transcript |
| `#agent` | hand-written | the section tabs and General, tool chip pairs, secrets, the memory tree, the avatar sheet |
| `#sheets` | hand-written | the model picker, the transcript filter, the permission sheet, the agent menu, toasts (ok, warn, bad), the phone switcher |

`bun run design-audit --coverage` lists the styled classes the page does not show at all;
331 of 487 are shown. Most of the rest are component innards of a pane the catalog shows only
in whole (the Pi session panel's rows, the memory graph, the git diff, the avatar library),
which a specimen per class would not improve.

## Rendering the catalog

The whole page is taller than `mockup.ts` renders (8192px), so render one section at a time: a
`#section` fragment shows that section alone. The generator refuses to write a section that
would not fit: it measures every section at 390 with a coarse pointer and exits non-zero,
naming the one over the ceiling, rather than shipping a section nobody can render.

```sh
bun scripts/mockup.ts "web/design-system/catalog.html#settings" --width 1280 --height 3600 --out web/design-system/renders/settings-1280.png
bun scripts/mockup.ts "web/design-system/catalog.html#settings" --width 390 --height 4800 --touch --out web/design-system/renders/settings-390.png
```

Every section fits under 8192px at both widths. `--touch` matters: without it a 390px render is the phone *layout* at desktop *density*, with every
`(pointer: coarse)` rule switched off. `renders/` is ignored by git; the HTML is the catalog.

Phone-only and desktop-only specimens show only at their width, as in the app: the drawer, the main
rail, the Settings rail and the header band are desktop; the section chips, the phone header, the
bottom bar and the switcher are phone. A sheet is centred on desktop and a bottom sheet on a phone. `:hover` and `:focus` cannot be forced in a static page, so those states are
left to `ui-check`.

## Keeping it true

- **Regenerate, do not hand-edit, the generated half.** `bun scripts/design-catalog.ts` boots
  the screenshots fixture in its `--serve` mode (one fixture, one answer set — never a fork of
  it), drives it to each state, lifts the pane's `outerHTML`, and rewrites the region between
  the markers. It is idempotent — running it twice leaves the tree clean, which is the gate's
  own check — because every page it opens has its clock frozen, and because the one fixture
  value built from the server's wall clock (a pairing code's expiry) is pinned in the generator.
- **A state no fixture can reach** (`.streaming`, `.thinking`, `.undelivered`, `.queued.paused`,
  the permission-mode colours) is a **captured node with a class added**, never markup typed out
  of the stylesheet; the specimen's caption says which class was added and why.
- **The hand-written half** was captured the same way or copied from the component each specimen
  names. When a component's markup changes, update its specimen: each one carries a
  `<!-- from … -->` comment naming its source, and `tests/design-catalog.test.ts` fails when
  that file no longer exists.
- Token values in the generated section are read out of `tokens.css` at generation time, and the
  same test fails when a token the file defines is missing from the region — so a token cannot
  be added and left unshown, which is how `--danger` could sit in a catalog nothing defined.
- A new control goes into the catalog in the flow that adds it (the playbook's `(ui)` checklist item).
  `design-audit --coverage` shows whether it did: a class the stylesheet gains and the catalog does not.
- The generated half copies the About specimen's version string out of `VERSION`, so a release re-runs
  `bun scripts/design-catalog.ts` before it tags (the test suite checks every token's value, so a
  stale table fails; the version row is the one specimen that changes without a component changing).
- A new token is a cluster the audit shows, not a value someone liked, and moving a rule
  onto one is proved by `bun scripts/css-equiv.ts --base <ref>`: same pixels, or a design
  change that says so.
- `check-tokens` fails on a `var(--name)` nothing defines, wherever it appears.
