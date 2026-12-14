# feature-profiles

## Purpose

`COMPOSE_PROFILES` is the app's one feature list: the same comma-separated string that decides which
containers Compose creates also decides which integrations the app offers, which Settings sections exist, and
which worker routes will answer. Some of its tokens are real — `google`, `search`, `telegram`, `slack`,
`whatsapp` and `cloudflared` each put a container on the machine, the three channel tokens the same
`channel-gateway` container between them — and four are virtual (`codex`, `claude`, `pi`, `images`): they
start nothing, they gate behaviour only, and toggling one is a Settings flip rather than a rebuild. A stored
Settings switch is never the whole answer on its own: what is enabled is the token **and** the switch,
enforced at every availability decision, so dropping a token turns an integration off wholesale without
destroying the configuration that was saved under it.

## Where it lives

- `bff/src/config.ts` — `profileList()` (read from `LETTA_MODE`, which `docker/compose.yml` passes through from
  `COMPOSE_PROFILES`), `hasProfile` (exact comma-delimited token match), `readFeatures`
  (`web`⇐`search`, `google`, `codex`, `claude`, `pi`, `images`, `telegram`, `slack`, `whatsapp`) and
  `enabledFeatureNames` (the boot log's `Features:` line, derived from the flags so no flag can be left off it).
- `bff/src/index.ts` — `features` in the authenticated `/api/status` payload, the connect-time
  `reapplyCodexSettings` / `reapplyClaudeSettings` calls carrying `profileEnabled`, and every route
  registration handed its token (`channelsEnabled` for `telegram`, `slack` and `whatsapp`, `searchEnabled`,
  `imagesEnabled`, `codexEnabled`, `claudeEnabled`, `profileEnabled: () => config.features.google`,
  `featureEnabled: () => config.features.pi`).
- `bff/src/index.ts` `renderAllMods` — the mod renders that fold token AND stored switch together (web tools,
  pi tools, image generation), which is how "off" reaches the agent's tool list.
- `bff/src/web-tools/routes.ts`, `bff/src/google/routes.ts`, `bff/src/codex/routes.ts`,
  `bff/src/claude/routes.ts`, `bff/src/channels/routes.ts`, `bff/src/images/routes.ts`, `bff/src/pi/routes.ts`
  — each refuses the routes that configure or dispatch with 404 `… is off: COMPOSE_PROFILES` while its token is
  absent; the read routes (a settings `GET`, run history) stay open, which is the pattern, not an oversight —
  though `bff/src/pi/routes.ts`'s `piEnabled` comment says "everything here", which overstates what the gate
  covers. `bff/src/channels/routes.ts` checks the token of the channel a request names, so one shared service
  is still gated per channel.
- `bff/src/google/service.ts` — `effective()` and `profileEnabled`: token off means the stored settings render
  as disabled while the stored file is left alone.
- `docker/codex/shim-core.mjs` / `claude-shim-core.mjs` — `isEnabled(settings)` gates execution on
  `lettuce.json`'s `enabled: true`, with `--version` exempt; `CODING_MARKER_PATH` (`/opt/lettuce/features`)
  records what the image actually carries.
- `docker/compose.yml` — `profiles: ["google"]`, `["search"]` (searxng + ddg-mcp),
  `["telegram", "slack", "whatsapp"]` (the one channel-gateway), `["cloudflared"]`; no service declares
  `codex`, `claude`, `pi` or `images`.
- Web: `web/src/lib/features.ts` (`featureEnabled` — absent flags mean on), `settings-sections.ts`
  (`SECTION_FEATURE`, `visibleGroups`, `isSectionVisible` — one token per section, which is why **Telegram**
  ⇐ `telegram`, **Slack** ⇐ `slack` and **WhatsApp** ⇐ `whatsapp` are three sections rather than one shared
  **Channels** pane; the rail's **Channels** group is a heading over them, never a gate of its own),
  `tabs.ts` (`runsEnabled`), `web/src/tabs/RunsTab.tsx`, and `web/src/components/AgentToolsSection.tsx`.

## Upstream boundary

- Compose owns which containers exist; this spec is about what the BFF and the UI do with that fact.
  The tokens no service declares are invisible to Compose beyond a warning about unknown profiles,
  which is expected and harmless.
- Whether a coding worker actually runs is enforced in the app-server container by the `codex` /
  `claude` shims reading their settings file, not by the BFF: the BFF only writes `enabled: false`
  into that file when its token is off. Every image built from today's Dockerfile bakes both CLIs, so
  the token has not been a build choice for a while — the marker exists to catch an image older than
  that change.

## Requirements

### Requirement: COMPOSE_PROFILES is the single feature list, matched on exact comma-delimited tokens

The BFF SHALL read its feature flags from the profile list passed through as `LETTA_MODE`, and a token
SHALL match only as a whole comma-delimited entry.

#### Scenario: A token that is a substring of another

- **WHEN** the list is `cloudflared,searchy` and the app asks whether `search` is on
- **THEN** it is off — `searchy` is not `search` — and the web tools, SearxNG and ddg-mcp stay
  unconfigured
- **AND** `…,codex,…` in the same string enables the Codex worker flag exactly as its own entry would

#### Scenario: Nothing set at all

- **WHEN** `COMPOSE_PROFILES` is unset, so `LETTA_MODE` defaults to `local`
- **THEN** every flag is off: no web tools, no Google, no coding workers, no Telegram, and Settings
  shows none of their sections

### Requirement: Real tokens start containers; virtual tokens gate behaviour only

`google`, `search`, `telegram`, `slack`, `whatsapp` and `cloudflared` SHALL be declared as Compose profiles and
create their sidecars — the three channel tokens all declaring the one `channel-gateway`, so any one of them
alone is enough — while `codex`, `claude`, `pi` and `images` SHALL declare no service and gate runtime
behaviour alone.

#### Scenario: Dropping a token is the off switch for a sidecar

- **WHEN** the `search` token is removed and those containers are removed with it
- **THEN** the web tools are off wholesale whatever their stored switch says, and the Settings section
  is gone — nothing outside the profile list keeps a dead backend configured

#### Scenario: Enabling a coding worker needs no rebuild

- **WHEN** the operator adds `codex` to the profile list (or flips the Settings switch) and restarts the BFF
- **THEN** the worker's Settings and run routes answer again with no image rebuilt, because both coding
  CLIs are in every app-server image and the token decides only whether runs are permitted
- **AND** Compose's warning about a profile no service declares is expected, not an error

#### Scenario: Either channel token brings up the gateway

- **WHEN** the profile list carries `whatsapp` alone, or any other single channel token, or several of them
- **THEN** Compose creates exactly one `channel-gateway` container in every case, and each channel's own routes
  and its own rail row answer only for the tokens present

### Requirement: The feature flags ride the authenticated status payload, and absent flags mean everything is on

`GET /api/status` SHALL report the flags as `features` to a signed-in session, and the web SHALL treat
a payload with no `features` field as all features on.

#### Scenario: An older BFF answers a newer client

- **WHEN** the status payload carries no `features` key
- **THEN** every gated section, list and row is shown rather than hidden — hiding UI the server actually
  supports is the worse failure
- **AND** when the field is present, each flag is honoured exactly as reported

#### Scenario: What an anonymous caller sees

- **WHEN** a signed-out browser polls `/api/status`
- **THEN** it gets `access`, `signin` and `setup_required` and no `features` at all, so the sign-in
  screen renders and the deployment's feature set is not public

### Requirement: A token off closes what configures and dispatches, never the record

While a feature's token is absent the BFF SHALL answer 404 with `<feature> is off: COMPOSE_PROFILES` on
the routes that write that feature's settings, and SHALL keep answering the routes that read stored
settings and past runs, so switching a feature off at the profile level never hides what already ran.

#### Scenario: A coding token off, reads still open

- **WHEN** `codex` is not in `COMPOSE_PROFILES` and a browser asks `GET /api/codex/settings` or
  `GET /api/codex/runs`
- **THEN** both answer from the BFF's own store — the stored switch reads `enabled: false`, because the
  connect-time reapply wrote it — while `PUT /api/codex/settings` answers 404
- **AND** `claude` and `pi` follow the same shape, and `/api/status`'s `coding_installed` still lists both
  CLIs because the image holds them whatever the token says

### Requirement: The UI hides what the deployment cannot configure

The web SHALL drive its hidden surfaces from `features` alone, so the navigation and the Settings list
cannot drift from what the BFF will accept.

#### Scenario: Settings sections that would only fail

- **WHEN** a feature's token is off
- **THEN** its Settings section appears nowhere — not in the rail, not in the phone's chips — because
  its save route answers 404 anyway, and a deep link to it falls back to the first visible section

#### Scenario: Runs lists and the Tools chip

- **WHEN** `codex`, `claude` and `pi` are all off
- **THEN** the Runs pane is not offered at all, and with one of them on only that worker's list renders
- **AND** the Agent tab's Tools chip shows only the families whose token is on, so an operator is never
  offered a switch for a worker this deployment does not have

### Requirement: Effective-enabled is the token AND the stored switch, enforced where availability is decided

A stored Settings switch SHALL count only while its token is on, and the conjunction SHALL be applied
at each place availability is rendered — in the mods the agent sees, in what the browser is told, and
in what the routes accept.

#### Scenario: Web tools with the search token off

- **WHEN** the stored web-tools switch is enabled and `search` is absent
- **THEN** `renderAllMods` writes the web-tools mod with `enabled: false`, so `web_search` and
  `fetch_webpage` are absent from agents' tool lists rather than present and failing
- **AND** saving the switch returns 404 `Web search is off: COMPOSE_PROFILES`

#### Scenario: Image generation and Remote Pi

- **WHEN** the `images` token is absent, or `pi` is absent while the stored switch is on
- **THEN** the `generate_image` / pi tool specs are not rendered into any mod, and their routes answer
  404 — a tool that cannot act is worse for the agent than no tool at all

### Requirement: With the google token off, the stored setup survives and everything renders disabled

The Google service SHALL apply the token as a gate over the stored settings rather than overwriting
them, so status, sidecar configuration and serving all run on the gated copy while the file on disk
keeps what the operator saved.

#### Scenario: The token comes back

- **WHEN** the `google` profile is dropped, the stack runs that way for a while, and the token is added
  again
- **THEN** the previously saved endpoint, client and switch are exactly as they were, because the token
  only forced `enabled` false in the effective view
- **AND** while it is off, `PUT /api/google` answers 404 and the status reports the integration as
  disabled whatever the stored switch says

### Requirement: A coding token off makes the shims refuse, without losing the saved worker config

On connect the BFF SHALL re-render the Codex and Claude settings files from what is stored, writing
`enabled: false` when the token is absent, so the worker refuses to run inside the app-server container
while its endpoint, model and key survive intact.

#### Scenario: A handoff to a switched-off worker

- **WHEN** the `codex` token is off and an agent invokes the `codex` command on PATH
- **THEN** the shim reads `lettuce.json`, finds `enabled` not `true`, prints that Codex workers are
  disabled and exits without starting a worker or calling a model
- **AND** `codex --version` still prints the version, because reporting a version is not execution

#### Scenario: Re-enabling is one flip

- **WHEN** the token returns and the BFF reconnects
- **THEN** the reapply writes the stored settings back with their endpoint, model and key, and the same
  Settings switch that was already saved makes the worker run again

### Requirement: A token that the image cannot honour is reported, not assumed

The BFF SHALL read the install marker the app-server image writes and log when a coding token is on but
the marker does not list that CLI, since a token is no longer evidence of what the image carries.

#### Scenario: A stale image behind a live token

- **WHEN** `codex` is in the profile list but `/opt/lettuce/features` does not name it
- **THEN** the connect log says the CLI is enabled by `COMPOSE_PROFILES` but not installed in the image
  and names the rebuild, rather than letting the first handoff fail silently
- **AND** an image predating the marker says so too, as the one case where nothing can be verified
