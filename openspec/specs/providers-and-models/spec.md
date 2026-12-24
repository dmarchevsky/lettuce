# providers-and-models

## Purpose

Everything about *which model answers* is decided in two screens: Settings → Providers & models,
where the operator points the app at model endpoints they run or hold a key for, and the model
pickers (a conversation's runtime, an agent's default) where a handle is chosen. The BFF is the one
holding the app-server connection, so it is also the one that knows what is actually served right now,
which models each endpoint has been narrowed to show, and what a model that reports no capabilities of
its own can really do. This capability covers that surface plus the two runtime bounds that decide
whether a turn is allowed to keep calling the model: the per-agent model call limit the BFF enforces
itself, and the local provider timeout that bounds prefill and nothing else.

## Where it lives

- `bff/src/providers/routes.ts` — `GET|POST|DELETE /api/providers`, `POST /api/providers/models`
  (probe an endpoint), `PUT /api/providers/connection-models`, `GET|PUT|DELETE /api/model-caps`.
- `bff/src/providers/registry.ts` — `PROVIDER_TYPES` (local and cloud scoped types from pi-ai's own
  catalog) and `parseProviderBody`, which turns a form into a provider or refuses with a reason.
- `bff/src/providers/store.ts` — `ModelCapsStore`: the endpoints the operator added, the per-model
  capability declarations, and the per-connection set of models left out of the list. Keys are
  write-only; no route echoes one back.
- `bff/src/providers/sight.ts` — the BFF's mirror of what is served: which prefixes exist, which are
  connected (`connected.is_connected`), at which base URL, and what the whole list is even when a
  browser's copy is narrowed.
- `bff/src/providers/allowlist.ts` + `filterServedModels` in `bff/src/index.ts` — the narrowing applied
  to `list_models` frames on the way to browsers.
- `bff/src/agents/step-limit.ts` (`AgentStepLimitStore`, `GET|PUT /api/agents/step-limit/:agentId`,
  `/app/data/agent-step-limits.json`) and `bff/src/session/step-limit-watchdog.ts` (the enforcement).
- `bff/src/session/turn-usage.ts` — one `usage_statistics` delta per model step, which is what the
  watchdog counts.
- `bff/src/session/context-size.ts` — the declared context window behind the point where upstream
  compacts a conversation.
- `bff/src/session/context-watchdog.ts` — `ContextWatchdog` (fed by `turn_finished` frames),
  `isContextExhaustionError`, `effectiveContextLimit`, `CONTEXT_COMPACT_COOLDOWN_MS`; its ratio is
  `contextWatchdogRatio` in `bff/src/config.ts`, read from `CONTEXT_WATCHDOG_RATIO` (default `0.9`, `0`
  off, documented in `docs/CONFIGURATION.md`), and it measures against the smaller of that window and
  `context-size.ts`'s compact point.
- `docker/compose.yml` — `LETTA_CODE_LOCAL_PROVIDER_TIMEOUT_MS` for `app-server` (the default
  five minutes raised to thirty), and `LETTA_STREAM_STALL_STATUS_TIMEOUT_MS`, which is a different
  reconciler and unrelated to the LLM timeout.
- Web: `web/src/components/ModelPicker.tsx`, `ProvidersSection.tsx`, `ConnectionPickerSheet.tsx`,
  `web/src/lib/provider-registry.ts`, and the model field in `web/src/components/AgentGeneralSection.tsx`.

## Upstream boundary

- Model serving is entirely upstream's: the app-server owns `list_models`, `list_connect_providers`,
  `connect_provider` / `disconnect_provider`, `update_model`, the provider mod registration surface, and
  compaction against the window it is given. This spec describes what the BFF and the UI add on top.
- Upstream keys its own connections on the provider id and can hold exactly one per type, which is why
  a named provider of ours is registered by the providers mod rather than by `connect_provider`; a type
  whose catalog names models `vendor/model` (the hosted routers) is the exception and goes through the
  app-server's own connection because the mod cannot register an id containing `/`.
- Upstream's own turn cap (`execution_settings.max_turns` on `runtime_start`) rides the runtime a
  browser opens, so it would leave cron and Telegram turns uncapped — the reason the step limit is the
  BFF's.
- The timeout lives in upstream's local provider fetch (`LETTA_CODE_OPENAI_COMPATIBLE_TIMEOUT_MS`,
  `OPENAI_COMPATIBLE_TIMEOUT_MS` or `LETTA_CODE_LOCAL_PROVIDER_TIMEOUT_MS`, most specific first, with a
  stored `timeout` on the provider record outranking them); `createLocalProviderFetch` is dead code.
  See `.agents/skills/lettuce-runtime-and-ops` and `docs/upstream-notes.md#llm-timeout-internals`.
- **`update_model` is also upstream's window arithmetic, and neither of its two outcomes is the window
  this app derives.** For a switch to a *different* model handle it preserves the scope's current window
  (`contextWindowToPreserveForModelSelection` returns `undefined` unless the registry handle is
  unchanged — letta-code `src/agent/model.ts:379-387`); for a switch whose selected model carries a
  catalog window it writes that **raw** number into `context_window_limit` (`src/agent/modify.ts:486-503`
  → `:362-396`), which is a size, not a window, and arms compaction past the point where a request still
  fits. Both leave the scope's compaction point disagreeing with its own numbers, so the BFF re-tunes a
  scope whose switch **it relayed** — a switch made on another socket (the channel gateway's) never
  reaches it, and that scope is corrected by the sheet's verb instead. We do not patch upstream.

## Requirements

### Requirement: A provider is a named endpoint the operator adds in Settings

Settings → Providers & models SHALL add a provider as a named endpoint with a handle prefix of its
own, so two endpoints of one type can coexist and every model behind it is addressed
`<prefix>/<model>`.

#### Scenario: Add a local endpoint

- **WHEN** the operator adds a provider of a local type (llama.cpp, Ollama, LM Studio, an
  OpenAI-compatible endpoint), names it, and points it at a reachable base URL
- **THEN** the provider is saved, the providers mod is re-rendered and reloaded, and its models appear
  in the model pickers under the name's slug as prefix
- **AND** a name that cannot become a handle prefix, a base URL that does not start with `http(s)://`,
  or a provider with no model picked is refused with the reason, not a 500

#### Scenario: A prefix already spoken for

- **WHEN** the new provider's prefix already belongs to another provider of ours, or to a connection the
  app-server already has live
- **THEN** the save is refused with 409 and says which one already answers to that name

#### Scenario: Keys are write-only

- **WHEN** the operator opens the provider list or the edit form
- **THEN** no route returns a stored API key or header value — the list carries `hasKey` and header
  names only, and leaving the key field blank on an edit keeps the stored key
- **AND** a probe of an endpoint sends the key in the POST body, never in a URL

### Requirement: What an endpoint serves is learned by probing it and by the live connection

The operator SHALL be able to ask an endpoint what it serves, before saving it and again afterwards, and the
served list of a live connection SHALL come from the app-server's own model list rather than from what a
browser last asked for. A fetch SHALL replace the candidate list with what the endpoint answers **now**: an
id the endpoint no longer lists SHALL be shown separately as no longer served, unticked, and SHALL NOT be
silently kept.

#### Scenario: Test before saving

- **WHEN** the operator hits the form's endpoint verb — **Fetch models** — while adding or editing a provider
- **THEN** the BFF asks that endpoint directly and lists its models as the candidates, split into ids a named
  provider can register and ids it cannot, ticking the ids that will be published if the form is saved as it
  stands
- **AND** a failed probe answers with what the endpoint said and leaves the list that was already there
- **AND** a model the operator had left out stays left out: the fetch ticks everything served **except** what
  they held back on purpose

#### Scenario: An id the endpoint stopped serving

- **WHEN** the form edits a provider whose stored list holds a model the endpoint no longer lists
- **THEN** that model is listed under **No longer served**, unticked, saying that saving stops offering it,
  and it is not among the ids the save publishes

#### Scenario: Only a connected endpoint offers its catalog

- **WHEN** the browser asks to narrow the models of a connection type the app-server does not currently
  hold live
- **THEN** the request is refused with 409 `<prefix> is not connected` rather than silently storing a pick

### Requirement: Connection state is `connected.is_connected`

Whether a provider is connected SHALL be read from the `connected.is_connected` field of the
app-server's provider rows — not a field of another name — and a provider named by several rows SHALL
count as connected when any row naming it is.

#### Scenario: Several rows, one provider

- **WHEN** `list_connect_providers` answers with more than one row naming the same provider (an
  API-key row and an OAuth row, say)
- **THEN** the provider shows as connected if at least one of those rows reports
  `connected.is_connected === true`, whatever order the rows arrived in
- **AND** its base URL is taken from a live row, and a prefix with no live row reports no base URL

### Requirement: The model list a browser sees can be narrowed, and later additions still appear

What the operator unticks for a connection SHALL be stored as the set of models left out, so a model
the endpoint gains afterwards is served without further action.

#### Scenario: Untick a model

- **WHEN** the operator narrows a connection's models to a picked subset
- **THEN** `list_models` frames relayed to browsers no longer carry the models left out, and the model
  pickers stop offering them
- **AND** the BFF's own mirror still holds the endpoint's whole list, so the picker can be re-opened
  and the set re-picked

#### Scenario: The endpoint gains a model

- **WHEN** a connected endpoint starts serving a model the catalog did not list when the pick was made
- **THEN** that model is served and selectable with no change to the stored pick

### Requirement: A model is chosen per conversation and per agent through `update_model`

Switching a model SHALL go through the app-server's `update_model` command: scoped to the
conversation for a live conversation, and scoped to the sentinel `default` conversation for an agent's
own default, which the app-server treats as the agent itself.

#### Scenario: Switch the model of the conversation on screen

- **WHEN** the operator picks another handle in the conversation's model sheet
- **THEN** the BFF relays `update_model` for that scope carrying `model_id` and `model_handle`, and the
  conversation's header shows the handle the app-server answered with
- **AND** a handle no longer in the refreshed list still goes through by handle alone

#### Scenario: Set an agent's default model

- **WHEN** the operator changes the model field on the Agent tab and saves
- **THEN** the change is applied with `update_model` scoped to the `default` conversation, so the
  context window is preserved and the provider type is inferred, instead of a bare `agent_update`
  that skips both

### Requirement: Capabilities a silent endpoint does not report are declared per model

For an endpoint that reports no capabilities of its own, the operator SHALL be able to declare vision,
thinking, the context window and the maximum output per model, and that declaration SHALL be what the
providers mod tells the app-server.

#### Scenario: Declare a context window

- **WHEN** the operator declares a context window for a declared model and saves
- **THEN** the providers mod is re-rendered and reloaded, and every agent on that model is retuned so
  a conversation compacts before the endpoint refuses the request
- **AND** the save answers with the mod's state (`reloaded`, `reload-pending` when no agent exists yet,
  or `failed`) rather than claiming success it cannot prove

#### Scenario: A model that cannot be declared

- **WHEN** a declaration is attempted for a model whose id the providers mod cannot register (it
  contains a `/`), or the same prefix also serves such a model
- **THEN** the save is refused with a message saying the connection reports its own capabilities and
  must be edited through its own row

### Requirement: The per-agent model call limit is enforced by the BFF

An agent's **Model call limit** (Agent → General) SHALL be enforced by the BFF counting model calls in
each turn on the permanent connection, so it applies to turns started from anywhere — the browser, a
cron job, Telegram — and not only to the runtime a browser happens to have open.

#### Scenario: A turn runs past the limit

- **WHEN** a turn's counted model calls reach the agent's limit and that step asked for tool calls
- **THEN** the BFF aborts the turn with its `run_id` and every consumer sees the finish rewritten as
  `stop_reason: "max_steps"` with the error `Model call limit reached (<n>/<limit> calls)`, in the live
  transcript, in the turn-error log and in the failure push
- **AND** the user messages the stop parked are released again

#### Scenario: A final answer is never stopped

- **WHEN** the step at the limit answered without asking for any tool
- **THEN** the turn is left alone and ends as an answer

#### Scenario: Change the limit while a turn runs

- **WHEN** the operator saves a new limit (`PUT /api/agents/step-limit/:agentId`, a positive integer or
  `null` for none)
- **THEN** it takes effect from that agent's next model call, with no restart and no mod reload
- **AND** a step whose model call failed or was retried is not counted

### Requirement: The local provider timeout bounds prefill, not generation

The local model timeout SHALL cover connect, queueing and prompt evaluation and stop counting once
tokens start arriving, so a long generation is never cut off and a stalled stream is never rescued by
it.

#### Scenario: A cold first turn survives

- **WHEN** the first turn after a restart has to evaluate a whole prompt against a cold llama.cpp cache
- **THEN** the turn is allowed the configured window (`LETTA_CODE_LOCAL_PROVIDER_TIMEOUT_MS`, raised from
  the five-minute default to thirty in `docker/compose.yml`) instead of being cut off mid-prefill
- **AND** a timeout so raised is classified as retryable, while a backend fault such as a lost GPU
  ends the turn as a local backend error

#### Scenario: The operator changes the timeout

- **WHEN** the timeout env or its value changes
- **THEN** the value is read as milliseconds, `600s`, `10m` or `false` to disable, and an unparseable
  value is a startup error rather than a silently ignored setting
- **AND** the change reaches the running app-server only by recreating it, which drops the BFF's
  permanent upstream connection and every turn in flight

### Requirement: The BFF compacts a conversation its own provider refused for being full

After a turn ends, the BFF SHALL compare that turn's last `context_tokens` against the scope's window and
compact the conversation itself through `conversation_compact` when the share reaches
`CONTEXT_WATCHDOG_RATIO`, or whenever the turn ended with an error that reads like a full context —
whatever the share. One conversation SHALL compact at most once a minute.

#### Scenario: The declared window is a lie

- **WHEN** a local endpoint refuses the request because the prompt plus the promised output exceeds what
  it serves, long before upstream's own trigger on the window the operator typed
- **THEN** the turn ends with the provider's words and the watchdog compacts that conversation right
  afterwards, so the next turn fits
- **AND** the same happens proactively when a turn merely reaches the ratio, with the log line naming the
  percentage and the window it measured against

#### Scenario: Measured against the honest number

- **WHEN** the sizer in `context-size.ts` has worked out a smaller room for the scope than the window in
  force claims
- **THEN** the share is computed against the smaller of the two, since an inflated denominator is how a
  conversation ends up past its own compaction point while every number looks fine

#### Scenario: Compaction is impossible

- **WHEN** the app-server refuses the compact command, or the upstream connection is not up when the
  verdict arrives
- **THEN** nothing is shown in the conversation — the user keeps seeing the provider's refusal as the turn
  error (`conversation-transcript` owns that rendering) and can run `/compact`, the same verb — while the
  only record of the attempt is the BFF log line saying it could not compact, and the next turn is refused
  again

### Requirement: A conversation picks its model's thinking level in the model sheet

A model whose `list_models` entries advertise thinking levels (their `updateArgs.reasoning_effort`) SHALL
offer those levels in the conversation's Model sheet, beside the Toolset section and never in Settings, and
the level in force SHALL be readable without opening the sheet. Enforcing path:
`web/src/components/ModelPicker.tsx`, `web/src/state/use-models.ts`, `web/src/components/Composer.tsx`.

#### Scenario: The model advertises levels

- **WHEN** the Model sheet opens for a conversation whose model has entries carrying more than one
  `reasoning_effort`
- **THEN** a Thinking section names the level in force in its header and is collapsed on open, like Toolset
- **AND** expanding it lists every level that model advertises, with the one in force marked

#### Scenario: The model advertises none

- **WHEN** the sheet opens for a model whose entries carry no `reasoning_effort`
- **THEN** the sheet shows no Thinking section, because there is nothing to pick

#### Scenario: Nothing has been chosen yet

- **WHEN** neither the conversation nor the agent stores a thinking level for the model in force
- **THEN** the Thinking section says so in its header (the endpoint's own default) and marks no level

#### Scenario: Pick a level

- **WHEN** the operator picks another level
- **THEN** the BFF relays `update_model` for the conversation's runtime carrying that level's own
  `model_id` with the plain `model_handle`, and the sheet and the composer then show the level the
  app-server's `update_model_response.model_settings` reports, not one the browser assumed

#### Scenario: The level reads back without opening the sheet

- **WHEN** a thinking level is in force for the conversation on screen
- **THEN** the composer's model button names model and level in its tooltip and accessible name, and its
  visible label stays the model name alone

### Requirement: Switching a conversation's model keeps the thinking level the new model offers

Switching a conversation's model SHALL NOT drop a chosen thinking level silently: the level in force is
re-applied where the new model advertises it, and where it does not, the level applied is that model's own
default entry and the sheet names what was applied.

#### Scenario: The new model offers the level in force

- **WHEN** the operator switches to another model that advertises the level currently in force
- **THEN** the `update_model` sent names that level's entry for the new model, and the level shown after
  the switch is the same level

#### Scenario: The new model does not offer it

- **WHEN** the operator switches to a model that does not advertise the level in force
- **THEN** the switch still succeeds, and the Thinking header shows the level actually applied rather than
  the one that was lost

### Requirement: The toolsets offered are the ones the app-server marks featured

The conversation's runtime sheet SHALL offer as toolset choices only what the running app-server reports
as featured, plus whichever one is already in force, and SHALL take their labels and descriptions from that
frame rather than from a list held in this app. A toolset upstream ships unfeatured — today its experimental
code-mode-only set — SHALL NOT appear until someone chooses to advertise it, because picking it would strip
the mod tools every agent here depends on.

#### Scenario: A new unfeatured upstream toolset stays out of the sheet

- **WHEN** the app-server's status frame lists a toolset whose `is_featured` is not true
- **THEN** the sheet's Toolset section does not list it, and the section still lists every featured
  toolset it listed before

#### Scenario: The choice in force is always reachable

- **WHEN** a conversation's toolset preference names a toolset that is not featured
- **THEN** that one is listed, so the user can see and change what is actually in force

### Requirement: A scope's window follows its model through a model switch

When a model switch lands on a scope, the BFF SHALL re-tune that scope's window to the size in force for
the new model, so the point the conversation compacts at follows the model rather than surviving the
switch. It SHALL rewrite only a window it can attribute to a size it holds — the one this BFF last wrote,
or a raw declared window — and never a size the operator typed or a window nobody derived.

#### Scenario: Switching between two models, where upstream wrote the new declaration

- **WHEN** the operator switches a conversation from one 262 144-token model to another and the switch
  leaves the new model's **declared** number in the window's place (what upstream does when the selected
  model carries a catalog window)
- **THEN** the conversation's window is re-derived from the size now in force, and the Context sheet's
  **Compacts at** shows the new model's point within one read of the switch, without the operator retyping
  the size

#### Scenario: Switching between two models, where upstream kept the old window

- **WHEN** the same switch instead leaves the previous model's window in place and this BFF has no record
  of writing it
- **THEN** the switch does not guess at it, and the Context sheet says plainly that the window disagrees
  with the size and output above it and offers **Fix the window** — one press, and **Compacts at** follows

#### Scenario: A hand-set size is not overwritten by a switch

- **WHEN** the scope's size was typed in the Context sheet (per conversation or per agent) and the window
  in force is not one this BFF can account for
- **THEN** the switch leaves the window alone and the sheet says what its numbers disagree with and
  offers the verb that changes it

#### Scenario: The agent's own default model changes

- **WHEN** a model switch is applied to an agent (the `default` conversation)
- **THEN** the agent scope is re-tuned by the same rule, and a switch applied to one conversation leaves
  the agent's window alone, because that window belongs to the agent's own model

### Requirement: The Context sheet saves the size where the number it shows lives

The Context sheet SHALL default its scope to the one that actually governs the conversation on screen —
the conversation itself when it carries its own window or its own stored size, the agent otherwise — and
SHALL say, in the words beside the number, which scope a save will write.

#### Scenario: Fixing one conversation that carries its own window

- **WHEN** the operator opens the Context sheet on a conversation that carries its own window and taps
  the size
- **THEN** **This conversation only** is already selected, and saving writes the conversation's window

#### Scenario: A size the agent set is shown on a conversation

- **WHEN** the conversation inherits its window and the size in force is the agent's
- **THEN** **All of this agent's conversations** is selected and the hint names the agent as the scope
  the number came from

### Requirement: The Context sheet can fix a window in either direction

When the window in force is not the one the sheet's own numbers imply, the sheet SHALL offer **Fix the
window** whatever the direction of the disagreement, so an operator who is told the number is wrong has
the verb that makes it right.

#### Scenario: The window compacts earlier than it has to

- **WHEN** the sheet says the conversation gives up context sooner than it has to
- **THEN** the same line offers **Fix the window**, and pressing it writes the window the displayed size
  and output imply and re-reads the sheet, after which **Compacts at** matches them
- **AND** if the displayed size was the model's declaration, that number is recorded as the operator's
  own — the value does not change, the label does, and **Use automatic** puts it back — because the only
  write this sheet has is the one that stores a size

#### Scenario: The write does not land

- **WHEN** the app-server refuses the window write
- **THEN** the sheet reports the failure as a failure and re-reads, rather than answering with a line
  that says the size was stored

### Requirement: A model left unticked stays on the provider, held back

Unticking a model in the provider form SHALL hold it back rather than delete it: the id stays on the provider
so the form lists it again, unticked, without probing the endpoint again, and it SHALL NOT be published — the
provider's model list, the model pickers and anything an agent can be pointed at show only the published
ids. Saving an empty held-back list SHALL take them all back; a payload that says nothing about them SHALL
leave the stored list alone.

#### Scenario: Uncheck, save, and find it still there

- **WHEN** the operator unticks a model in a provider's form and saves, then opens that form again
- **THEN** the model is in the list, in the place it was, unticked — ticking and unticking SHALL NOT
  reorder the list
- **AND** it is not among the provider's published models, so no model sheet and no agent can pick it

#### Scenario: Changing a mind costs one click

- **WHEN** the operator ticks that held-back model again and saves
- **THEN** it is published, and it is no longer held back

#### Scenario: A refresh does not publish what was held back

- **WHEN** Refresh models asks an endpoint that still serves a held-back model
- **THEN** the refresh publishes nothing about it — the endpoint serving a model is not the operator asking
  for it back — and it stays listed, unticked, in the form

### Requirement: Refreshing models reconciles what is published with what an endpoint serves

Settings → Providers & models SHALL have one refresh verb that re-reads every provider the app owns from its
own endpoint, publishes the ids an endpoint gained, retires the ids it stopped serving, reloads the providers
mod when anything moved, and answers with what changed per provider. A provider whose endpoint cannot be
reached keeps its list and is named unreachable, never emptied.

#### Scenario: The endpoint gained a model

- **WHEN** an endpoint serving `alpha` starts serving `beta` and the operator presses Refresh models
- **THEN** the provider's stored list gains `beta`, the providers mod registers it, the model becomes
  selectable, and the answer names it as newly published

#### Scenario: The endpoint dropped a model

- **WHEN** a refresh finds an endpoint no longer serving a published model
- **THEN** that id leaves the provider's list and the providers mod, and its capability declaration goes
  with it — a declaration would otherwise re-publish the very id it describes
- **AND** the answer names it as no longer served

#### Scenario: The endpoint is down

- **WHEN** a provider's endpoint does not answer during a refresh
- **THEN** that provider keeps every model it had, is reported as unreachable with what it said, and the
  other providers are still reconciled

#### Scenario: Refresh reports, in words

- **WHEN** a refresh is running and then finishes
- **THEN** the control is visibly busy while it runs, and the pane then shows a line saying per provider what
  was published, what was retired, that nothing was new, or that the endpoint did not answer

### Requirement: A default model is the fallback when a scope's model is gone

Settings SHALL hold one global **default model**, and it SHALL be a handle this deployment currently serves.
When the BFF has seen a handle served and then stops seeing it, an agent whose model it was SHALL be moved to
the default through `update_model`, and a conversation found pointing at it when it is opened SHALL be moved
the same way; each move is logged and counted in the answer of the action that triggered it.

#### Scenario: Set the default

- **WHEN** the operator picks a served handle as the default model and saves
- **THEN** it is stored and echoed back on the provider list, and the pane names it as the fallback for a
  model that is no longer served

#### Scenario: The default has to be a real model

- **WHEN** a default is saved
- **THEN** it is accepted if an endpoint is serving that handle **or** one of the operator's providers
  publishes it, because the API is not the only door and a handle can be named before its provider connects
- **AND** the sheet offers only handles an endpoint answers now **and** the operator has not left out on its
  provider: a model left unticked there is not in the list at all (an endpoint still answering for it is not
  them asking for it back), and a published model nothing serves is listed, says that nothing is serving it,
  and cannot be picked — a fallback dead when it is needed is no better than none
- **AND** a default already stored that is later left out on its provider is said on the row, because the
  endpoint answering for it makes every other check stay silent
- **AND** it is refused with a sentence naming that handle when no provider publishes it and nothing serves
  it, and the previous default stands
- **AND** the two answers are said apart in the pane: a published model whose provider is not answering now
  says nothing can move onto it until it does, and a handle no provider publishes any more says it is dead
- **AND** before this process has seen its first model list, "nothing is serving it" cannot be claimed, so
  an unserved-but-published judgement rests on the store alone

#### Scenario: A model goes away

- **WHEN** a provider is removed, or an endpoint stops serving a model agents point at, and a refresh or that
  save has just run
- **THEN** each such agent is switched to the default model, the answer and the log say how many moved and
  from what, and their next turn — including a cron or Telegram turn nobody is watching — answers on the
  default instead of failing on a handle that does not resolve

#### Scenario: Nothing is known yet

- **WHEN** the BFF has not yet seen a model list (a cold start, or the app-server is unreachable)
- **THEN** no agent and no conversation is moved, so an endpoint that happens to be slow at boot cannot
  switch every agent off its model

#### Scenario: The default itself is gone

- **WHEN** the default handle is no longer served
- **THEN** nothing is moved, the pane says the default is not currently served, and the operator is left a
  clear way to pick a new one

### Requirement: A model sheet says when its model is not served

When the model in force for a scope is not among the models being offered, the model sheet SHALL say so in
words instead of leaving a handle that appears nowhere in the list, and SHALL put the default model one tap
away when one is set and served. When the app-server reported no availability at all, the sheet SHALL NOT
claim a model is unserved.

#### Scenario: The handle is gone

- **WHEN** the Model sheet opens for a conversation whose model no endpoint serves
- **THEN** a line above the list names the model as no longer served and names the default, and the default
  is a row in the list that switches to it on one tap

#### Scenario: No default to fall back on

- **WHEN** that model is gone and no default model is set, or the default is itself unserved
- **THEN** the line still says the model is not served and offers whatever models are served, without
  pretending a fallback exists

#### Scenario: The server reported nothing

- **WHEN** the model list came back with no availability information (a failed backend lookup)
- **THEN** the sheet lists what it was given and says nothing about the model in force being gone

#### Scenario: A handle only left out of a connection's picks

- **WHEN** the handle in force is missing from the list because a connection's picks hide it, while the
  app-server still serves it
- **THEN** the sheet says nothing about it being gone — an absent handle on the page is not evidence, since
  the browser is shown the served list minus those picks — and it stays selectable

#### Scenario: The list has not arrived

- **WHEN** the sheet opens while the model list is still loading, or it came back empty
- **THEN** nothing is claimed about the handle in force: an empty list excludes nothing

### Requirement: A provider timeout ends the turn after one retry

Since 0.34.107 a provider-timeout failure — including the sanitized `llm_timeout` error the local
backend raises — is capped at one automatic retry instead of the general LLM-error retry budget. A turn
whose endpoint keeps timing out SHALL end as a failed turn after that retry; the error shapes the BFF
and the transcript already parse are unchanged.

#### Scenario: The cap ships with the synced release

- **WHEN** the flow's review instance is deployed after the sync
- **THEN** the app-server container's `letta.js` contains the retry-limit helper `getProviderRetryLimit`

#### Scenario: A timing-out endpoint fails the turn after one retry

- **WHEN** a turn's provider request times out twice
- **THEN** the turn ends with the ordinary timeout error the transcript already renders, without burning the full LLM-error retry budget

### Requirement: A local provider follows the context window its endpoint serves

Since 0.34.114 the app SHALL budget a local-provider turn by the context window the endpoint itself serves, not the model's training window: the llama.cpp and local-endpoint providers take llama.cpp's reported `n_ctx`, guarded to a positive finite number, as the window and derive `max_tokens` from it. Where the endpoint names no window, the old default clamp applies unchanged.

#### Scenario: The served-window probe ships in the pinned build

- **WHEN** `/usr/local/lib/node_modules/@letta-ai/letta-code/letta.js` in the app-server image is grepped for the llama.cpp metadata probe
- **THEN** the literal `/props?model=` is found — the provider code that reads the served window arrived with the pinned release

#### Scenario: A live turn budgets by the served window

- **WHEN** the operator's llama.cpp serves an `n_ctx` different from the loaded model's training window
- **THEN** the conversation's usage and compaction follow the served number, not the old clamp
