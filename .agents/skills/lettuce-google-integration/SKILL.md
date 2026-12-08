---
name: lettuce-google-integration
description: 'lettuce Google integration mechanics: the google-mcp sidecar and its --permissions level table, the BFF''s OAuth consent invariants (scope narrowing revokes, a revoke is grant-wide, never revoke on reconnect), the google-policy and google-creds volumes and why they are never mounted into app-server, the curated gmail_/calendar_/tasks_/contacts_ mod tools and the pinned tools/list fixtures to refresh on a WORKSPACE_MCP_VERSION bump, token-loss detection and reconnect links, and the `SIGNIN=none` hole. Read before touching bff/src/google/, docker/google-mcp/, Settings → Google Workspace, or any OAuth scope level.'
---

# Google (Gmail, Calendar, Tasks, Contacts)

Loaded from `AGENTS.md`. The sidecar is reachable by anything in the container; what it may do is fixed in places no agent can change.

- **Google (Gmail / Calendar / Tasks / Contacts) is a sidecar whose access no agent can change.**
  Agents reach `http://google-mcp:8000/mcp` (`docker/google-mcp`:
  taylorwilsdon/google_workspace_mcp, pinned `WORKSPACE_MCP_VERSION`, under `supervisor.py`),
  listed in the shared MCP list while it serves. The `google` token gates all of it: with the
  token off, reapply and status run on effective settings (stored switch forced off, sidecar
  config and MCP-list entry out) while the stored client, switch and grant survive, and the
  settings save route 404s. Reaching it is not the control — agent shells
  reach everything. What it may do is fixed in three places no agent can touch:
  1. **The token's OAuth scopes.** The BFF runs the consent (`bff/src/google/`), asking for
     exactly the levels' scopes, never `include_granted_scopes`. Invariant: the token never
     holds a scope the policy does not want — narrowing a level **revokes** it, a consent that
     comes back wider is revoked unkept, and changing the OAuth client drops it. **A revoke is
     grant-wide** — it kills every refresh token this client issued, so a same-account
     reconnect must never revoke the old token first (it did, on prod 2026-09-28; story:
     docs/upstream-notes.md#google-revoke-on-reconnect-2026-09-28). Widening waits for a
     reconnect; meanwhile the sidecar runs at what the grant covers (`coveredPermissions`,
     which also handles scopes unticked on Google's consent screen).
  2. **workspace-mcp's `--permissions`**, which filters its tool list by the same scopes.
     `bff/src/google/policy.ts` mirrors its level → scope table (`auth/permissions.py`) —
     re-verify on every version bump. The supervisor also removes `start_google_auth` (else any
     agent can mint a consent link), sets `WORKSPACE_MCP_DISABLE_LOCAL_FILES=true`
     (**load-bearing**: without it tools accept server-side `file_path`, and an agent could
     mail itself `/creds`; since 2.9.0 one of those tools is a Google *contact* photo, so it
     gates an upload path too), and launches from a clean env so no `WORKSPACE_MCP_*` fallback
     widens it.
  3. **The allowed recipients list** (Settings → Google Workspace, `allowedRecipients` in
     `sidecar.json`; empty = no restriction). Enforced **inside the workspace-mcp process**,
     because a BFF-side check — the curated tools, `mcp_call_write`, `approval: "ask"` — is one
     `curl google-mcp:8000/mcp` away from skipped. `launch.py` (what the supervisor runs instead
     of the `workspace-mcp` script; it refuses to start without `LETTUCE_ALLOWED_RECIPIENTS`)
     installs `recipient_guard.py` on `google_auth_httplib2.AuthorizedHttp.request`, the one call
     every credentialed request goes through, batches included. It reads what Google would act
     on: every To/Cc/Bcc of a `messages.send` raw message (so reply-all and forwards are
     covered), a filter's `forward`, event attendees, and who a calendar patch/delete/RSVP/move
     notifies (for those it GETs the event behind the URL first). Anything else mutating that
     Gmail or Calendar shape is refused, so a version bump that adds an endpoint fails closed. The connected account itself is
     always allowed. Its tests run in the image build (`docker/google-mcp/tests/`, also built by
     CI's `image` job) against the installed version — on a `WORKSPACE_MCP_VERSION` bump, also
     re-read which mutating calls `gmail/` and `gcalendar/` make.

  Both live on the `google-policy` / `google-creds` volumes, mounted by `bff` and `google-mcp`
  **only — never mount them into `app-server` or `channel-gateway`.** The token file is
  workspace-mcp's own format (`<email>.json`, `LocalDirectoryCredentialStore`); single-user
  mode uses the first file it finds, so connecting clears the directory first. The supervisor
  polls `sidecar.json` and restarts on change; disabled means nothing listens.

  **`SIGNIN=none` is the hole.** Agent shells share the BFF's namespace, and `none` mints a
  session for whoever asks, so one of them can `curl 127.0.0.1:8080/auth/login` and hold a
  session. Google writes are therefore refused whenever `config.signin === "none"`
  (`googleWritesAllowed`) unless `GOOGLE_ALLOW_INSECURE_SIGNIN=true`. Every **other** setting
  (MCP list, Codex, agents) is still writable that way under `none` — a known gap, not fixed
  here. Every other method signs the visitor in first, so an agent cannot mint itself a session. The OAuth callback is gated by its single-use `state`, not the
  cookie, so a `GOOGLE_OAUTH_REDIRECT_URI` on another origin (localhost) works.

  Limits by design: the sidecar holds one policy for every agent (a per-agent *boundary* would
  need per-agent containers; the Agent tab's Tools section narrows who is *offered* what, see the
  `lettuce-per-agent-tool-access` skill), and allowed tools still combine — without an allowed
  recipients list, Calendar `full` can invite any address, which mails them even with Gmail
  read-only. Email content is prompt-injection input either way, and the list guards the
  account's identity, not data: agent shells still have open egress.

  **A token Google stops accepting is kept, marked lost — never silently dropped.**
  `google/lost-access.ts` recognises Google's own refusals (`invalid_grant`,
  `Token Expired/Revoked`, no credentials) in the curated tools and in `mcp_call` on the
  Google server, records `grant.lostAt` (`markLost`), and answers the agent with reconnect
  links built on `PUBLIC_ORIGIN`: `/api/google/reconnect` (GET, session- and write-gated —
  mints a consent `state` and 302s to Google) and `/?settings=google`
  (`lib/settings-link.ts`). Settings → Google Workspace leads with "Access lost for …" and a Reconnect
  button; opening it re-checks with Google (`checkIfDue`, at most every 5 min), and a refresh
  that works again clears `lostAt`. The `accessNotConfigured` mis-mark incident and the full
  design: docs/upstream-notes.md#google-token-loss-story.
- **Agents use Google through native tools, not the skill** (`bff/src/google/tools.ts`, the
  `lettuce-google-tools.mjs` mod): `gmail_search`, `gmail_read`, `calendar_events`,
  `calendar_freebusy`, `tasks_list`, `contacts_list`, `contacts_get` (reads, never ask) and
  `gmail_send`, `gmail_draft`, `calendar_event`, `calendar_out_of_office`, `tasks_update`,
  `task_lists_update`, `contacts_update` (writes, `approval: "ask"`). Each is a compact schema
  mapped onto one workspace-mcp tool — its own
  schemas are large (`manage_event` has 32 parameters) and would ride in every turn's prefill.
  **The quiet defaults are the contract**, because upstream is loud where the recipient policy
  refuses: an RSVP sends `send_updates: "none"` unless the caller insists (it otherwise mails every
  attendee) and a move never notifies at all — a move that asks to notify would only pass the guard
  when every address it notifies is on the list, so the curated tool does not offer it; a
  delete sends `only_if_no_attendees: true` until the caller passes `ignore_attendee_guard`,
  `calendar_out_of_office` pins `auto_decline_mode: "declineNone"` and never offers the decline
  mode at all (upstream declines every conflicting invitation, which mails each organizer), and
  `tasks_list` always passes `max_results` (default 200) because upstream silently caps at 20 and
  signals the cut only as a page token no caller can use. `task_lists_update` maps `rename` to
  upstream's `update`; its `delete` and `clear_completed` are refused at the `tasks:manage` level
  although the OAuth scope is identical — level-gated actions, so the description says so.
  **Access control is unchanged:** a curated tool is registered only if the tool it maps to is
  in the sidecar's current `tools/list`, which `--permissions` and the granted scopes already
  filter, so read-only Gmail never shows `gmail_send`. `user_google_email` never reaches the model
  (the bridge hides it) and nobody else passes it either: the supervisor always runs the sidecar
  with `USER_GOOGLE_EMAIL` set to the grant's address, and workspace-mcp fills the parameter from
  that env and patches its own schemas so it is not required — which is the only safe shape, since
  its single-user mode returns no credentials for an address it has no credential file for instead
  of falling back to another user. The mappings are pinned
  by a recorded `tools/list`
  (`bff/src/google/fixtures/workspace-mcp-<version>.{full,readonly}.json`, captured by running
  the pinned image alone with `--transport streamable-http --single-user --permissions
  gmail:full calendar:full tasks:full contacts:full --disabled-tools start_google_auth`, env
  `WORKSPACE_MCP_HOST=0.0.0.0`, **`WORKSPACE_MCP_DISABLE_LOCAL_FILES=true`** (what the supervisor
  always sets — see below), a dummy client **and `USER_GOOGLE_EMAIL` set to any address** —
  listing needs no token; repeat with every level `readonly` for the second file). **A freshly recorded pair
  is not formatter-clean**: finish with `bunx biome check --write bff/src/google/fixtures`, or the next
  flow's first `flow check` fails in `lint` over two JSON files — the committed pair is clean, so a red
  `lint` after a re-record is the new recording, not the tooling. Recording
  without that env is the trap: every tool then comes back *requiring* the account and the fixture
  pins a requirement the deployment never has, which reads as a breaking upstream change. A test
  asserts no listed tool requires it, and another that no listed tool offers a server-side
  `file_path` — which holds only because the recording sets `WORKSPACE_MCP_DISABLE_LOCAL_FILES`, the
  flag that keeps `manage_contact`'s photo `file_path` off the deployed tool list as well.
  `google/tools.test.ts` checks every mapped tool,
  argument and read/write marking against the fixture. **Refresh the fixture on every
  `WORKSPACE_MCP_VERSION` bump.** The 2.1.0 → 2.5.0 bump moved none of what the policy
  mirrors — `auth/permissions.py` (the level table, and `SERVICE_DENIED_ACTIONS`),
  `auth/credential_store.py` (the token file an existing grant is stored in) and the CLI flags are
  byte-identical from 2.1.0 through 2.9.0 except the one row below, so a connection survives the
  upgrade; diff those three files between the two images to know whether a future bump needs a
  reconnect. What 2.5.0 did
  move: `create_calendar` became `manage_calendar`, which also shares a calendar over the Calendar
  ACL API, and the guard does not model `calendars/<id>/acl` — so sharing is **refused** while an
  allowed-recipients list is set; and Gmail now builds sends and drafts the way Gmail web does, so
  a send is the test of the guard's address parser, not an optional extra. What **2.9.0** moves:
  no tool renamed or removed (112 names, and the recorded 35/19 pair alike), credential store and
  denials unchanged — but `auth/scopes.py` added `contacts.other.readonly` to the
  `contacts:readonly` level **in 2.7.0**, for `search_contacts source: "other"`. `policy.ts` does
  not mirror that row (it says why in its header): the tool does not require the scope at call time,
  nothing curated passes `source`, and mirroring it would make every existing Contacts grant read
  as covering nothing — Contacts dark until a reconnect, for a parameter no caller sends. Upstream
  also went additive-only where we touch it: Gmail sends and drafts gained `priority`,
  `manage_contact` gained contact photos (`set_photo`/`delete_photo`, `photo_base64` and a
  server-side `file_path` the flag above hides), and `manage_event` gained a `move` action (with
  `only_if_no_attendees`). A move is modelled now: the guard reads the event behind
  `events/<id>/move`, lets a quiet one through, refuses one that would auto-decline whatever the new
  window now overlaps, and judges a notifying one by the addresses it notifies — so the old blanket
  refusal of moves, and the v0.54.8 changelog line saying it, no longer hold. `calendar_event`
  exposes the move, the RSVP answer and the guest guard, next to reply-all and Out of Office. What
  upstream added and nothing curated sends: Gmail `priority` and contact photos; that is a change of
  its own. The trap this leaves: our table is now **narrower**
  than upstream's, and the sidecar filters with upstream's — so the day a listed tool starts
  *requiring* `contacts.other.readonly`, it will be offered and fail. That is the moment to mirror
  the row and say in the changelog that Contacts needs a reconnect. Everything else Google
  offers (labels, filters, focus time…) is reachable through the MCP
  bridge.

  **What a sidecar bump can and cannot be proven against on a dev box.** With no OAuth client and no grant on
  either creds volume, the honest live pass is: the image reports the new version, Settings → About shows it,
  the Google pane still renders, and the guard's unit tests pass inside the built image
  (`docker/google-mcp/tests/`, also run by CI's `image` job). A real grant, a real read, and one send
  through the recipient guard are always the operator's own pass. Say which of the two you ran — do not let a
  container-only pass read as the grant-bearing one.
