# skill-content-reading Specification

## Purpose

How a skill's own text reaches a browser. The list of skills is the BFF's own discovery (upstream publishes
no skill list outside a live turn), and until now it stopped at the front matter: the body of a `SKILL.md` —
the instruction an agent actually loads — had no way to the screen, because a browser can reach neither the
filesystem nor the app-server. This capability says what the reader promises, what the route that feeds it
refuses, and what too big and unreadable look like.

## Requirements

### Requirement: A skill row opens its full SKILL.md

Every skill in a skills list SHALL open a reader that shows that skill's own file: its front matter
rendered as metadata (every key the file carries, not a chosen subset) and its body rendered as markdown.
The reader SHALL be reachable from the row itself, with no separate icon to discover, and SHALL state whose
scope the skill is and which directory it was read from. The reader is read-only: nothing in this capability
writes to a skill.

#### Scenario: Global skills

- **WHEN** a person taps a row in Settings → Global skills
- **THEN** a reader opens over the list with the skill's name as its title, a `Global` tag and the skill's
  directory beside it, the file's front matter as a small metadata block, and the body below it as markdown
- **AND** the body is the file's own text, so a heading, a list or a fenced block in the skill renders the
  way the agent reading the file sees it

#### Scenario: A long description stops being the whole story

- **WHEN** the skill's `description` in the front matter is long enough that the row clamps it
- **THEN** the row keeps its one-line clamp, and the full description is in the reader's metadata block
  rather than in a second, weaker expansion of the row

### Requirement: Every scope a list can show is readable

The two skills surfaces share one row, so the reader SHALL cover every scope either can report — `global`,
`agent`, `project` and `bundled` — rather than global only. A row SHALL never look unreadable because of its
scope: a row with no readable body is a bug in this capability, not a state to work around.

#### Scenario: Agent → Skills

- **WHEN** a person taps a row in Agent → Skills, in any of the four scope groups
- **THEN** the same reader opens, tagged with that row's scope and pointing at that row's directory

#### Scenario: A bundled skill

- **WHEN** the row is a bundled skill, which exists only inside the app-server container
- **THEN** its body arrives over the one BFF-owned upstream connection, by the same access that already reads
  bundled skills to build the list, and the browser is told nothing about the app-server's address or
  credentials

### Requirement: A browser names a skill, never a path

The route SHALL take the skill's `id` and `source` (plus the same `agent_id`/`cwd` scope the list was taken
with) and SHALL accept no path of any kind. The file it reads SHALL be the one discovery resolved for that
`id` and `source`, checked lexically before any filesystem call and again after resolution: the resolved path
SHALL still sit inside a skills root. A refusal SHALL name what was refused without reading it.

#### Scenario: Traversal

- **WHEN** a request names a skill `id` such as `../../../etc/passwd`, an absolute path, or an id with a
  NUL byte
- **THEN** the answer is a refusal, no file outside the skills roots was read, and the response carries no
  part of any file

#### Scenario: A link that points out

- **WHEN** a directory inside a skills root is a link whose target is outside every allowed root (a
  `/root/.letta/skills/whatever` link to someone's private directory, say)
- **THEN** reading its body is refused, while the ordinary shape — a global skill linked to a real directory
  under `/work` — keeps working, because `skill_enable` links directories in by design and a "no symlinks
  here" rule would refuse every enabled global skill in the app

#### Scenario: A skill nobody was shown

- **WHEN** a request names an `id` that discovery does not report for that `agent_id` and `cwd`
- **THEN** the answer is 404, because the list the browser already has is the only set the reader can name

### Requirement: A body too big to show is cut and says so

The reader SHALL read at most 64 KiB of the file (front matter included, since that is what a read of the file
costs), SHALL cut at a character boundary rather than mid-sequence,
and — when the file was longer than what it sent — SHALL say so somewhere that cannot be scrolled past,
naming how much was shown and how big the file really is. Truncation SHALL NOT be silent, and it SHALL NOT
be an error: most of a large skill is worth more than nothing.

#### Scenario: An unusually large skill

- **WHEN** a skill's `SKILL.md` runs to hundreds of kilobytes
- **THEN** the reader shows its first 64 KiB and its status line says `Only its first 64 KB were read, of
  <size> in the file.` — the sentence counts the file, because that is the number the cap was applied to

### Requirement: A body that cannot be read says so where the body would be

When the file behind a listed skill is gone, is a dangling link, or cannot be read, the reader SHALL show a
clear inline statement naming the path it tried and the reason, rather than an empty pane, a spinner that
never ends, or a bare error toast. The list itself SHALL be unaffected — a skill that cannot be read is still
a skill that exists.

#### Scenario: A dangling global skill

- **WHEN** a global skill's link points at a directory that no longer exists, so the list still shows it but
  there is nothing to read
- **THEN** the reader opens, names the `SKILL.md` it tried, and says it could not be read

### Requirement: The body reads as the app's own markdown, with no new dependency

The body SHALL be rendered with the app's existing markdown renderer (`Markdown.tsx`: react-markdown with
GFM, deliberately no raw-HTML plugin, so no sanitiser and no new dependency), on the same document surface
the file preview uses, so a skill's body reads like a model's answer and like a file in the Files tab rather
than like a third thing.

#### Scenario: A skill with code blocks and tables

- **WHEN** the body contains fenced code, tables, and nested lists
- **THEN** they render with the app's own type scale and code styling, and nothing from the file can inject
  markup

### Requirement: The reader gets out of the way at both widths

The reader SHALL be dismissible by its own close glyph, by Escape, and by the phone's Back — and Back SHALL
close the reader before it leaves the pane. At 390px it SHALL occupy the full sheet, scroll in one place, and
overflow nothing sideways; at desktop width it SHALL be the app's document width and scroll in one place too.
A skill list row remains pressable afterwards, and `Disable` on a global skill still means disable, not read.

#### Scenario: Phone

- **WHEN** the reader is open at 390px on a long body
- **THEN** the sheet is full height, its document scrolls internally while the scope-and-path line stays
  visible, and Back or the ✕ returns to the list

#### Scenario: Desktop

- **WHEN** the same is done at 1280px
- **THEN** the reader is the app's document sheet, Escape closes it, and the list behind it is unchanged

### Requirement: The BFF's parser reads an empty frontmatter block the way upstream does

The BFF's skill reader and discovery read front matter through a port of upstream's parser
(`bff/src/skills/frontmatter.ts`). The port SHALL track upstream: since v0.34.118 a file opening with an
empty `---` block parses as empty front matter with its body stripped of the fences, not as a file with no
front matter, and the port SHALL answer such a file the way upstream answers it.

#### Scenario: An empty block parses as empty frontmatter

- **WHEN** a skill file's text opens with a `---` line immediately followed by a closing `---` line
- **THEN** the port returns an empty frontmatter object and a body that starts after the closing fence and
  holds no `---` line of its own, exactly as the pinned upstream package parses the same file
