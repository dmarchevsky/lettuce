---
name: lettuce-ui-conventions
description: 'lettuce UI conventions that are ours: the window rulebook (Window types — width by what a window holds, one footer shape, ConfirmSheet for every confirmation, PopoverMenu for every dot-dot-dot menu, Segmented for every view switch, one save model per Settings section, two error styles, one wording per empty state, where a delete lives); BFF-kept pin/archive lists and the one AgentMenu; agent faces (AvatarSheet, AgentAvatar, --agent); the desktop rail (agent rows, folding pin, panes, Settings door), the conversation drawer (pinned column or peek, hover borrow, its Rename/Archive/Delete… menu), the phone bottom bar; secondary panes, .pane-close and Back; viewers that borrow a pane; the Settings pane vs the Agent tab; the band status light; chip boxes instead of native checkboxes. Read before building or touching any sheet, dialog, menu or pane — Sheet, ConfirmSheet, PopoverMenu, Segmented, NavRail, Sidebar, Switcher, AvatarSheet, AgentToolsSection, settings-sections.ts or tabs.ts.'
---

# Agent list, navigation and settings UI conventions

## Pin, archive and the agent menu

- **Pinning and archiving are ours** — the app-server sets pins only at creation (`create_agent.pin_global`)
  and its `hidden` flag marks subagents (hidden agents leave `agent_list`), so never borrow it. The BFF keeps
  two id lists (`bff/src/agents/id-list.ts`: `pinned-agents.json`, `archived-agents.json` on `bff-data`;
  `GET /api/agents/flags`, `PUT /api/agents/{pins,archived}/:id`; archiving unpins). Archive only hides:
  crons, memory and conversations carry on. Entries of deleted agents are not pruned.
- `use-agents` returns agents pinned-first; rail, bar and drawer hide archived ones, and only the phone
  switcher brings them back ("archived agents (N)") — desktop has no way back yet.
- **One `AgentMenu`** (Edit, Pin, Archive, Delete) for the phone switcher, rail avatars (right-click) and
  switcher rows; viewport-fixed (agent surfaces scroll in clipping boxes); closes on Back, Escape, outside
  press. `.switcher-menu` uses rail row scale (30px, 12.5px) at the mouse and fingertip scale under
  `(max-width: 899px), (pointer: coarse)`.

## Faces

- **One sheet, one component.** The choice — tint, glyph, or a picture (uploaded or drawn), never two (the
  BFF refuses a pref carrying both) — lives on `bff-data`, so every device agrees. **Every** surface renders
  it through `AgentAvatar`, the only caller of `tintFor`/`initialOf`: picture → glyph → letter of the name,
  with the letter kept behind a picture for when it cannot load (an empty disc reads as broken).
- One `--avatar-face` (28px) sizes the face on the rail (both widths), the switcher, the band and the phone
  header, so folding never resizes an agent; only the picker's 40px preview is its own size (its small twin
  follows the token).
- `AvatarSheet` **stages** its pick into the caller's draft (Agent → General, the New agent form) and writes
  nothing itself. Glyphs: `web/src/lib/avatar-glyphs.ts` (144, ≤ Emoji 13 for older iPhones). Pictures:
  `bff/src/agents/avatar-library.ts`, content-addressed; the **browser** resizes to 128px webp (no BFF
  rasteriser; webp keeps transparency).
- **`--agent`** is declared at `:root` and set per agent wherever its work renders: on each rail row, and on
  `.messages` from `resolveAvatar` (`App.tsx` → `MessageList`), so the answer rail, name and narration rule
  match the face. `ui-check` asserts the rail colour equals the header face.

## Desktop rail (`NavRail`)

`web/src/lib/tabs.ts` is the pane list both nav surfaces share; both stay mounted and CSS picks one, so
`ui-check` reads state at either width.
- `--rail-w` (184px). Top: the `AGENTS` head row (group word, **collapse pin** in its right corner), one
  face+name row per agent, `＋ New agent`. The agent block fills the room above the panes and scrolls on its
  own. Then the panes (Chat, Files, Tasks, Runs, Agent) above the foot. No More.
- **Every slot is one `--rail-row` (30px, glyph then word, left-aligned)**; the agent row is the one exception
  at 32px (a 28px face with corner marks needs air).
- Each agent row is a `.rail-agent-row` wrapping the row button and a `.rail-agent-more` (a button cannot hold
  a button) — quiet until hover/focus, opening the same `AgentMenu` as right-click; hidden in the folded strip.
  ui-check reads the open agent from `.rail-agent.active[data-agent-id]`.
- **Foot cell**: **⚙ Settings** (`.rail-door` / `.rail-settings-cell`) — a worded door, gone while Settings is
  open. Then the rail lists Back, the sections under group words, and **☰ Conversations** (`.rail-all`).
- **The pin folds the main rail** to `--rail-w-collapsed` (56px): words hide, glyphs grow to 28px on 36px rows,
  agent rows too (faces already 28px), `title` carries the word; persisted per device
  (`lettuce:rail-pin-expanded`, default expanded). The Settings rail never folds (a list of words needs the
  column), so folding re-applies only when a non-Settings pane is up.
- **`.rail` is two components:** `nav.rail` (navigation) and the transcript's tool-rail (`MessageList`,
  `PiRunSteps`). Scope rules as `.entry .rail` and `nav.rail`; an unscoped `.rail` leaks both ways
  (`styles.css` comments both).

## Conversation drawer (`Sidebar`)

- Chat's drawer holds conversations only (the rail is the agent list). Its head (`.panel-owner`) names the
  agent and `N conversations` (count omitted while unknown); the pin sits in that row's right corner on the
  rail pin's metrics (shared `.col-pin`).
- **Pinned** = a grid column (`--rail-w`); **unpinned** (default, localStorage) = a **peek** over the
  transcript with a shadow (`--drawer-w`), put away by an outside press or by choosing something in it.
- **The band's agent name (`.where`) is the drawer's toggle**: it opens, hides, and unpins in one click
  (`aria-pressed` = visibility). A secondary pane puts the drawer away. It stays **mounted** when hidden — its
  polling fills `activeScopes`, which lights a responding agent's avatar.
- **Hover borrow**: resting on an avatar (120ms, mouse only) shows that agent's list in the same drawer
  (`previewId` + `onPreviewAgent`, lists from `use-agent-conversations.ts`), read-only (no archive, no rename),
  with the New button reading `New conversation with X`. Only while the drawer is **unpinned** and Chat is the
  pane; a pane change or pin click clears it; the drawer holds it while the pointer is inside (`onHold`), and a
  press or pointer-out restores. Avatar to avatar is one gesture: the pending close never runs and the next
  list replaces at once (the 120ms prices an opening only). The **open** agent's own avatar is never borrowed:
  resting on it means "my own list back" (`onOwnAvatar`: peek open, full verbs, New button).
- Conversation verbs: a hover-revealed `.conversation-archive` glyph beside the ⋯ on desktop, the ⋯ alone on
  a phone; archived conversations return via the centred `.sidebar-archived` link. Counts for other agents
  come from `useAgentStats`, fetched when the switcher opens.
- The ⋯ menu is Rename, Archive, Delete… — one `ConversationMenu` for the rail drawer and the phone
  switcher, so the two cannot drift, and the ⋯ stays the **only** route to the verb: nothing about deleting
  a conversation is a swipe or a long-press. `Delete…` deletes nothing itself; it closes the menu and the
  caller opens `DeleteConversationSheet`, which echoes the title (never typed — a title is long and
  duplicated often), says memory and the other conversations survive, and says the transcript leaves the
  disk on the next restart. A responding conversation keeps its row enabled and gets the reason with
  Delete disabled (`…is still answering here, and deleting cannot stop it`), because the refusal is the BFF's, not the
  list's. Deleting what is open lands on another conversation of that agent's, as deleting an agent does.

## Phone (below 900px)

- Rail and drawer are `display: none`; the **bottom bar** (`BottomBar`) is navigation: equal slots — Chat,
  Files, Tasks, Runs (only where a coding worker is deployed; it carries the running count), the agent's own
  pane, **Settings last** — five slots without a worker, never padded. No More, no avatar.
- **Chat also opens the conversation list**: pressed while reading the chat it toggles the switcher.
  `.switcher` stops `calc(var(--bar-h) + safe-area)` above the foot so the bar stays pressable; sheets from
  inside the list cover it.
- The header's left corner shows the agent's face (`.where-avatar`, hidden from 900px, plus the responding
  dot), opening the same switcher as the name. Identity lives in the header; the bar is panes only.

## Panes, Back and viewers

- **Picking an agent keeps the pane** (Files stays Files) — an avatar answers *who*, not *where*. On Chat it
  opens the drawer; the open agent's own avatar jumps back to Chat.
- A kept pane **follows the agent**: `App` anchors to that agent's most recent conversation when a secondary
  pane is open with none selected; Files resets its root to the **agent's workspace, not null** (a child's
  effects run before its parent's, so null let the old `cwd` be recaptured); `use-conversation` clears `cwd`
  with no scope.
- **Runs is per-agent**: owner = the workspace a run ran in (`bff/src/runs/attribution.ts`; a coding worker
  inherits its launcher's cwd `/work/<agent-id>`). Its one control, top right, is `show all` / `<agent> only` —
  a look, never stored, reset on agent switch. Runs with no owner (cron/channel workers in `/work`) show only
  under `show all`, as `no agent`.
- A secondary pane has a fixed **corner close** (`.pane-close`, top-right under the band's hairline, the
  sheet's glyph) meaning back to Chat; the band names the pane; `.main.closable` pads `.pane-bar` clear of it
  (`ui-check` proves it). The pane owns the phone's **Back** at the
  BackStack floor (`useBackToClose` in `App`): Back returns to Chat; sheets and menus close first.
- **A full-screen viewer borrows the pane**: `PiSessionPanel` renders in the pane's place with a `.pane-bar`,
  keeps `.closable` and Back, and closing restores the pane it came from (the chat draft survives in
  localStorage; scroll does not). It is opened by callbacks (`onOpenRun`, `onOpenPiRun`), never an
  `<a href="/?tab=runs&run=…">` (that reloaded the page); `?run=` deep links resolve on boot. Its transcript is
  the conversation's vocabulary on a tinted surface (`.pi-session` around `.messages`); multi-capture threads
  mark segments with `.pi-run-boundary` (wrap-friendly) and an invisible `.pi-run-end`, so *go to run 2* lands
  on what run 2 last said.

## Band status

The band's right cluster is one clickable status light: `.topbar-status.light` (`deriveLinkStatus`) wears a dot at
every width, words where they fit, and the whole slot opens the `Responding now` sheet. While turns run,
`N responding` (`.topbar-status.busy`) **replaces** the light; the signed-out pill outranks both. No Settings
glyph in the band — the door is a rail row.

## Settings pane vs Agent tab

(The split rule itself is AGENTS.md *Facts*.)
- **Agent** tab (`web/src/tabs/AgentTab.tsx`) chips: exactly `General/Tools/Secrets/Reflection/Skills/Memory`.
  General = name, model, model call limit, avatar, base system prompt, compaction mode, delete. Tools is a chip
  (`web/src/components/AgentToolsSection.tsx`) because its record is keyed by `agent_id`; its family row
  carries a `For this agent` group word (two stacked chip bars read as one level).
- **Settings** (`web/src/tabs/SettingsTab.tsx`) is a **pane** (`tab === "Settings"`), never a modal. The rail is its section list; a phone gets wrapping chips with
  short names. `web/src/lib/settings-sections.ts` is the one registry — `label` (title and rail row), `short`
  (chip), icon, compose-token gate. Feature-gated sections render from `features` and hide from both rail and
  chips (`visibleGroups`). The open section is App's, per device; no default.

## Window types

Every window the app opens is one of ten types — **menu sheet, picker, form, confirmation, notice,
document sheet, blocking dialog, popover menu, full-screen overlay, pane** — and the type answers the
questions a new screen would otherwise re-decide. `Sheet.tsx`'s own doc comments carry the width and
footer rules in full; `web/design-system/catalog.html`'s `#windows` section shows one specimen of each
type. The rules:

1. **A confirmation is a sheet, never `window.confirm`** — `ConfirmSheet`, or `useConfirmation()` when the
   caller only has a question and an action (`ask({ title, body, run })`, render `{element}`). Amber
   `p.warning small` of what is lost, one quiet line of what survives, `Cancel · button danger`. A
   question whose exits are not Cancel-and-delete says so (`Keep editing · Discard` in `FileViewer`).
2. **A popover menu is `PopoverMenu`** — the caller hands it the ⋯ button's `DOMRect` and items only. The
   shell owns Back, Escape, the outside press that ignores the anchor, focus on the first enabled item, and
   ArrowUp/Down/Home/End. It is fixed to the viewport (a list clips an absolutely positioned box), so the
   caller scrolls the row into view **before** reading the rect. `App`'s Escape guard names
   `.switcher-menu` so one press closes the menu and not the pane under it.
3. **A view switch is `Segmented`** — `role="group"` of buttons, the current one `aria-current="true"` (plus
   `.active`, which is what the sheet reads). Never `role="tab"`: nothing here wires panels, so nothing here
   may promise `aria-selected`. It takes `className` so the row *is* the pane bar
   (`className="pane-bar section-tabs"`) instead of sitting inside a second wrapper.
4. **The width tier follows what the window holds**, never its longest line: `compact` (480) for a window
   that asks (notice, confirmation), omitted **standard** (560) for a menu or an ordinary form, `spacious`
   (880, with `fill` for a document). A form with roomy fields is standard; squeezing it to 480 is a bug in
   the tier, not in the field. Below 900px every sheet is full width, so this is desktop-only.
5. **A footer has one shape**: an action that is neither dismissal nor decision first with
   `className="… leading"`, then the quiet way out (`button ghost`), then **exactly one** filled `button`.
   A destructive primary is `button danger`; a destructive that should not be mistaken for the answer is
   `button danger outline leading` (`ModelEditSheet`'s Remove). A menu, a notice, and any run you cannot
   act on have **no footer** — a footer with no verb in it is one. A **disabled primary keeps its rank**:
   the accent fill dimmed to `--disabled`, never the ghost's gray plate — the one-filled-answer promise
   holds from the first frame of a form that opens invalid.
6. **A live run's Stop sits in the leading slot of the sheet that can honour it** — the subagent's, as
   `button danger outline leading`. The sheets whose run has no cancel verb (Claude, Codex, task, Remote
   Pi) keep no footer, because a Stop that cannot stop anything is worse than no Stop; adding one needs a
   BFF cancel first.
7. **One save model per Settings section, decided by what it edits** (the operator's call, LET-39): a list
   of separate objects applies at once (providers, MCP servers, skills — each row names one object); a
   switch-only section applies at once **and says so** (web search, notifications); a record the server
   holds as one object drafts **everything** behind one Save, the enable switch included, and the Save
   appears only while the draft differs, with "Unsaved changes" beside it (Codex, Claude, Remote Pi,
   Images, Google, Telegram, Agent → General — `isDirty(draft, settings)`, the `PiSection` shape). Verbs —
   Connect, Revoke, Test, pair — take neither model; that is why Google reads mixed and is not two models.
8. **Two error styles, by where the failure is**: a pane's failure is `p.warning small` with a way to retry
   (`GoogleSection`, `TelegramSection`, `WebToolsSection` all look alike now); a sheet's refusal goes through
   its `status` line above the footer, never a line of its own (`ConfirmSheet`'s `status`,
   `ProviderFormSheet`'s `error`). Nothing paints a `bad pad` box any more.
9. **One empty state, one wording per state**: a full sentence in `p.muted pad`, and the same state reads
   the same everywhere — `No agent selected. Pick one from the agent list.` is that sentence in all five
   panes that need it. No one-word empties ("No matches", "Empty").
10. **A list pane that does not poll offers a refresh** in its pane bar (`FilesTab`, `TasksTab`);
    `RunsTab` has none because it polls, and says so where the button would be. The refresh is one
    affordance and one verb whose accessible name reads `Refresh <thing>` — never `Reload`, and only a
    literal page reload (sign-in) keeps the word. The shape follows the bar: in a bar that already carries
    worded links (Tasks, Files, Memory) it is the unlabeled glyph whose `title` names it; in a bar where
    it would float alone (Providers, MCP servers, Global skills) it carries the words beside the
    glyph, like the section's other verb. The one slow refresh also says what it is doing in the
    `.pane-status` line (Providers' `Refresh models`). **A pane bar holds verbs, never the tally of a list that has a title** — that
    number rides the title's `.count` (Tasks' scheduled count, Settings' `Installed`); a pane whose
    list carries no title may let its bar say what the list is (`MemoryTab`'s file count).
    **A pane names itself**
    with `h3.pane-title` under `useWide()` — the band already names it on a phone, so stacking a second
    title there is noise; on desktop the word is the pane's fuller name (`Workspace files`), not the band's
    word twice.

**Where a delete lives**: an object's delete is a `danger outline` zone at the end of its own form
(`Agent → General`'s delete agent), a row's is a `link danger` or a trash glyph in the row
(`TaskRow`, the file list) — and either one opens a `ConfirmSheet`, never a native dialog. A delete that
names the thing in prose (`DeleteConversationSheet`) is the same shell with its own words.

## Section bodies

Every Settings section is built from the same parts, in this order — the grammar Providers & models grew
first and now every one of the fifteen Settings sections follows (`settings-sections` spec):

- **`.pane-title`** the section's own name (desktop; the phone's chips say it), then **`.pane-bar`** only where
  the section has verbs — verbs only, never a count.
- **`.pane-status`** is the one line a section *reports* (what a refresh found, what a check ran, what a test
  drew), and **one group shows one of them at a time**: when two answers compete, the actionable one is said
  and the other waits (Image generation holds its sampler hints while the endpoint field holds something
  unsaved). A failure is `p.warning small` with a `Try again` link beside it. A reported fact is never bare
  `p.small pad` text, and never a `p.small` line with an inline `<strong>`.
- **Groups**: one or more `<section className="pane-section">`, each opening with
  **`.pane-section-title`** — an uppercase group word, its number in a **`.count`** span — with its
  **`.section-copy`** prose directly under the title, then its rows. `.pane-section` carries the hairline
  between groups; the first has none. Every group is named, including in a section with one group; a field
  with no heading above it is the failure mode this rule exists to stop. **One exception:** where the pane
  title *is* the group word — a section that configures a single thing and is named after it (Settings →
  Telegram, Settings → Slack) — the section opens with one untitled group of `.section-copy` plus its switch
  row and may close with one `.section-copy` tail after the last group. The rule's point survives: no `.field`
  sits above no heading, and the channel is said once rather than twice.
- **The rail's group words are headings, never gates.** `GLOBAL_SECTION_GROUPS` files every section under
  exactly one header (CORE, TOOLS, CHANNELS, ACCESS, APP) while each section keeps its own compose token:
  `visibleGroups` filters the rows first and then drops a header left with nothing under it. The channel
  panes share `CHANNELS` because they are one kind of thing, so the next channel is a row under that header —
  not a merged pane, and not a header standing over an empty gap (`web/src/lib/settings-sections.test.ts`
  holds both claims).
- **A hairline means a boundary, never a row's trim.** One rule between two groups, one rule between the rows
  of one `ul.list`, and **no rule under a group's last row** — the next group's rule *is* that line, and
  drawing both is the double the eye reads as a mistake. Two bars stacked above one body (the phone's chips
  over a section's own bar) rule once between them (`nav:has(+ .pane-bar)`); a status line is a bar — a left
  rule and a tint, never a box. `scripts/ui-check.ts` `doubledRules()` measures a pane's rules and fails the
  run when two of them meet across one gap.
- **Rows, one kind per job**: a switch or pick-many row is `ToggleRow`/`MenuRow` in a `.menu-list`; a typed
  control is `label.field` with its hint as **`.field-help`** (not a paragraph of the group); a read-only
  fact is `ul.list > li.row-between.pad` — its value at the row's end, right-aligned like the About
  rows (`.row-value-end`), never flush against its label ("ModelNone" is the failure this stops);
  a row naming an object with verbs is `li` + `.row.static` with
  `link`/`link danger` at its right end; a pasteable example is `pre.tool-args.pad-x`.
- **Actions**: one **`.button-row`** per group — the dirty-gated Save and its `Unsaved changes` marker live in
  that row, and a section never stacks two one-button blocks.
- **Loading and empty** are one `p.muted.pad` sentence ending in a full stop.

`.section-note` is **not** a Settings heading any more; it remains the heading over a pane that is one list
(Runs' two list groups). Where a form *sheet* needs these headings, `.sheet-body .pane-section-title` drops
the group margin instead of patching it inline.

## Controls

- **Tools families are chips-with-a-box** (`.chip-pair`: Google, Codex, Claude, Remote Pi): the box allows or
  blocks immediately; the chip opens a pane, which has its own **Save** when it has several fields (Remote Pi's
  host/workdir).
- **No `<input type="checkbox">` anywhere** (`ui-check` asserts 0): state is ARIA + class — `aria-pressed` with
  `.menu-row-box.on` for menu rows, `role="checkbox"` + `aria-checked` with `.chip-check.on` for chip boxes.
- **A phone chip is the section's own word shortened, never a synonym** (`Notifications`, not `Push`) —
  the registry's `short` in `settings-sections.ts`.
- **`New` starts a document you then fill** (agent, conversation, task, file); **`Add` configures a row
  onto something** (provider, MCP server, variable). Both were already the usage; the rule keeps the next
  verb from coin-flipping.
- **The density rung is named**: desktop controls 26px / menu rows 28 (`--control-h`, `--menu-row-h` in
  `tokens.css`), restored to 40/44 for touch; the phone floor is not a style choice and `ui-check` pins
  both rungs.
- In a pane that is one list, `.section-note` is the **heading** over the list and explanatory prose is
  `.section-copy`; a `p.warning` carrying `.section-note` renders banner text at heading weight. Inside a
  Settings section both roles belong to **Section bodies** above.
- A pane whose groups are **different shapes** groups each in `.pane-section` — see **Section bodies**.

## Design system

- **Values live in `web/src/tokens.css`** (imported first by `web/src/styles.css`): colour, radius, density
  with its touch values, and the type (`--text-*`, `--glyph*`, `--font-mono`), spacing (`--space-*`) and
  elevation (`--shadow-*`, `--scrim*`, `--ring`) scales. New CSS uses them; a raw colour, font size or px
  spacing is a value the audit will flag (`bun run check-tokens`, `bun run design-audit`).
- **`web/design-system/catalog.html`** renders every token and the controls of every pane from the app's own
  markup; a new control is added there in the flow that adds it (`bun run design-audit --coverage` shows
  what it still lacks). The avatar palette (`web/src/lib/agent-tint.ts`) is data, not tokens.
  `web/design-system/README.md` has the audit, the one-offs and the migration order.
