# window-patterns Specification

## Purpose

Every window the app opens is one of ten types — menu sheet, picker, form, confirm, notice, document,
blocking dialog, popover menu, full-screen overlay, pane — and the type answers the questions a new
screen would otherwise re-decide: how wide it is, what its footer holds, how it closes, what its keys
do, and what its empty and error lines say. This capability is those obligations, held to one shape
across the app so that knowing one window tells you the next one. `Sheet.tsx` already named most of the
types in its doc comments; this is the point at which the app does what the comments say.

## Where it lives

- `web/src/components/Sheet.tsx` — the shell: header, `sheet-status`, `sheet-actions`, and the width
  tiers (compact 480 / standard 560 / spacious 880 with `fill`), whose rule the tiers now follow.
- `web/src/components/ConfirmSheet.tsx` — the one confirmation: title, what it costs, `Cancel · danger`.
- `web/src/components/PopoverMenu.tsx` — the one ⋯ menu: anchoring, Back, Escape, outside press, focus
  on open, ArrowUp/Down/Home/End. `AgentMenu.tsx` and `ConversationMenu.tsx` are its items;
  `Sidebar.tsx` and `Switcher.tsx` only say which row is open.
- `web/src/components/Segmented.tsx` — the one view switch, in a pane bar or inside a sheet.
- `web/src/components/MenuRow.tsx` — `MenuRow` and `ToggleRow`; whether a toggle applies at once or
  waits for Save is now the section's statement, not the control's.
- `web/src/tabs/FilesTab.tsx`, `TasksTab.tsx`, `RunsTab.tsx`, `MemoryTab.tsx`, `AgentTab.tsx`,
  `SettingsTab.tsx` — pane chrome: the `.pane-title` row, the pane-bar refresh, the empty and error lines.
- `web/src/components/{CodexSection,ClaudeSection,PiSection,ImagesSection,GoogleSection,TelegramSection,WebToolsSection}.tsx`
  — where a section says which save model it uses.
- `.agents/skills/lettuce-ui-conventions/SKILL.md` — the rulebook as prose: the ten rules and the
  delete-placement rule.
- `web/design-system/catalog.html` — a specimen for each control this adds.

## Requirements

### Requirement: A confirmation is a sheet, never a native dialog

Every destructive verb in the SPA SHALL ask through `ConfirmSheet` — a compact sheet naming what is
lost, with a `Cancel · danger` footer — and `web/src` SHALL call `window.confirm` nowhere, so a
confirmation is styled, worded and positioned by the app on every platform, including the installed PWA.

#### Scenario: A row's delete is confirmed in the app

- **WHEN** the operator presses delete on a task, a secret, an MCP server, a provider or the Google token
- **THEN** a compact sheet names the thing being destroyed and offers Cancel and a danger button, and nothing is deleted before the danger button is pressed

#### Scenario: Unsaved edits are confirmed with both exits named

- **WHEN** the file viewer holds unsaved edits and the operator closes it by any route (✕, scrim, Escape, Back)
- **THEN** the sheet's footer reads "Keep editing" (ghost) and "Discard" (danger), and Keep editing leaves the draft and the editor open

### Requirement: One popover menu owns dismissal and keys

`PopoverMenu` SHALL be the only ⋯ menu shell: anchored to its button and never clipped by a
scrolling list, closed by Back, Escape or a press outside, focus moved to the first item on
open, and ArrowUp/ArrowDown/Home/End moving focus between `menuitem`s. No caller SHALL wire
its own Escape or outside-press listener for a menu. A caller SHALL capture its button inside
the click handler: reading `event.currentTarget` in a deferred state updater hands the shell
a null anchor.

#### Scenario: The drawer's menu behaves like the rail's

- **WHEN** a conversation's ⋯ menu is open in the desktop drawer or the phone switcher and the operator presses Escape, or the browser Back, or clicks anywhere outside
- **THEN** the menu closes and the app stays where it was, with no listener living in the caller

#### Scenario: The menu is operable from the keyboard

- **WHEN** a ⋯ menu opens from the keyboard
- **THEN** focus is on its first item and ArrowDown, ArrowUp, Home and End move it between items without leaving the menu

#### Scenario: The toggle keeps the button it was pressed on

- **WHEN** the operator presses an agent's ⋯ in the phone switcher or on the desktop rail, and presses it again to close
- **THEN** the menu opens anchored to that button, the second press closes it, and the app never blanks

### Requirement: One segmented control switches views

Every place that switches between two or three views of the same thing — the Agent pane's section chips,
Memory's Tree/Graph, the avatar sheet's Glyph/Image, the file viewer's Preview/Edit — SHALL render the
same `Segmented` control, and the stylesheet SHALL carry one rule for that look.

#### Scenario: The same chips everywhere a view switches

- **WHEN** the operator switches Memory between Tree and Graph, the avatar sheet between Glyph and Image, or the file editor between source and preview
- **THEN** the choice is the same bordered chip row the Agent and Settings pane bars use, and the active one is marked

#### Scenario: The old one-off rules are gone

- **WHEN** `grep -rn "memory-view-toggle\\|avatar-tabs\\|file-preview-toggle" web/src` runs
- **THEN** it finds nothing in the components or the stylesheet

### Requirement: A window's width follows its content

A sheet SHALL be compact (480px) for a notice, a confirm or a form of three fields or fewer, standard
(560px) for a menu or an ordinary form, and spacious with `fill` for a document; the same component
SHALL open at the same width for every caller.

#### Scenario: The long forms get the wide panel

- **WHEN** the operator opens the MCP server editor, the provider form or a model's edit sheet
- **THEN** the panel is the standard 560px column, not the compact 480px one

#### Scenario: A notice and a confirm are compact

- **WHEN** the context notice or the delete-file confirmation opens
- **THEN** the panel is compact, and the model picker is the same width opened from the composer and from the agent editor

### Requirement: A sheet footer has one shape

A sheet footer SHALL be an optional `leading` secondary or destructive action, then the ghost dismiss,
then exactly one primary at the right; a menu, a picker list or a notice SHALL have no footer.

#### Scenario: The file viewer dismisses first and offers one thing to do

- **WHEN** a file is open and being read
- **THEN** the footer reads Download (pushed left), Close (ghost), Edit (the one primary), and in edit mode it reads Cancel · Save

#### Scenario: A destructive footer action is pushed to the left

- **WHEN** a model's edit sheet offers Remove beside Cancel and Save
- **THEN** Remove sits at the far left as a danger outline, so it is never the middle button of three

### Requirement: A live run's Stop has one place

A run sheet whose run can be stopped SHALL hold that one control in its footer as a `leading` danger
outline button and nothing else; a run sheet whose run cannot be stopped SHALL have no footer. Stop is
never a bare link inside a transcript.

#### Scenario: Stopping the one stoppable run

- **WHEN** a subagent is still working and the operator opens its transcript
- **THEN** its footer offers a danger outline Stop at the left, and pressing it stops the subagent

#### Scenario: A run with no stop verb shows no fake one

- **WHEN** the operator opens a finished or running Claude, Codex, task or pi run sheet
- **THEN** the sheet has no footer, because no verb exists to stop it

### Requirement: A Settings section has one save model

A Settings section SHALL either apply every control the moment it is changed, or draft every control
behind one Save that appears only while the draft differs from what is stored — never one control of
each kind in the same section.

#### Scenario: A drafted section says it is unsaved

- **WHEN** the operator flips a toggle or edits a field in Codex, Claude, Pi, Images or Google
- **THEN** a Save appears (and only then an "Unsaved changes" marker), nothing is written before it is pressed, and leaving the section without pressing it changes nothing

#### Scenario: A single-switch section applies at once

- **WHEN** the operator changes web search or notifications, whose only controls are switches
- **THEN** the change is written at once and the section says so in its own line, with no Save in sight

### Requirement: One error style in panes and one in sheets

A failure SHALL read `p.warning small` with a "Try again" action in a pane, and go through the sheet's
`sheet-status` line inside a sheet; the bare larger `p.warning` and the unboxed red `p.small bad pad`
SHALL be gone.

#### Scenario: A pane says what failed and how to re-ask

- **WHEN** a pane's load fails (memory, files, runs, a Settings section)
- **THEN** the line is the amber warning at small size with a Try again link beside it

#### Scenario: A sheet's failure sits above its buttons

- **WHEN** a save inside a sheet is refused
- **THEN** the reason appears in the sheet's own status line above the footer, in the same style in every sheet

### Requirement: One empty state, one wording per state

An empty list or pane SHALL use `p.muted.pad`, say in one sentence with a full stop what to do next, and
use one wording everywhere that state occurs — the no-agent pane, an empty folder, a task list with no
tasks.

#### Scenario: An empty folder says what it means

- **WHEN** a workspace folder holds nothing
- **THEN** it reads "This folder is empty." rather than "Empty", and a task list with no tasks ends its sentence with a full stop

#### Scenario: The no-agent pane says the same thing everywhere

- **WHEN** Agent, Memory, Tasks, Secrets or the per-agent tools pane opens with no agent selected
- **THEN** all five say the same sentence about picking an agent from the list

### Requirement: A list pane that does not poll offers a refresh

Every list pane and Settings section that only reloads when it is opened SHALL carry the refresh control
at the right of its bar, and its accessible name SHALL read `Refresh <thing>` — never `Reload …`, so the
app has one verb for re-reading (only a literal page reload, the sign-in screen's, keeps the word
Reload). The shape follows the bar: in a bar that already carries worded links (Tasks, Files, Memory)
the refresh is the unlabeled glyph whose tooltip names it; in a bar where it would float alone
(Providers, MCP servers, Global skills) it carries the words `Refresh <thing>` beside the
glyph, like the section's other verb. A pane bar SHALL hold verbs and
never the standing tally of a list that has a title: that tally rides its group title's `.count`, as
the Tasks pane's scheduled count now does. A pane whose list carries no title of its own (`MemoryTab`,
whose bar also holds the view toggle) may keep its descriptor in the bar.

#### Scenario: The one slow refresh may keep its words

- **WHEN** Providers & models asks its endpoints what they serve
- **THEN** its refresh — the one bar verb that takes long enough to speak — keeps the words
  `Refresh models` and says what it is doing in the section's `.pane-status` line

#### Scenario: Files can be re-read without navigating

- **WHEN** an agent writes a file while the Files pane is open
- **THEN** the pane bar's refresh re-reads the folder in place, and its `title` says `Refresh this folder`

#### Scenario: The same verb across the bars, worded where it stands alone

- **WHEN** Tasks, Files and Memory offer their refresh in a bar of worded links, and MCP servers and
  Global skills offer theirs alone
- **THEN** the first three are the glyph whose accessible name starts `Refresh`, the last two read
  `Refresh servers` / `Refresh skills` in words, and `grep -rn "Reload " web/src/components web/src/tabs`
  names none of them

#### Scenario: The count leaves the toolbar

- **WHEN** the operator opens the Tasks pane with no tasks
- **THEN** the bar reads its verbs and the glyph only, and the number of scheduled tasks rides as the
  group title's count, as it does in Settings

#### Scenario: Runs says why it has no refresh

- **WHEN** the Runs pane bar is read in the source
- **THEN** a comment names the polling interval as the reason there is no refresh icon

### Requirement: A pane names itself

Files, Tasks and Runs SHALL show on desktop the title row Settings sections show (`h3.pane-title`), and
a pane that groups its lists under sub-headings keeps those below the title rather than instead of it.

#### Scenario: Every pane says what it is

- **WHEN** the operator opens Files, Tasks or Runs on desktop
- **THEN** the pane is headed by the same title row a Settings section carries, and at phone width the title is left to the chips and the band

### Requirement: The catalog shows every window type (added mid-stage)

The catalog SHALL carry a `#windows` section with one specimen per window type, written in its
hand-written half so a regeneration of the generated half leaves it standing, and every figure SHALL name
a file that exists. This is the second half of design-fixes item 35, parked at plan time because
`scripts/design-catalog.ts` did not exist yet and hand-written sections would not have survived the first
regeneration; it landed on `main` during this flow's plan stage.

#### Scenario: a regeneration leaves the section standing

- **WHEN** `bun scripts/design-catalog.ts` runs after this change
- **THEN** the working tree is clean, and `#windows` is still there with its figures

#### Scenario: a figure names a real file

- **WHEN** `tests/design-catalog.test.ts` reads every `from` comment
- **THEN** each path it names still exists

### Requirement: The window rulebook is written down

The `lettuce-ui-conventions` skill SHALL hold a "Window types" section stating the ten rules, including
where a delete lives (an object's delete is a danger outline zone at the end of its form; a row's is a
`link danger` or a trash icon in the row), and `bun run check-docs` SHALL pass over it.

#### Scenario: A new window finds the rulebook

- **WHEN** an agent reads `lettuce-ui-conventions` before building a window
- **THEN** it finds the ten types, what each one's footer and width are, the confirmation rule, the save-model rule, and where a delete lives

### Requirement: A disabled primary keeps its rank

A disabled primary button SHALL render as the accent-filled control dimmed to the shared `--disabled`
value — still recognizably the footer's one filled answer — and SHALL NOT paint the ghost button's
surface-2 plate, so a form opened with its primary disabled still shows where the answer will be. A
disabled danger primary keeps the same rank in its own red; the quiet ghost keeps its gray plate and
spent ink.

#### Scenario: An unsaved form still shows its answer

- **WHEN** the New agent sheet opens with no name typed
- **THEN** Cancel reads as the quiet way out and Create, though disabled, is visibly the same filled
  primary shape it will become once the name is typed

#### Scenario: The state is drawn from tokens only

- **WHEN** the stylesheet is read for the rule
- **THEN** the dimming composes `--accent` with the shared `--disabled` value and names no literal,
  and `bun run check-tokens` reports no new raw value

### Requirement: A fact row reads its value from the row's end

A read-only label-and-value row SHALL keep its value at the row's end, right-aligned like the About
rows, and SHALL NOT render value flush against the label — the row is read as pairs, not as one glued
sentence.

#### Scenario: Default model no longer reads as one word

- **WHEN** no default model is set and Providers & models opens
- **THEN** the row reads `Model` at the left and `None` at the row's end beside the `Set` verb,
  and no `ModelNone` glue appears at any width
