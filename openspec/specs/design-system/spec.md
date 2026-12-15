# design-system Specification

## Purpose

The look is written down once, in `web/src/tokens.css`, and everything else is built from it: a rule
may hand-pick a value only where the system says that value is deliberate. This capability is that
contract — the token scales, the scanner that says how much of the stylesheet honours them, the
exception list that tells a declared exception apart from debt, and the catalog that shows what the
system actually offers. It exists so "the design system says so" is a checked claim: a new raw
value, an undefined token, a re-cased name or a hand-edited catalog fails `flow check`, not a
reviewer's memory.

## Where it lives

- `web/src/tokens.css` — the scales: colour, type, glyphs, faces, spacing, density, radius,
  elevation, scrims. A token is a cluster `design-audit` shows, not a value someone liked.
- `web/src/styles.css` — every rule, importing the tokens first; it owns the touch overrides.
- `scripts/lib/css-scan.ts` — the scanner: what counts as a raw value, which surface a rule belongs
  to (its first class), which exceptions are declared, and whether every `var(--…)` resolves.
- `scripts/check-tokens.ts` — the gate: totals per surface, and `--strict --surface <name>`, which
  is how a migrated surface stays migrated once it reaches zero.
- `scripts/design-audit.ts` — the evidence: every raw value by category and surface, the declared
  exceptions reported apart from debt, and `--coverage` for what the catalog never shows.
- `scripts/css-equiv.ts` — the proof a token-only change moved nothing: compiled CSS before and
  after, every token expanded, no difference allowed.
- `scripts/design-catalog.ts` + `scripts/screenshots.ts --serve` — the generated half of the catalog:
  the token table read from `tokens.css` and specimens captured from the app running on the fixture,
  each naming the file it was captured from.
- `web/design-system/{README.md,catalog.html}` — the scales explained, every control rendered.
- `.dev-flow/project.md` `flow-check tokens` — the lines that hold every migrated surface at zero.

## Requirements

### Requirement: Every colour, font and spacing value reads from a named token

The app's stylesheet SHALL take its colour, font family, font size and spacing from
`web/src/tokens.css` in every surface, so `check-tokens --strict` passes for each of the six
surfaces and only the declared exceptions (next requirement) remain untokenised. A new raw value in
a migrated surface fails `flow check`.

#### Scenario: A migrated surface stays migrated

- **WHEN** `bun scripts/check-tokens.ts --strict` runs over the six surfaces
- **THEN** it exits 0, naming zero raw values beyond the declared exceptions

#### Scenario: A new hand-picked value is caught

- **WHEN** a rule in a migrated surface sets `font-size: 13px` or a raw hex colour
- **THEN** `check-tokens --strict` exits non-zero and names the file and line

### Requirement: The scanner declares its optical exceptions

The sub-scale nudges that exist to look right — 1px hairlines and the 3/5/7/9/11px values — SHALL be
declared in the scanner with the reason each is off the scale, and the audit SHALL report them apart
from raw values, so a surface can reach zero while keeping them and the report says which is which.

#### Scenario: An exception is not debt

- **WHEN** `bun scripts/design-audit.ts --category spacing` runs
- **THEN** the declared nudges are listed as declared exceptions, not as raw values to migrate

#### Scenario: An undeclared nudge is debt

- **WHEN** a rule hand-picks a spacing value that is on neither the token scale nor the declared
  list
- **THEN** `check-tokens --strict` counts it and fails

### Requirement: A deliberate exception carries a name

Where a value is deliberately off the scale the app SHALL name it rather than repeat it: the radius
exceptions as `--radius-control`, `--radius-bar`, `--radius-bar-large` and `--radius-pop`, the colours that sit over a photograph
as `--on-image`, `--on-image-dim` and `--on-image-bg`, each defined once in `tokens.css` with the
reason beside it. The send button's bevel and the `.link-dot.ok` halo SHALL stay their own shadow
with a comment saying why, not become a token.

#### Scenario: A radius exception is a name

- **WHEN** `bun scripts/design-audit.ts --category radius` runs
- **THEN** it reports no raw radius, and the catalog's Radius box shows the new names

#### Scenario: Over-photo colour is a name

- **WHEN** the attachment-remove plate and the lightbox close glyph are painted
- **THEN** they read `--on-image-bg`, `--on-image` and `--on-image-dim` rather than literals

### Requirement: No undefined token survives in the stylesheet

Every `var(--…)` the stylesheet and the components read SHALL resolve to a definition, and the scan
SHALL fail the flow when one does not, because an invalid custom property silently drops the
declaration that used it.

#### Scenario: An undefined token fails the gate

- **WHEN** any rule reads a custom property that no rule defines
- **THEN** `check-tokens` exits non-zero and names the property and its uses

### Requirement: The type scale holds no off-scale UI or glyph size

Reading sizes SHALL come from the type scale and glyph sizes from the glyph tokens, so the two
off-scale values fold in: the rail group label's `9.5px` becomes `--text-2xs` and the avatar
glyph's `21px` becomes `--glyph-lg`, and `design-audit` reports no raw px reading or glyph size.

#### Scenario: The scale is complete

- **WHEN** `bun scripts/design-audit.ts --category font-size` runs
- **THEN** every remaining raw value is a size inside `.md`, relative on purpose, and is declared

### Requirement: A destructive control is painted

A control that destroys something SHALL be visibly destructive: the delete control on a saved agent
face is filled with `--bad`, and its second-tap state reads as text rather than as an unlabelled
glyph.

#### Scenario: A saved face's delete control is visible

- **WHEN** the operator opens Agent → General → Avatar → Image with a saved face
- **THEN** each face carries a filled red ✕, and the armed one reads "Sure?"

### Requirement: A name in a tag keeps its own spelling

Where a tag holds a name somebody else chose — a git branch or ref, a stored header name, an MCP
tag, a slash command's arguments — the markup SHALL carry `type`, so the tag's first-letter
capitalisation is turned off; a status word keeps it.

#### Scenario: A branch name is verbatim

- **WHEN** the history sheet shows a repo on `main` with a ref `trip/itinerary`
- **THEN** both read exactly as git spells them while `current` keeps its capital

### Requirement: A control is not styled from a component's inline style

A control the system already styles SHALL be styled by the stylesheet, not by a `style` prop in a
component, so a token change reaches it. The provider form's Type row is the case this change fixed;
what remains hand-written inline is a weight, a zero margin or a value that is data (a tint, a depth),
which the token gate does not claim to count.

#### Scenario: The audit finds no inline control style

- **WHEN** `bun scripts/design-audit.ts` scans the components
- **THEN** it lists no raw value from `ProviderFormSheet.tsx`

### Requirement: A token-only change is proved not to move a pixel

The migration SHALL be provable rather than argued: a script builds the stylesheet before and after
a token-only change, expands every `var(--…)` to its value, and fails on any difference, so the
claim "only the spelling changed" is a checked claim.

#### Scenario: The proof runs in the flow's own worktree

- **WHEN** `bun scripts/css-equiv.ts` runs on the branch
- **THEN** it exits 0 and reports that the compiled CSS differs in nothing but spelling

### Requirement: The screenshot fixture answers the panes it used to leave empty

The screenshots fixture SHALL answer what it used to answer empty, with the shape each calling
client reads, so a fixture render shows a populated pane instead of an empty one. A route no browser
client calls stays refused rather than invented.

#### Scenario: A pane renders with data

- **WHEN** `bun scripts/screenshots.ts --shot files-history,agent-skills,agent-memory` renders
- **THEN** the images show commits, skills and memory files, not empty states

#### Scenario: What is answered

- **WHEN** the fixture app asks for a git repo, log or commit, the skill list or its contents, task
  runs, the Claude or Pi settings or runs, image settings or status, the Telegram channel status,
  updates or the avatar library, or the commands `list_memory`, `memory_history`, `get_tree`,
  `read_file`, `search_branches` or `secret_list`
- **THEN** it gets an answer in the shape that client reads, not an empty list

#### Scenario: A fixture that rots fails the run

- **WHEN** the app asks a route the fixture does not model
- **THEN** the render fails and names the route instead of writing a blank image

### Scenario: A pane renders with data

- **WHEN** `bun scripts/screenshots.ts --shot files-history,agent-skills,agent-memory` renders
- **THEN** the images show commits, skills and memory files, not empty states

#### Scenario: A fixture that rots fails the run

- **WHEN** the app asks a route the fixture does not model
- **THEN** the render fails and names the route instead of writing a blank image

### Requirement: The generated half of the catalog is generated

`web/design-system/catalog.html` SHALL hold a generated region, between markers, written by
`scripts/design-catalog.ts`: the token table for every name `tokens.css` defines, with its value and
comment read from that file, and the captured specimens below it. The hand-written specimens outside
the region keep naming the file they were captured from.

#### Scenario: Re-running changes nothing

- **WHEN** `bun scripts/design-catalog.ts` runs twice on a tree with no component change
- **THEN** `catalog.html` is unchanged between the runs

#### Scenario: A new token cannot go unshown

- **WHEN** `tokens.css` gains a name and the script runs
- **THEN** the token table shows it, with the value the file gives it

#### Scenario: A section too tall to render refuses to be written

- **WHEN** a section measures over the 8192px render ceiling at 390 with a coarse pointer
- **THEN** the script stops and names it instead of writing a section no render can show whole

#### Scenario: A specimen whose file is gone fails the suite

- **WHEN** a `from` comment names a component file that no longer exists
- **THEN** the test suite fails and names the specimen

### Scenario: Re-running changes nothing

- **WHEN** `bun scripts/design-catalog.ts` runs twice on a tree with no component change
- **THEN** `catalog.html` is unchanged between the runs

#### Scenario: A new token cannot go unshown

- **WHEN** `tokens.css` gains a name and the script runs
- **THEN** the token table shows it, with the value the file gives it

#### Scenario: A specimen whose file is gone fails the suite

- **WHEN** a `from` comment names a component file that no longer exists
- **THEN** the test suite fails and names the specimen

### Requirement: The catalog shows the states it used to be silent about

The generated region SHALL carry specimens for the families the review found styled but never shown,
including a half captured with a coarse pointer, and where a state cannot be driven to it SHALL be a
captured node with the class added in the browser, its caption saying so. The families this change
set out to close that it could not are named here rather than left implied; the catalog has other
families it has never shown, and `design-audit --coverage` is the report of those.

#### Scenario: The silent families are covered

- **WHEN** `bun scripts/design-audit.ts --coverage` runs
- **THEN** none of `chan-`, `ctx-bar`/`ctx-big`/`ctx-hint`, `skill-group-`, `msg-image`, `lightbox`,
  `undelivered`, `streaming`, `thinking` or `mode-` is listed as unshown, and the remote-Pi run card
  shows a working run and a failed one

#### Scenario: What stays unshown, and why

- **WHEN** the coverage report is read against this requirement
- **THEN** the four this change set out to show and did not are `pi-card-thumb` (an artifact served
  as bytes), `pi-facts` (the session panel), `ctx-message` (the sheet after a save) and
  `history-wall` (an older-message page), each named as owed; the coverage report names the rest
  (the diff and file editor, the memory graph, the sign-in form, the face library, the switcher)

#### Scenario: A state that was cloned says so

- **WHEN** the states sections are read in a browser
- **THEN** every cloned-state specimen's caption names the class it added and the node it added it to

### Scenario: The silent families are covered

- **WHEN** `bun scripts/design-audit.ts --coverage` runs
- **THEN** none of `chan-`, `ctx-bar`/`ctx-big`/`ctx-hint`, `skill-group-`, `msg-image`, `lightbox`,
  `undelivered`, `streaming`, `thinking` or `mode-` is listed as unshown

#### Scenario: A state that was cloned says so

- **WHEN** the states sections are read in a browser
- **THEN** every cloned-state specimen's caption names the class it added and the node it added it to

### Requirement: The desktop density rung is named

Desktop form controls SHALL be sized from a named density rung — `--control-h: 26px` for fields, selects
and buttons, `--menu-row-h: 28px` for menu and toggle rows — while the touch restore SHALL keep the phone
rung at 40/44: the desktop density is a named value the catalog can show, not a leftover of the touch
numbers, and a fingertip floor is never a style choice.

#### Scenario: Desktop reads as mouse-sized

- **WHEN** a sheet or a Settings section opens at 1280px
- **THEN** its inputs, selects and buttons measure 26px tall and its menu rows 28, and `grep -q -- "--control-h: 26px" web/src/tokens.css` exits 0

#### Scenario: The phone floor stays untouched

- **WHEN** the touch restore block is read, and the phone is measured at 390px
- **THEN** `--control-h` and `--menu-row-h` restore to 40 and 44 there, and `ui-check`'s existing ≥44px composer assertion still passes

### Requirement: A status tag can warn

The tag vocabulary SHALL carry a warn tone: `.tag.warn` paints text and border from `--warn`,
beside `.ok-tag` and `.bad`, for a state that is neither success nor failure. The catalog's
status specimen SHALL show it.

#### Scenario: A state that is neither ok nor bad

- **WHEN** the Runs list shows a partial subagent run
- **THEN** its chip carries the warn tone — amber, not green and not red

#### Scenario: The catalog shows the tone

- **WHEN** the catalog's "Status: tags and lights" specimen renders
- **THEN** a warn tag appears beside the ok, running and bad specimens
