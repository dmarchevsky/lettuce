# google-workspace

## Purpose

Gmail, Calendar, Tasks and Contacts reach the agents through one sidecar — a pinned workspace-mcp run
under a supervisor — and this capability is everything that decides how far it may go: the level table
that maps "readonly" to real OAuth scopes, the consent the BFF runs so the stored token never holds a
scope the policy does not want, the recipient list enforced inside the sidecar process rather than in
the BFF, and the curated native tools that let an agent do the everyday jobs without carrying
workspace-mcp's own enormous schemas in every turn. It also covers what happens when Google stops
accepting the grant: the token is kept and marked lost, and the agent is told to send the user a
reconnect link instead of hunting for a sign-in tool it deliberately does not have.

## Where it lives

- `bff/src/google/policy.ts` — `PERMISSION_LEVELS` (workspace-mcp's own level → scope table for gmail /
  calendar / tasks / contacts), `IDENTITY_SCOPES`, `scopesForPermissions`, `coveredPermissions`,
  `narrows`, `permissionArgs`.
- `bff/src/google/oauth.ts` — PKCE consent: `buildAuthUrl`, `exchangeCode`, `refreshGrant`,
  `revokeToken`, `fetchAccountEmail`, `GoogleGrantRevokedError`.
- `bff/src/google/service.ts` — `effective()` (token-gated), `save`, `startConnect`, `finishConnect`,
  `disconnect`, `verify`, `markLost`, `checkIfDue`, `dropGrant`, and the `persist` order: settings file,
  sidecar config, MCP-list entry.
- `bff/src/google/settings.ts` — `GOOGLE_SETTINGS_FILE`, `GOOGLE_SIDECAR_FILE`,
  `credentialFileName`, `allowedRecipients`, `renderSidecarConfig`, `isServing`.
- `bff/src/google/tools.ts` — `CURATED_GOOGLE_TOOLS`, `availableGoogleTools`, `googleToolsHiddenAt`,
  `GOOGLE_TOOLS_MOD_PATH`.
- `bff/src/google/lost-access.ts` — `isGoogleAuthFailure`, `disabledApi`, `reconnectUrl`,
  `googleSettingsUrl`, `lostAccessMessage`, `googleErrorAnswer`.
- `bff/src/google/routes.ts` — `/api/google` (GET/PUT), `/api/google/connect|disconnect|verify`,
  `/api/google/reconnect`, `/api/google/oauth/callback`, the sidecar `/health` probe.
- `bff/src/google/fixtures/workspace-mcp-<version>.{full,readonly}.json` — the recorded `tools/list` the
  mappings are asserted against (`bff/src/google/tools.test.ts`).
- `docker/google-mcp/` — `supervisor.py` (polls `/policy/sidecar.json`, `--permissions`,
  `--disabled-tools start_google_auth`, clean env, `WORKSPACE_MCP_DISABLE_LOCAL_FILES=true`,
  `USER_GOOGLE_EMAIL`), `launch.py`, `recipient_guard.py`, `tests/test_recipient_guard.py`.
- `docker/compose.yml` — the `google-mcp` service (`profiles: ["google"]`, `google-policy:/policy:ro`,
  `google-creds:/creds`), `WORKSPACE_MCP_VERSION`, `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`,
  `GOOGLE_OAUTH_REDIRECT_URI`, `GOOGLE_ALLOW_INSECURE_SIGNIN`.
- Web: Settings → Google Workspace (levels, client, allowed recipients, Connect / Reconnect / Disconnect).

## Upstream boundary

- workspace-mcp (`taylorwilsdon/google_workspace_mcp`) is a pinned third-party sidecar, used unmodified.
  We rely on its `--permissions` filtering its own tool list by the granted scopes, its single-user
  credential store (`<email>.json`, first file found), and its reading `USER_GOOGLE_EMAIL` so the model
  never supplies an account. `bff/src/google/policy.ts` mirrors its level table and must be re-verified
  on every `WORKSPACE_MCP_VERSION` bump; it differs from upstream in exactly one row, recorded in the
  level-table requirement below.
- Google is the authority on the grant: it decides which scopes a consent returns, honours only the
  scopes the token carries, and can revoke access from the account side at any time. A revoke is
  grant-wide — it kills every refresh token that account issued to this client.
- The one-WebSocket rule (`bff-session-multiplexing`) is why the sidecar's config and the token reach
  their volumes over the BFF's own mounts and file channel rather than anything the agent can touch;
  why those volumes are never mounted into `app-server` is `state-and-deployment`'s rule.

## Requirements

### Requirement: Access is a per-service level, and the level to scope table is workspace-mcp's own

The policy SHALL be one level per service — gmail, calendar, tasks, contacts, or off — and the BFF
SHALL ask Google for exactly the scopes that level implies plus the identity scopes, while the sidecar
SHALL be launched with the matching `--permissions` arguments, so the same table decides both the token
and the tool list. Upstream's rows are used verbatim except that `contacts:readonly` deliberately does
not ask for `contacts.other.readonly`.

#### Scenario: A read-only Gmail level offers no send

- **WHEN** the operator sets gmail to `readonly` and connects
- **THEN** the consent asks for `gmail.readonly` only (plus identity), the sidecar is launched
  `--permissions gmail:readonly …`, and `gmail_send` is not among the agent's tools

#### Scenario: The owner unticks a scope on Google's screen

- **WHEN** the consent comes back with fewer scopes than the levels asked for
- **THEN** the sidecar is configured at the highest level the grant actually covers
  (`coveredPermissions`), so it does not list tools the token would fail on

#### Scenario: A level the sidecar does not know

- **WHEN** a stored or submitted level is not one of that service's levels
- **THEN** the save is refused rather than rendered into `--permissions` the sidecar would ignore

#### Scenario: Contacts read-only asks for the read scope only

- **WHEN** the operator sets contacts to `readonly` and connects
- **THEN** the consent asks for `contacts.readonly` plus identity and not `contacts.other.readonly`,
  because no curated Google tool searches Google's unsaved "other contacts" (the general bridge
  can pass that parameter, and Google refuses the call without the scope), the sidecar does not
  require the scope for its contacts reads, and asking for it would leave every existing Contacts
  grant short of what the level implies — hiding the tools until a reconnect

### Requirement: The stored token never keeps a scope the policy does not want

When the policy narrows, the OAuth client changes, or a consent returns wider than the current policy
allows, the BFF SHALL revoke the grant and clear the credential files, and it SHALL say so — including
when Google does not confirm the revoke.

#### Scenario: An operator lowers a level

- **WHEN** calendar is changed from `full` to `readonly` while a grant is held
- **THEN** the token is revoked, the credential directory is cleared, the grant record is dropped, and
  the response carries the warning to remove access by hand if Google did not confirm

#### Scenario: A consent comes back too wide

- **WHEN** the exchanged token carries scopes outside the policy that was in force when consent started
- **THEN** that token is revoked immediately, the stored grant is cleared rather than left looking
  connected, and the user is told to connect again

#### Scenario: The policy only widens

- **WHEN** a service level is raised and no stored scope exceeds what the policy now wants
- **THEN** the token is kept; the sidecar keeps running at the level the grant covers until a reconnect
  asks for the wider scopes

### Requirement: A reconnect to the same account never revokes the old token first

Because a Google revoke kills the whole grant, `finishConnect` SHALL replace a stored credential of the
same account without revoking it, and SHALL revoke only a credential belonging to a different account.

#### Scenario: Widening access by connecting again

- **WHEN** the operator connects the same Google account a second time to widen access
- **THEN** the old credential file is deleted and replaced, no revoke is sent, and the new token
  refreshes on its first use

#### Scenario: A different account is connected

- **WHEN** the new grant's address differs from the stored credential's
- **THEN** the previous account's token is revoked (a failure is logged, not fatal) and the credentials
  directory ends holding exactly one file

### Requirement: The allowed-recipient list is enforced inside the sidecar process

An allowed-recipients list, when set, SHALL be enforced by a guard installed inside the workspace-mcp
process at the one call every credentialed request makes — covering every To/Cc/Bcc of a send, a
filter's forward, event attendees, and who a calendar change or event move notifies — and
an unrecognised mutating Gmail or Calendar request SHALL be refused (`recipient_guard.py`). A BFF-side
check SHALL NOT be the control.

#### Scenario: A send outside the list

- **WHEN** an agent tries to send to an address that is not allowed
- **THEN** the request is refused by the guard before Google sees it, whatever path the call took —
  curated tool, `mcp_call_write`, or a direct request to the sidecar URL

#### Scenario: A version bump adds an endpoint nobody modelled

- **WHEN** the upgraded sidecar exposes a mutating call the guard does not recognise
- **THEN** the guard refuses it rather than letting it through, and the guard's own tests run in the
  image build against the installed version

#### Scenario: No list is set

- **WHEN** `allowedRecipients` is empty
- **THEN** no restriction applies — which is why a grant that can invite attendees can mail any address
  even with Gmail read-only

#### Scenario: A move that notifies nobody is not a mail

- **WHEN** an agent moves an event to another calendar and notifications are off, which is what the
  curated tool sends
- **THEN** the guard allows it: the move changes which calendar owns the event and addresses nobody

#### Scenario: A move that would notify is checked like any notified change

- **WHEN** the same move asks to notify
- **THEN** whoever the event would notify is checked against the list and the request is refused when
  one of them is off it, with the retry that changes the event without telling anyone

### Requirement: The sidecar listens only when the policy says so, and its configuration is unreadable by agents

The supervisor SHALL start workspace-mcp only from a readable, enabled `/policy/sidecar.json`, SHALL
launch it with a clean environment plus `WORKSPACE_MCP_DISABLE_LOCAL_FILES=true` and
`--disabled-tools start_google_auth`, and SHALL restart it within seconds of the file changing; with the
file absent, unreadable or disabled, nothing SHALL listen.

#### Scenario: The policy is switched off

- **WHEN** the stored switch is turned off
- **THEN** the sidecar's config says disabled, the supervisor stops serving, the shared MCP-list entry
  is removed, and no curated Google tool remains registered

#### Scenario: An agent tries to mint its own consent link

- **WHEN** an agent looks for a tool that starts Google sign-in
- **THEN** `start_google_auth` is not in the sidecar's tool list, and its server-side `file_path`
  options are refused, so it cannot attach a file it chose (such as the credentials directory) to a mail

#### Scenario: A change lands while a client is connected

- **WHEN** the operator saves new levels in Settings → Google Workspace
- **THEN** the sidecar restarts with the new `--permissions` within seconds, and the BFF re-reads its
  tool list a few times over the next half minute instead of once

### Requirement: The curated Google tools exist only where the grant allows them

The mod SHALL register a curated tool only when every workspace-mcp tool it maps onto is in the
sidecar's current `tools/list`, and those mappings SHALL be asserted against a recorded `tools/list`
fixture per pinned version, refreshed on every `WORKSPACE_MCP_VERSION` bump.

#### Scenario: A read-only grant changes the tool list, not just its behaviour

- **WHEN** Gmail is granted read-only
- **THEN** `gmail_send` and `gmail_draft` are absent from the agent's tools rather than failing when
  called

#### Scenario: A sidecar upgrade renames a tool

- **WHEN** a bumped workspace-mcp renames or removes a tool a curated tool maps onto
- **THEN** the fixture test fails locally instead of shipping a tool that errors at call time, and the
  refreshed pair is the record of what the new version lists

#### Scenario: The account address never reaches the model

- **WHEN** an agent inspects or calls any Google tool
- **THEN** no parameter asks for the account — `user_google_email` is hidden from the schema and the
  sidecar runs with `USER_GOOGLE_EMAIL` set to the granted address

### Requirement: A token Google refuses is kept, marked lost, and answered with a reconnect link

When a Google call comes back with one of Google's own auth refusals (`invalid_grant`,
`Token Expired/Revoked`, no credentials), the BFF SHALL record the loss on the stored grant and answer
the agent with a message telling it the user must reconnect — with links — and SHALL NOT silently drop
the grant; a refresh that later works SHALL clear the mark.

#### Scenario: Access stopped working mid-week

- **WHEN** a Gmail call fails with `invalid_grant`
- **THEN** the agent is told it cannot fix this itself, not to look for `start_google_auth`, and to give
  the user `<PUBLIC_ORIGIN>/api/google/reconnect` (or `/?settings=google`), and the loss is recorded
- **AND** Settings → Google Workspace then leads with the account and a Reconnect button

#### Scenario: The loss was recorded in error

- **WHEN** Settings → Google Workspace is opened (which re-checks with Google at most every five
  minutes) and the refresh now succeeds
- **THEN** the lost mark is cleared and the pane reports the grant as healthy

#### Scenario: The real problem is a disabled API, not the token

- **WHEN** Google answers with `accessNotConfigured` for an API
- **THEN** the agent is told the sign-in is fine, not to ask for a reconnect, and given the console link
  for that API — and the grant is not marked lost

### Requirement: Google consent is authorised by its own single-use state

`GET /api/google/reconnect` and the OAuth callback SHALL be authorised by a single-use consent state of
their own rather than by a cookie alone, so a consent link cannot be replayed or completed by someone
who did not ask for it. (Refusing Google writes while the sign-in method authenticates nobody is
`access-and-signin`'s claim, not this one.)

#### Scenario: A reconnect link is opened

- **WHEN** a signed-in user follows `/api/google/reconnect` from their own browser
- **THEN** a single-use consent state is minted and the browser is sent to Google; when it cannot (signed
  out, writes refused, no client saved) it lands on Settings → Google Workspace, which says why
- **AND** Google's redirect back is accepted on its `state` alone, so a redirect URI on another origin
  still completes

### Requirement: The curated mail tools can reply-all, quote and forward

`gmail_send` SHALL accept `reply_all`, whose recipients the sidecar derives from the thread, and
`quote_original` (off unless asked), and `gmail_draft` SHALL accept `forward_message_id`, so the everyday
mail jobs need no general-bridge call. Addresses the sidecar derives itself pass the recipient guard
like any other (`bff/src/google/tools.ts`).

#### Scenario: Reply-all within the policy

- **WHEN** an agent replies to a conversation with `reply_all` and that thread's id
- **THEN** the derived To/Cc are the addresses the send carries, so one of them off the allowed list is
  refused before Google sees it

#### Scenario: Nothing is quoted unless asked

- **WHEN** a reply is sent without asking for the quote
- **THEN** the body carries only what the agent wrote

#### Scenario: A forward stays a draft until the user sends it

- **WHEN** an agent forwards a message it was asked to forward
- **THEN** it is saved as a draft — which mails nobody — and the user sends it

### Requirement: Mail reads keep links and arrive bounded

`gmail_read` SHALL keep the URLs a plain-text conversion would drop and SHALL cap how much of one message
arrives at a time, with a continuation the agent can follow, so a single long message cannot fill a
turn's context (`bff/src/google/tools.ts`).

#### Scenario: A link is actionable

- **WHEN** an agent reads a message whose HTML body carried links its text part did not
- **THEN** the links appear in what it reads

#### Scenario: A long body comes in pages

- **WHEN** a message body is longer than the page the tool asks for
- **THEN** the answer is capped and says where the next page begins

### Requirement: An agent answers an invitation without mailing anyone by default

`calendar_event` SHALL offer `action: "rsvp"` with a response and an optional note, and SHALL ask for no
notifications by default: upstream notifies everyone on an RSVP unless told otherwise, and the everyday
answer is a silent one (`bff/src/google/tools.ts`).

#### Scenario: A silent yes

- **WHEN** an agent RSVPs accepted without asking to notify
- **THEN** the attendee entry shows accepted and no mail leaves the account

#### Scenario: A note that would reach somebody off the list

- **WHEN** an RSVP carries a note and the event's organizer is not an allowed recipient
- **THEN** the guard refuses it, because the organizer sees the note, and names the retry without it

### Requirement: Event edits stay on the asked-for occurrence and refuse to delete a meeting

`calendar_event` SHALL pass `this_and_following` for an update to one instance of a recurring series and
SHALL default `only_if_no_attendees` on for delete, so an agent cannot delete an event with guests or
silently split a series it was not asked to split (`bff/src/google/tools.ts`).

#### Scenario: Deleting an event with guests is refused

- **WHEN** a delete is attempted on an event listing attendees besides the calendar owner
- **THEN** it is refused with the reason, and the retry that drops the guard is named

#### Scenario: A recurring series cannot be guarded

- **WHEN** the guard is asked of a recurring series
- **THEN** the delete is refused, because no one can check every instance of it, rather than the whole
  series going

#### Scenario: One instance onward

- **WHEN** an update says this and following on a recurring instance
- **THEN** the series is split at that instance and the earlier occurrences keep what they were

### Requirement: An event moves between calendars without notifying by default

`calendar_event` SHALL offer `action: "move"` with a destination calendar and SHALL default its
notifications to off, matching what upstream itself defaults for a move
(`bff/src/google/tools.ts`, `gcalendar`'s `manage_event`).

#### Scenario: Move an event to a personal calendar

- **WHEN** an agent moves one of the user's own events to another of their calendars
- **THEN** the event lands on the destination calendar and no attendee is mailed

### Requirement: An agent sets and clears an Out of Office window

A curated tool SHALL create, list and delete Out of Office events with **automatic declining pinned off**:
upstream defaults to declining every conflicting invitation, and a decline mails each organizer whose
meeting conflicts (`bff/src/google/tools.ts`, `docker/google-mcp/recipient_guard.py`).

#### Scenario: Away Monday through Wednesday

- **WHEN** an agent sets the user out of office for a range
- **THEN** a primary-calendar Out of Office event exists, auto-declining is off, and nothing is mailed

#### Scenario: Back at the desk

- **WHEN** the user says they are back
- **THEN** the agent lists the Out of Office windows and deletes the one it made

#### Scenario: Auto-decline is not on offer

- **WHEN** an agent looks for a way to decline conflicting invitations automatically
- **THEN** the curated tool has no such option, and asking for it through the bridge is refused while an
  allowed-recipients list is set

### Requirement: Task listings arrive complete and filtered

`tasks_list` SHALL ask for more than upstream's 20-task default and SHALL pass the due-window and hidden
filters, so a task list is not silently truncated and "what is due this week" is answered by the API
rather than by reading everything (`bff/src/google/tools.ts`).

#### Scenario: A list longer than twenty

- **WHEN** a task list holds more open tasks than the tool's page
- **THEN** they arrive up to the cap the tool states, instead of twenty and a token no caller can use

#### Scenario: Due before Friday

- **WHEN** an agent asks what is due by a date
- **THEN** the date window is sent to the API and not filtered by the model afterwards

### Requirement: Task lists are managed through a curated tool

A curated tool SHALL create, rename, delete a task list and clear its completed tasks, and its
description SHALL say which of those need the `full` level: upstream refuses `delete` and
`clear_completed` at `tasks:manage` while the OAuth scope is the same (`bff/src/google/tools.ts`,
`auth/permissions.py`'s `SERVICE_DENIED_ACTIONS`).

#### Scenario: A new list at the manage level

- **WHEN** the tasks level is `manage` and an agent creates or renames a list
- **THEN** the call goes through

#### Scenario: Deleting a list needs full

- **WHEN** the level is `manage` and an agent deletes a list or clears its completed tasks
- **THEN** it is refused as not allowed at that level, and offered once the level is `full`
