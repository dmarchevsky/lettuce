# conversation-deletion Specification

## Purpose

What it means to delete a conversation in Lettuce: the app-server protocol has no delete verb and upstream
has refused one, so deletion is the BFF's own operation — requested through a route the browser can reach,
enforced on every device, and completed on disk by the app-server container at its own start-up. This
capability says what is promised, what is refused, and what a delete must never touch.

## Requirements

### Requirement: A conversation can be deleted, and the deletion is not instantaneous

A conversation's ⋯ menu SHALL offer `Delete…` beside `Rename` and `Archive`, on desktop and phone, reachable
only by an explicit press on that row's ⋯ — never a swipe. The app-server protocol has no conversation
delete, so deletion SHALL be the BFF's own and SHALL never touch the one upstream WebSocket. The files SHALL
be removed in the app-server container's start-up, before its store first reads the tree, and the UI SHALL
say that rather than imply the bytes are gone at the press.

#### Scenario: Delete from the desktop drawer

- **WHEN** a person presses ⋯ on a conversation and chooses `Delete…`
- **THEN** a sheet names the conversation in bold, says removing its transcript cannot be undone, says the
  agent's memory and its other conversations are untouched, and says the transcript leaves the disk when
  Lettuce next restarts
- **AND** `Cancel` leaves everything alone and `Delete` is the only destructive button on the sheet

#### Scenario: Delete on a phone

- **WHEN** the same is done in the phone conversation list at 390px
- **THEN** the same menu, sheet and words appear, the row's ⋯ is the only way to the verb, and the bottom
  bar stays pressable under the list

#### Scenario: The files leave at the next start

- **WHEN** a conversation has just been deleted
- **THEN** its transcript directory is still on disk and a marker names it in the queue, and after the next
  app-server start both are gone

### Requirement: A conversation with a response in progress is not deleted

Deleting SHALL refuse a conversation the app-server reports as responding, decided on the BFF's whole-app-server
activity view so a scheduled or channel turn counts as busy, and the refusal SHALL be shown to the person.
Stopping the turn first is NOT offered, because upstream cannot cancel a local generation; the answer is to
wait, and the BFF re-checks on submit.

#### Scenario: A turn is running

- **WHEN** a person opens `Delete…` on a conversation the agent is still answering in
- **THEN** the sheet says the agent is responding and that deleting cannot stop it, and
  `Delete` is disabled

#### Scenario: Nobody was watching the conversation

- **WHEN** a cron- or Telegram-fired turn is in flight in a conversation no browser has open
- **THEN** deleting that conversation is refused all the same

### Requirement: A deleted conversation is gone from every device at once

The BFF SHALL keep the record of deleted conversations rather than the browser, so every device stops
listing the conversation immediately — live list, archived list and the borrowed list a hover opens — and
SHALL drop the live-only state it keeps for that conversation. Once the app-server no longer reports the
conversation and its removal has run, the record SHALL be retired: ids are handed out as *max surviving id
+ 1*, so a stale record must never hide a live conversation with a reused id.

#### Scenario: Two devices, one delete

- **WHEN** a conversation is deleted on the phone while a laptop shows it in the drawer
- **THEN** it is gone from both without a reload, and the device that deleted it falls to another
  conversation of that agent rather than a blank screen

#### Scenario: The id comes back

- **WHEN** the app-server restarts after the removal and a new conversation is created with the id the
  deleted one used
- **THEN** the new conversation is listed and openable like any other and nothing hides it

#### Scenario: A scheduled turn finishes in a deleted conversation

- **WHEN** a turn already running when the deletion was requested finishes
- **THEN** no notification is pushed for a conversation the person deleted

#### Scenario: A device that knows nothing about deletions

- **WHEN** a browser's list answer arrives before that tab has read the deletion record — a cold
  load, or a tab whose record fetch failed
- **THEN** the answer it is given already has the deleted conversation taken out of it, and a command
  typed into a stale tab is answered with a refusal rather than reaching the app-server

### Requirement: The removal takes only the conversation with it

The start-up step SHALL remove nothing but a validated direct child of the local backend's `conversations`
directory, named `base64url("conversation:<id>")`, one per queued request, and SHALL leave a marker whose
name cannot validate in place and log it. Agent memory — the memfs git repos under `memfs/<agentId>/memory`,
keyed by agent — SHALL never be in scope, and no browser-supplied string SHALL be able to name a path.

#### Scenario: The queue drains at start

- **WHEN** the app-server container starts with pending markers
- **THEN** each conversation directory it can validate is gone before the store reads it and its marker
  is replaced by a receipt for the same conversation, and a failed removal keeps its marker for the
  next start

#### Scenario: Memory survives

- **WHEN** a conversation is deleted and its removal runs
- **THEN** the agent's memory repository, its other conversations and the agent record are untouched

### Requirement: A browser reaches deletion only through the BFF's own routes

`POST /api/conversations/deleted` and `GET /api/conversations/deleted` SHALL sit behind the same session
gate as every other `/api/*` route, SHALL validate the conversation id — the `default` conversation is not
deletable — and SHALL add no command to the upstream allowlist. The queue SHALL be one marker file per
request, so the BFF and the start-up step never rewrite a shared file.

#### Scenario: No session, no delete

- **WHEN** an unauthenticated request posts a deletion
- **THEN** it is refused like any other API call and nothing on disk changes

#### Scenario: A stale tab tries to write

- **WHEN** a browser session sends any command naming a deleted conversation
- **THEN** the BFF refuses it with its own error and forwards nothing upstream

### Requirement: A drained marker becomes a completion receipt

Each queue marker the app-server's start-up step drains SHALL become a receipt in the queue
(`<name>.done`), whether the directory was removed or was already gone, instead of vanishing.
A failed or refused removal SHALL keep its marker queued. A receipt binds one conversation id to
its finished removal.

#### Scenario: The transcript is removed

- **WHEN** the start-up step removes a validated conversation directory
- **THEN** the marker is gone from the queue and a receipt of the same name takes its place

#### Scenario: The directory was already gone

- **WHEN** a marker names a conversation whose directory is no longer on disk
- **THEN** the marker becomes a receipt the same way

#### Scenario: The removal fails or cannot be validated

- **WHEN** a directory cannot be removed, or a marker name cannot validate
- **THEN** the marker stays queued and no receipt is written

### Requirement: A completed deletion is never queued again

The BFF SHALL retire a deletion record whose marker is absent while its receipt exists, and SHALL
consume that receipt. A record with neither marker nor receipt SHALL have its marker queued again:
its ask was interrupted before the queue saw it. No marker SHALL be queued for a removal the
start-up step already finished.

#### Scenario: The record retires at the next BFF start

- **WHEN** the BFF starts and finds a record with no marker but with its receipt
- **THEN** the record is dropped, the receipt is consumed, and the queue holds nothing for that id

#### Scenario: An interrupted ask still completes

- **WHEN** the BFF starts and finds a record with neither marker nor receipt
- **THEN** the marker is queued again, as before this change

#### Scenario: A leftover receipt is swept away

- **WHEN** the BFF starts and finds a receipt for an id it holds no record for
- **THEN** the receipt is removed, and a file whose name decodes to no conversation id is left alone

### Requirement: A reused conversation id carries no pending removal

When a record is dropped because a live conversation wears its id — a create response names it, or
a list answer lists it while its marker is gone and its receipt exists — the BFF SHALL remove any
marker and any receipt queued for that id. A queued removal may never outlive its record.

#### Scenario: A scheduled conversation wears a recycled id

- **WHEN** a scheduled task creates its conversation inside the app-server and that conversation
  gets a deleted conversation's id, so no create response reaches the BFF
- **THEN** the stale record retires once the id is listed again with its receipt in place, and no
  later start removes the live conversation

#### Scenario: Nothing is left against the new owner

- **WHEN** a record is dropped because a new conversation was created into its id
- **THEN** the queue holds no marker and no receipt naming that id, and a further restart keeps the
  new conversation on disk
