# settings-sections Specification

## Purpose

The Settings pane is fifteen sections, and a section is where a person configures one thing end to end.
This capability says what a section is built from and in what order — its title, its toolbar, the line it
reports in, its named groups, its prose, its row kinds, where a count belongs, and its action row — and how
the rail files those sections under group words, so that reading one section teaches you the next one.

## Where it lives

- `web/src/tabs/SettingsTab.tsx` — the pane: the `.pane-title` row on desktop, the phone's chip bar, and the
  section it renders.
- `web/src/lib/settings-sections.ts` — `GLOBAL_SECTION_GROUPS` (CORE, TOOLS, CHANNELS, ACCESS, APP),
  `SECTION_FEATURE`, and `visibleGroups`, which filters rows by their own token and then drops a group left
  with nothing under it.
- `web/src/components/{ProvidersSection,WebToolsSection,ImagesSection,McpEditor,GoogleSection,CodexSection,ClaudeSection,PiSection,TelegramSection,SlackSection,SkillsSections,AccessSection,SignInSection,NotificationsSection,AboutSection}.tsx`
  — the fifteen bodies, each a sequence of `.pane-section` groups.
- `web/src/styles.css` — `.pane-section`, `.pane-section-title` (+ `.count`), `.section-copy`, `.pane-status`,
  `.field`, `.field-help`, `.button-row`, `.row-between`, `.list`, `.menu-list`.
- `web/design-system/catalog.html` — one specimen per part of the grammar.
- `.agents/skills/lettuce-ui-conventions/SKILL.md` — the rules as prose, beside the window rules.

## Requirements

### Requirement: A Settings section is a sequence of named groups

Every Settings section SHALL be a `.pane-title` row followed by one or more `<section class="pane-section">`
groups, and every group SHALL open with a `.pane-section-title` naming it, so that the fifteen sections share
one division line and one heading look and no section presents a field with no group word above it.
`.section-note` SHALL NOT be a heading inside a Settings section; it remains the heading over a pane that is
one list.

#### Scenario: A drafted section groups its fields

- **WHEN** the operator opens Settings → Codex workers, Claude Code workers or Remote Pi
- **THEN** its fields sit under named groups (a worker group, an endpoint group, a behaviour group), each
  under the same uppercase title Providers & models uses, with one hairline between groups and none above the
  first

#### Scenario: One group still says what it is

- **WHEN** a section holds a single switch and its explanation, like Web search's tools group
- **THEN** that group carries a title like every other group, and the section is not a headingless column

#### Scenario: The old heading is gone from the sections

- **WHEN** `grep -rn "section-note" web/src/components` is read
- **THEN** no Settings section uses it, and the panes that head one list with it still do

#### Scenario: The section is named after the one thing it configures

- **WHEN** a section's pane title already says what its first group would be called, as Settings → Telegram and
  Settings → Slack do
- **THEN** that section MAY open with one untitled group holding its `.section-copy` and its switch row, and
  MAY close with one `.section-copy` tail after its last group, but no `.field` sits under no heading and no
  group repeats the name the title carries — so the channel is said once, not twice

### Requirement: One prose for a group and one for its controls

A group's explanatory paragraph SHALL be `.section-copy` and SHALL sit directly under that group's title; a
control's own hint SHALL be the `.field-help` line inside its `.field`. The `.muted small pad` paragraph
SHALL NOT remain a Settings section's prose, so the app has one prose size in a section body and one control
hint size, not two of each.

#### Scenario: The same sentence in the same size

- **WHEN** Web search, Google Workspace, Telegram and Providers & models each explain what the section is for
- **THEN** all four render that paragraph at the same size and inset, under their group title or under the pane
  title where that is what names the group

#### Scenario: A hint stays with its control

- **WHEN** a field carries a note about what the value means, like Codex's context window
- **THEN** the note is the field's `.field-help` line, not a paragraph of the group

### Requirement: What a section reports is one line of one kind

A line a section reports — what a refresh found, what a check ran, what a test returned — SHALL be
`.pane-status`. A failure SHALL be `p.warning small` with a `Try again` action beside it. Bare `p.small pad`
text and a `p.small` line with an inline `<strong>` SHALL NOT be a section's status, so a status is
recognisable as the section's own answer in all fourteen. Within one group, at most one such line SHALL show
at a time: when two answers compete for the same group, the one the reader can act on is said and the other
waits (Image generation says "save this endpoint first" and holds its sampler hints until the saved host is
what the field holds).

#### Scenario: A refresh answers in the status line

- **WHEN** Image generation asks its host for models, or Web search refreshes the sidecar's status
- **THEN** the answer is the tinted `.pane-status` line, the same one Providers & models already uses

#### Scenario: A failure names itself and how to re-ask

- **WHEN** a section cannot read its settings
- **THEN** the amber small warning says what failed with a `Try again` link, and the section offers no
  half-empty form above it

### Requirement: A count belongs to its group

A number of items SHALL be rendered as the `.count` of the group title it counts (Providers `2`), and the
pane bar SHALL hold verbs only — so `N configured` between two buttons is no longer read as a third verb.

#### Scenario: The count moves out of the toolbar

- **WHEN** the operator opens MCP servers or Global skills
- **THEN** the toolbar holds its verbs, and the group of rows below is titled with its count

### Requirement: A boundary draws one rule, never two

A horizontal hairline SHALL mean a boundary: one between two groups, one between the rows of one list. A
second rule SHALL NOT meet the first across the same gap — not under the last row of a group, not under a
control plate at the end of a body, and not as two stacked bars above one body (the phone's section switcher
and a section's own bar are one header and SHALL rule once between them). A reported line SHALL stay a bar
(a left rule and a tint, no box), and two reported lines SHALL NOT sit stacked on the same boundary.

#### Scenario: A group of divided rows does not double its own edge

- **WHEN** a group's last row is a divided row and a group follows it
- **THEN** one hairline separates the two, not one under the row and one above the next title

#### Scenario: The phone's header rules once

- **WHEN** a phone opens a section whose bar sits under the section switcher
- **THEN** one hairline runs under the two rows of controls

#### Scenario: A status line is never a box among bars

- **WHEN** a section shows a status line above or under a bar
- **THEN** it reads as the same kind of bar as every other one, with one rule between it and its neighbour

### Requirement: Two row kinds, each for one job

A read-only fact row SHALL be `ul.list > li.row-between.pad` (label, value), and a row naming an object with
verbs SHALL be `ul.list > li` holding `.row.static` with its verbs as `link` / `link danger` at the end. A
switch or pick-many row SHALL be `MenuRow`/`ToggleRow` inside a `.menu-list`. One job SHALL NOT have two
visibly different row shapes across the sections.

#### Scenario: Fact rows match everywhere they occur

- **WHEN** Access, Sign-in and About each list label-and-value facts
- **THEN** all three use the same row, and Providers' default-model fact reads the same way

#### Scenario: An object row is still an object row

- **WHEN** the operator reads the MCP servers or Providers list
- **THEN** each row names the object, its kind and address, and offers its verbs at the right end

### Requirement: A group's actions are one row

Every group that offers actions SHALL offer them in one `.button-row` — including a section whose only
actions are two single buttons, and including the dirty-gated Save with its `Unsaved changes` marker that
LET-39 introduced. Two stacked one-button blocks SHALL NOT appear in a Settings body.

#### Scenario: Notifications puts its two buttons in one row

- **WHEN** push is on for the device
- **THEN** `Disable notifications` and `Send a test notification` sit in one row, as in every other section

#### Scenario: The save row is a row like the others

- **WHEN** a drafted section's draft differs from what is stored
- **THEN** its Save and its `Unsaved changes` marker appear in the group's `.button-row`, and nothing appears when nothing differs

### Requirement: The grammar is a specimen and a rule

The design-system catalog SHALL carry a specimen of each part of this grammar — a titled group with a count,
`.pane-status`, the fact row, the field with its help line — and the `lettuce-ui-conventions` skill SHALL
state the rules in a "Section bodies" block beside the window rules, so a new section copies a specimen
rather than a nearby section. `bun run check-docs` SHALL pass over it.

#### Scenario: A new section finds the grammar

- **WHEN** an agent adds a section, or a new profile's integration arrives with one
- **THEN** the skill and the catalog together say which heading, prose, status, row and action part to use

### Requirement: A phone chip is the section's own name shortened

The phone's section chip SHALL be the section's `label` itself, shortened or abbreviated, and SHALL NOT
be a synonym of it — one word read two ways is a different section. `Push` for Notifications is the drift
this closes.

#### Scenario: The chip and the rail row name one section

- **WHEN** the operator switches Settings on a phone and compares the chips with the desktop rail
- **THEN** every chip is its rail row's word shortened, and the notifications chip reads `Notifications`

#### Scenario: The registry says so

- **WHEN** `grep -q 'short: "Notifications"' web/src/lib/settings-sections.ts` runs
- **THEN** it exits 0, and no chip's `short` is a word absent from its own `label`

### Requirement: The rail files every section under one group word

Every Settings section SHALL be filed under exactly one rail group word, and the word SHALL be a heading over
rows and never a gate: each section keeps its own compose token, and a group whose rows are all gated off
SHALL show no heading at all.

#### Scenario: A family of sections outgrows its header

- **WHEN** the two channel sections are filed under `CHANNELS`, between `TOOLS` and `ACCESS`, on a deployment
  running both channels
- **THEN** the header stands over two rows, each opening its own pane on its own token, and a new channel is a
  row under that header rather than a new pane shape

#### Scenario: A header never stands over an empty group

- **WHEN** one channel token is on, and then when neither is
- **THEN** the header stands over the single row its token offers, and with neither token there is no
  `CHANNELS` heading in the rail or the phone's order at all
