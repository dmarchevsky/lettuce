---
name: lettuce-google-integration
description: 'lettuce Google integration: the google-mcp sidecar and its --permissions levels, the BFF''s OAuth invariants (narrowing revokes, a revoke is grant-wide, never revoke on reconnect), the in-process recipient guard, google-policy/google-creds volumes never in app-server, the curated gmail_/calendar_/tasks_/contacts_ tools and their quiet defaults, the tools/list fixtures to re-record on a WORKSPACE_MCP_VERSION bump, token-loss detection, and the SIGNIN=none hole. Read before touching bff/src/google/, docker/google-mcp/, Settings → Google Workspace, or any OAuth scope level.'
---

# Google (Gmail, Calendar, Tasks, Contacts)

Agents reach `http://google-mcp:8000/mcp` (`docker/google-mcp`: taylorwilsdon/google_workspace_mcp, pinned
`WORKSPACE_MCP_VERSION`, run under `supervisor.py`), listed in the shared MCP list while it serves. Reaching it
is not the control — agent shells reach everything. The `google` token gates it all: off, reapply and status
run on effective settings (switch forced off, sidecar config and MCP entry out) while the stored client,
switch and grant survive, and the save route 404s.

## What it may do is fixed in three places no agent can touch

1. **The token's OAuth scopes.** The BFF runs consent (`bff/src/google/`) for exactly the levels' scopes,
   never `include_granted_scopes`. The token never holds a scope the policy does not want: narrowing a level
   **revokes**, a consent that comes back wider is revoked unkept, changing the OAuth client drops it.
   **A revoke is grant-wide** (kills every refresh token the client issued), so a same-account reconnect
   never revokes first (docs/upstream-notes.md#google-revoke-on-reconnect-2026-09-28). Widening waits for a
   reconnect; meanwhile the sidecar runs at what the grant covers (`coveredPermissions`, which also handles
   scopes unticked on Google's screen).
2. **workspace-mcp's `--permissions`** filters its tool list by the same scopes; `bff/src/google/policy.ts`
   mirrors its level → scope table (`auth/permissions.py`). The supervisor removes `start_google_auth` (else
   any agent mints a consent link), sets `WORKSPACE_MCP_DISABLE_LOCAL_FILES=true` (**load-bearing**: without
   it tools accept a server-side `file_path` — an agent could mail itself `/creds`, or upload it as a contact
   photo), and launches from a clean env so no `WORKSPACE_MCP_*` fallback widens it.
3. **The allowed-recipients list** (Settings → Google Workspace, `allowedRecipients` in `sidecar.json`; empty
   = unrestricted), enforced **inside the workspace-mcp process** — any BFF-side check is one `curl
   google-mcp:8000/mcp` from skipped. `launch.py` (run instead of the `workspace-mcp` script; refuses to start
   without `LETTUCE_ALLOWED_RECIPIENTS`) installs `recipient_guard.py` on
   `google_auth_httplib2.AuthorizedHttp.request`, which every credentialed request (batches included) passes.
   It reads what Google would act on: every To/Cc/Bcc of a `messages.send` raw message (reply-all, forwards),
   a filter's `forward`, event attendees, and who a calendar patch/delete/RSVP/move notifies (GETting the event
   first). A move is modelled: quiet passes, one that would auto-decline overlapped events is refused, a
   notifying one is judged by its addresses. Calendar ACL sharing (`calendars/<id>/acl`, via
   `manage_calendar`) is not modelled, so it is **refused** while a list is set. Any other mutating Gmail or
   Calendar shape is refused (fails closed on new endpoints). The connected account is always allowed. Tests:
   `docker/google-mcp/tests/`, run in the image build (and CI's `image` job).

Both live on the `google-policy` / `google-creds` volumes, mounted by `bff` and `google-mcp` **only — never
`app-server` or `channel-gateway`.** The token is workspace-mcp's own format (`<email>.json`,
`LocalDirectoryCredentialStore`); single-user mode takes the first file, so connecting clears the directory
first. The supervisor polls `sidecar.json` and restarts on change; disabled means nothing listens.

**`SIGNIN=none` is the hole**: agent shells share the BFF's namespace and `none` mints a session for anyone
(`curl 127.0.0.1:8080/auth/login`), so Google writes are refused under `config.signin === "none"`
(`googleWritesAllowed`) unless `GOOGLE_ALLOW_INSECURE_SIGNIN=true`. Every other setting (MCP, Codex, agents)
stays writable that way — a known gap. The OAuth callback is gated by its single-use `state`, not the cookie,
so a `GOOGLE_OAUTH_REDIRECT_URI` on localhost works.

**Limits by design**: one policy for all agents (per-agent offering: `lettuce-per-agent-tool-access`);
allowed tools combine (without a recipients list Calendar `full` can invite, so mail, anyone even with Gmail
read-only); email is prompt-injection input; the list guards identity, not data (shells have open egress).

**A token Google stops accepting is kept, marked lost.** `google/lost-access.ts` recognises `invalid_grant`,
`Token Expired/Revoked` and missing credentials in the curated tools and in `mcp_call` to the Google server,
records `grant.lostAt` (`markLost`), and answers the agent with reconnect links on `PUBLIC_ORIGIN`:
`/api/google/reconnect` (GET, session- and write-gated; mints a `state`, 302s to Google) and
`/?settings=google` (`lib/settings-link.ts`). Settings leads with "Access lost for …" and Reconnect; opening
it re-checks (`checkIfDue`, ≤ every 5 min) and a working refresh clears `lostAt`
(docs/upstream-notes.md#google-token-loss-story).

## Curated native tools

`bff/src/google/tools.ts`, the `lettuce-google-tools.mjs` mod — compact schemas, each mapped onto one
workspace-mcp tool (upstream's are large: `manage_event` has 32 parameters riding every prefill).
- Reads (never ask): `gmail_search`, `gmail_read`, `calendar_events`, `calendar_freebusy`, `tasks_list`,
  `contacts_list`, `contacts_get`. Writes (`approval: "ask"`): `gmail_send`, `gmail_draft`, `calendar_event`
  (incl. move, RSVP, the guest guard, reply-all, Out of Office), `calendar_out_of_office`, `tasks_update`,
  `task_lists_update`, `contacts_update`.
- **Quiet defaults are the contract**: an RSVP sends `send_updates: "none"` unless asked; a move never
  notifies (a notifying move passes the guard only if every address is listed, so it is not offered); a delete
  sends `only_if_no_attendees: true` until `ignore_attendee_guard`; `calendar_out_of_office` pins
  `auto_decline_mode: "declineNone"`; `tasks_list` always sends `max_results` (default 200 — upstream caps at
  20 with an unusable page token). `task_lists_update` maps `rename` → `update`; `delete` and
  `clear_completed` are refused at `tasks:manage` (same OAuth scope; level-gated, and the description says so).
- **Access control is unchanged**: a curated tool registers only if its target is in the sidecar's current
  `tools/list`. `user_google_email` never reaches the model: the supervisor sets `USER_GOOGLE_EMAIL` to the
  grant's address and workspace-mcp fills the parameter and drops it from `required` — single-user mode
  returns nothing for an address with no credential file.
- Not curated, but reachable through the MCP bridge: labels, filters, focus time, Gmail `priority`, contact
  photos.

## On a `WORKSPACE_MCP_VERSION` bump

- **Re-record the fixtures** with one command: `bun scripts/record-google-fixtures.ts` (pass a version to
  record one other than the compose pin). It builds the pinned `docker/google-mcp` image, runs a throwaway
  container per level with the documented flags and env (dummy client, `WORKSPACE_MCP_DISABLE_LOCAL_FILES=true`,
  and a `USER_GOOGLE_EMAIL` — without it every tool looks like it *requires* the account, and the address is
  embedded in every tool's defaults), speaks MCP over the container's HTTP transport, writes both JSON pairs
  under `bff/src/google/fixtures/` and runs biome over the directory. At an unchanged pin a rerun is
  byte-identical, so a bump's fixture diff is the bump. `google/tools.test.ts` checks
  every mapping, argument and read/write mark, that no tool requires the account, and that none offers a
  server-side `file_path`.
- **Diff `auth/permissions.py` (levels, `SERVICE_DENIED_ACTIONS`), `auth/credential_store.py` and the CLI
  flags** between images to know if a reconnect is needed. Measured on the wheels: the gmail/calendar/tasks
  rows, `SERVICE_DENIED_ACTIONS` and `credential_store.py` are identical 2.1.0 → 2.10.0, and 2.9.0 → 2.10.0
  moved no part of `auth/` (2.7.0's contacts-row widening below is the row that does differ across that
  span). 2.10.0's only change inside our recorded listing is optional parameters on `draft_gmail_message`
  (`action` defaults to `create`; its `priority` default became null and its `destructiveHint` true) and
  `send_gmail_message`'s `draft_id`; its draft calls are endpoints the guard already classifies —
  `PUT`/`DELETE drafts/*` quiet, `POST drafts/send` refused.
- **Re-read which mutating calls `gmail/` and `gcalendar/` make** for the guard, and send one real message
  through it (Gmail builds sends like Gmail web, so a send tests the address parser).
- **Known narrowing**: `auth/scopes.py` adds `contacts.other.readonly` to `contacts:readonly` (since 2.7.0, for
  `search_contacts source: "other"`); `policy.ts` deliberately does not mirror it (nothing passes `source`;
  mirroring would mark every existing Contacts grant as covering nothing). If a listed tool ever *requires*
  that scope, mirror the row and say in the changelog that Contacts needs a reconnect.
- **With no grant on a dev box**, prove only: image version, About, the pane renders, guard tests pass. A real
  grant, read and guarded send are the operator's — say which you ran.
