# conversation-transcript

## Purpose

A conversation is what the operator actually reads, and most of what makes it readable is not stored
anywhere by the app-server. Local models narrate between tool calls and emit bare newlines; every tool
call arrives wearing the shape of an approval whether it needs one or not; a question is an
asynchronous receipt rather than a blocked tool; a failed turn and a turn's token usage exist only as
live frames. The web client groups, keys, splits and promotes those frames into a transcript, and the
BFF remembers the handful of facts the app-server never writes down so that a reload does not
lose them. This capability is what a conversation shows, and how the live-only data survives a tab
closing, a reload, a device switch, or the whole BFF restarting.

## Where it lives

- `web/src/lib/messages.ts` — `groupTranscript` (blank text dropped; every non-blank agent text is a
  visible message; only steps — reasoning, tool calls, reminders, subagent replies — fold into a run;
  a filter runs before grouping, so a fold never renders empty), the `return:<tool_call_id>` key for tool returns,
  `readQuestionReceipt`, `promoteChannelSends`, `splitErrorDetail`, `mergeTurnErrors`,
  `mergeStreamIntoHistory` (retires the local echo by `otid`).
- `web/src/components/QuestionCard.tsx` and `web/src/components/ApprovalSheet.tsx` — the question form
  and the real approval prompt; `AskUserQuestion` never opens the sheet.
- `web/src/state/use-conversation.ts` — the transcript's live store, the `Stopping` notice, the
  refetches of `/api/turn-usage` and `/api/turn-errors`, the hold-and-restore of an unconfirmed send
  across a reload, and the reconcile that forgets it once history carries its `otid`.
- `bff/src/session/turn-errors.ts` — the last few terminal errors per scope, `GET /api/turn-errors`,
  in memory only.
- `bff/src/session/turn-usage.ts` — one `usage_statistics` delta folded per scope,
  `GET /api/turn-usage`, with the last finished turn persisted on `bff-data`
  (`CONTEXT_USAGE_FILE`, default `/app/data/context-usage.json`).
- `bff/src/push/turn-watcher.ts` — turn settling (`SETTLE_MS` 5 s, `MAX_HOLD_MS` 30 min), the
  question-and-waiting title, the error excerpt.
- `bff/src/session/inflight.ts` + `web/src/lib/delivery.ts` — the delivery note under a message that
  never got an answer (`not_sent` vs `delivery_uncertain`, and `Send again`).
- `web/src/lib/send-outbox.ts` — the per-conversation hold for messages whose delivery is unconfirmed,
  in `sessionStorage`: write, forget, prune past `OUTBOX_TTL_MS`, and reconcile against history
  by `otid`.
- `web/src/lib/auth-probe.ts` and `bff/src/index.ts` — signed-out versus offline: the `4401` close after
  `__bff_auth_required`, and `GET /api/status` with `redirect: "manual"`.

## Upstream boundary

- A failed turn is live-only upstream: a `loop_error` stream delta and `turn_finished.error`, neither
  written to the message store, so `conversation_messages_list` has no trace of it. Hence the BFF's
  error log.
- Token usage is live-only too: `turn_finished.usage` appears only with CLI `execution_settings` this
  deployment never sets, so the numbers come from the per-step `usage_statistics` delta. pi-ai reports
  `prompt_tokens` net of the prompt cache, which arrives separately as `cached_input_tokens`.
- Since letta-code 0.34.1 `AskUserQuestion` is the async variant: it returns an immediate receipt and
  is no longer classified as an interactive approval, so it never raises a `control_request`. The answer
  comes back as an ordinary user message carrying a `<task-notification>` block.
- Every tool call arrives as `approval_request_message`; the approval that needs a human is the
  separate `control_request` frame. `tool_return_message` has two shapes (a live delta carrying both the
  singular fields and a `tool_returns[]` array, history carrying only singular ones), and
  `tool_returns` is absent from `protocol_v2.ts`, so typecheck cannot catch drift there.
- Stop cannot cancel a local generation upstream — the provider stream's `AbortController` is wired to
  nothing — so cancellation completing is not something this app can promise; saying so honestly is.
  See `docs/upstream-notes.md#stop-cancellation-call-chain`.

## Requirements

### Requirement: Every tool call is a transcript step; only a real approval opens the sheet

Every tool call SHALL arrive as an approval-request message and SHALL be rendered as an ordinary step,
and the approval sheet SHALL open only for a call the app-server actually asks a human to approve.

#### Scenario: An auto-approved call

- **WHEN** a tool call runs without needing approval
- **THEN** it appears as a step labelled with the tool's name (or "Tool" when no name came through),
  with no prompt or blocking UI

#### Scenario: A call that needs approval

- **WHEN** the app-server sends a `control_request` asking for approval
- **THEN** the approval sheet opens with what the call wants, and answering it is the only way that
  call proceeds
- **AND** if the browser's socket drops in the meantime, the pending request is replayed when the tab
  returns, so the card is not silently lost

### Requirement: An AskUserQuestion is a card whose answer can come later, from anywhere

An `AskUserQuestion` call SHALL render as a standalone question card built from its asynchronous
receipt, never as an approval, and the pending question SHALL survive a tab closing, a reconnect and a
history rebuild.

#### Scenario: The agent asks a question and the tab closes

- **WHEN** a turn posts an `AskUserQuestion` receipt and the operator closes the tab before answering
- **THEN** reopening the conversation still shows the question card, because the receipt is persisted
  like any tool return
- **AND** the question is never folded into a run of steps

#### Scenario: The answer arrives from another device

- **WHEN** the answer is sent from a different device, or as a Telegram message, and arrives as an
  ordinary user message carrying the response block
- **THEN** the original card flips to read-only showing the answers, and the turn continues

#### Scenario: Skip

- **WHEN** the operator dismisses the card without answering
- **THEN** the response is recorded as dismissed with no answers, and the card is read-only

### Requirement: A corrected tool return replaces the running snapshot, not the row

Tool returns SHALL be keyed by `return:<tool_call_id>` on both the live and the history path, so the
later frame for one call corrects its status in the same row instead of adding a second one.

#### Scenario: A command that fails after looking successful

- **WHEN** one call emits a running snapshot reporting success and later a canonical frame reporting
  failure
- **THEN** the step ends showing the corrected status, with one row for the call

### Requirement: A failed turn is readable and stays visible after a reload

A provider failure SHALL reach the transcript as readable text with its machine payload behind a
disclosure, and the fact that a turn failed SHALL survive a reload because the BFF remembers it.

#### Scenario: A provider error that arrives as JSON

- **WHEN** a turn ends with an error whose detail is a JSON body (a local server's refusal, for
  instance)
- **THEN** the headline is the payload's own `message` and the raw body is available behind a
  disclosure, rather than a wall of JSON in the bubble

#### Scenario: Reload after a failure

- **WHEN** a turn failed and the operator reloads the conversation
- **THEN** the client fetches `GET /api/turn-errors?agent_id=…&conversation_id=…` and slots the
  remembered errors back into the rebuilt transcript by date
- **AND** if the BFF itself restarted, the errors are gone (they are held in memory) while the last
  finished turn's usage is not, because that one is persisted on `bff-data`

### Requirement: Token usage is folded in the BFF so every device agrees

Per-turn token usage SHALL be folded once per conversation by the BFF from every step's usage delta and
served at `GET /api/turn-usage`, so the context gauge reads the same on every device rather than being
accumulated in one browser's local storage.

#### Scenario: The gauge during and after a turn

- **WHEN** a turn takes several model calls
- **THEN** the gauge's numbers are the sum over those steps, with the turn in flight included alongside
  the last finished one, and the web client refetches on each usage delta and on `turn_finished`
- **AND** a subagent's usage deltas are not added to the parent conversation's numbers

#### Scenario: A prompt that is almost entirely cache

- **WHEN** a call evaluates 790 prompt tokens and reuses 84k from the prompt cache in an 85k window
- **THEN** the gauge shows the cache split — prompt tokens net of cache, cached tokens reported
  separately — so a near-full context behind a tiny prompt reads as a cache hit, not a bug

### Requirement: Stop says what it cannot do

Pressing Stop SHALL report honestly that a local generation cannot be cancelled mid-flight, and the app SHALL correlate the abort so a press with nothing to stop is visible rather than silent. Since 0.34.110 an abort with no current turn and no pending approval pauses queued items (subagent task notifications included) instead of no-opping; the app SHALL surface that parked queue state.

#### Scenario: Stop during prefill

- **WHEN** the operator presses Stop while the model is still evaluating the prompt
- **THEN** the transcript shows `Stopping — the response already in flight may still finish first.`
- **AND** the turn ends when the model's next chunk arrives, not when the button was pressed

#### Scenario: Stop with nothing running

- **WHEN** Stop is pressed and the app-server answers that there is no active turn or pending approval
- **THEN** the UI shows `Nothing to stop — the agent is not running.` and clears its "processing" state
  instead of waiting for frames that will never come

#### Scenario: Stop with only queued work since 0.34.110

- **WHEN** the operator presses Stop with no turn running and queue items still waiting
- **THEN** the queue is paused and its chip shows the parked items
- **AND** the transcript does not claim `Nothing to stop — the agent is not running.`

### Requirement: A turn notification settles before it arrives, and is dropped while the user watches

A web-push notification for a finished turn SHALL be held until the conversation has had nothing
processing, nothing queued to run, and no running or pending subagent for five seconds, and SHALL
report the last turn's outcome — capped at thirty minutes so a stuck subagent cannot swallow it. This
is the one settle every surface shares, background runs included, and the notification SHALL be dropped
entirely while a visible session is watching that conversation.

#### Scenario: One request spans several turns

- **WHEN** a single request runs several turns in a row
- **THEN** exactly one notification arrives, carrying the last turn's outcome, once the conversation
  goes quiet

#### Scenario: The turn asked a question

- **WHEN** the stream of the last turn carried an `AskUserQuestion` receipt
- **THEN** the notification says the agent asked a question and is waiting for an answer, rather than
  reporting a completed turn

#### Scenario: The operator is already watching

- **WHEN** the hold expires while a browser session is subscribed to that conversation
- **THEN** no push is sent and the BFF logs that it suppressed one, so a suppressed notification and a
  broken one stay distinguishable from the log

#### Scenario: A subagent never finishes

- **WHEN** the scope still has a subagent in flight thirty minutes after the last turn ended
- **THEN** the push goes anyway with that turn's outcome, rather than being swallowed by a busy scope

#### Scenario: The turn failed

- **WHEN** the last turn finished with an error
- **THEN** the notification carries the error's first line, clipped to 120 characters, and its title
  names the agent

### Requirement: An expired login does not look like being offline

The client SHALL distinguish "this browser is no longer signed in" from "the server cannot be reached",
and SHALL show `signed-out` rather than an endless reconnect when the login has expired.

#### Scenario: This app's session expired

- **WHEN** the browser opens `/ws` without a valid session
- **THEN** the upgrade is accepted, a `__bff_auth_required` frame is sent, and the socket closes with
  code 4401 — a signal the browser can read, unlike a refused upgrade's bare 1006
- **AND** the link state becomes `signed-out`

#### Scenario: Cloudflare Access expired the login at the edge

- **WHEN** two consecutive socket attempts fail to open and a probe of `GET /api/status` with
  `redirect: "manual"` returns an opaque redirect, a 401/403, or `authenticated: false`
- **THEN** the link state becomes `signed-out`, the page reloads on its own at most once every five
  minutes to pass through the Access login, and after that the indicator offers a **Sign in again**
  button
- **AND** a probe that fails with a network error keeps ordinary offline behaviour and the ordinary
  reconnect backoff

### Requirement: A script run reads as a script run

A scripted call — `CodeMode`, or `CodeModeWait` collecting one that yielded — SHALL render as one short
line about the script rather than as raw argument JSON, and the transcript's live activity line SHALL
name it as a script (`web/src/lib/tool-summary.ts`, `web/src/lib/working.ts`).

#### Scenario: A script that says what it is for

- **WHEN** a `CodeMode` call's code begins with a `//` purpose comment
- **THEN** the step reads `CodeMode` plus that sentence, and the script text stays behind the row's
  disclosure

#### Scenario: The task a wait names

- **WHEN** the agent calls `CodeModeWait` on a task id, or with `terminate` to stop one
- **THEN** the step names that task, and a terminating one says it is terminating

#### Scenario: A script that does not say what it is for

- **WHEN** a `CodeMode` call's code has no leading comment
- **THEN** the step shows the script's first line in mono, clipped like any other long argument, and
  the activity line clips it mid-string so the tail survives

#### Scenario: The working line while a script runs

- **WHEN** a `CodeMode` call is in flight and the live activity line is showing
- **THEN** the line reads as a script with that same line beside it, not `Use CodeMode`

### Requirement: An approval says when a script asked for it

When an approval request was raised from inside a running script rather than by the agent's own tool call,
the approval sheet SHALL say so beneath its headline and SHALL count the approvals waiting behind the one
shown (`web/src/state/use-conversation.ts`, `web/src/components/ApprovalSheet.tsx`, `web/src/App.tsx`).
A request whose origin this app cannot tell SHALL gain no claim about where it came from.

#### Scenario: A write requested from inside a script

- **WHEN** a `control_request` arrives whose `tool_call_id` carries the script marker
- **THEN** the sheet's headline is followed by a line saying the request came from a running script and
  that the call is not a step of its own in the transcript
- **AND** the arguments, and any diff preview, are shown as they are for any other request

#### Scenario: More approvals wait behind the one on screen

- **WHEN** three approvals are pending and the sheet shows the first
- **THEN** the sheet says two more are waiting

#### Scenario: The agent asked for it itself

- **WHEN** a `control_request` arrives with no script marker and nothing else is queued
- **THEN** the sheet shows no origin line at all, exactly as it does today

#### Scenario: The marker is a convention, so it claims nothing it cannot support

- **WHEN** a request is read for the origin line
- **THEN** the marker is the `script-` prefix upstream mints on a scripted call's `tool_call_id`
  (`letta-code/src/tools/script-tool-scope.ts:207`), and it gates nothing — a wrong or missing marker costs
  a sentence at most, never a blocked call

### Requirement: A message shows the files it carried

A message that carried files SHALL render one pill per file — name and size — beside its image thumbnails and
above its text, in the live session and again after a history rebuild, and the machine block naming the paths
SHALL never appear as message text, in the transcript or in a queue chip. Copy and Edit SHALL prefill the typed
text with that block stripped.

#### Scenario: The message you just sent

- **WHEN** a message goes out with two images and two files
- **THEN** the row shows the thumbnails, then two pills naming each file with its size, then the typed text,
  and no path list is visible

#### Scenario: The same message after a reload

- **WHEN** the conversation is rebuilt from stored messages
- **THEN** the same pills are there, because the paths are part of the stored message

#### Scenario: A file-bearing message is copied or edited

- **WHEN** the user copies it or chooses Edit
- **THEN** what they get is the text they typed, without the block and without a path list

#### Scenario: A message that names the tag in its own prose

- **WHEN** the typed text contains the block's tag and the message carries files
- **THEN** every word of that text survives, because the block is the last thing appended and is found from the
  last tag, not the first

#### Scenario: A reply that quotes the tag

- **WHEN** an assistant message's text contains the tag
- **THEN** its text is shown whole and it grows no pills: only the sender's own turn is ever stripped

### Requirement: A worker launch names the files it carries

When a `Handoff`, `Agent` or `SendAgentMessage` call's arguments carry `file_paths`, the step line SHALL name
those files shortened against the agent's working directory, and a launch upstream refused over a path SHALL
show upstream's own error line naming that path. A call without `file_paths` SHALL render exactly as it does
today.

#### Scenario: A launch that carries files

- **WHEN** the agent hands a worker a launch whose arguments name two workspace paths
- **THEN** the step line says which files, shortened the way every other path in the transcript is shortened,
  and the raw arguments stay behind the row's disclosure

#### Scenario: Upstream refuses the launch

- **WHEN** one of those paths is not a readable file when the launch runs
- **THEN** nothing starts and the step shows upstream's line naming the path, not a generic failure

#### Scenario: A launch with no files

- **WHEN** a worker launch names no `file_paths`
- **THEN** its row is unchanged from today

### Requirement: An unconfirmed message keeps its text across a reload

A user message whose delivery is unconfirmed SHALL be held in the tab's `sessionStorage` under its own
conversation, and restored after a reload as the same row with its note and `Send again`. The hold SHALL
be dropped when the loaded conversation history carries a user record whose `otid` is that message's
`client_message_id`, and dropped after 24 h rather than surfacing a day-old message.

A hold carries text and nothing else, so a send whose payload is more than text — attachments, or a
structured response format — SHALL NOT be held: restored as plain text it would resend different bytes
under the `client_message_id` it already went out under, and such a send keeps the behaviour of not
surviving the reload.

#### Scenario: The reader refreshes after the loss

- **WHEN** the operator reloads the page after a send came back unconfirmed
- **THEN** the message is still on the wall with its text and its note, and `Send again` delivers it under
  the `client_message_id` it already went out under

#### Scenario: The message did arrive

- **WHEN** a held entry turns up in the conversation's history by its `otid`
- **THEN** the entry is forgotten and nothing is drawn over the record the store already holds

#### Scenario: A second tab does not inherit the hold

- **WHEN** the same conversation is opened in another tab, where nothing was sent
- **THEN** that tab shows the conversation as the store holds it, with no restored row and no `Send again`
  of someone else's half-delivered message

### Requirement: A delegation step names its worker and the launch title

A transcript step for an `Agent` or `Handoff` launch SHALL name the worker (Codex, Claude, or a
subagent label) and show the launch's short job text. Since 0.34.103 upstream names that text `title`
(required, at most 100 characters) with the job body in `task`; the older `description` and `prompt`
keys are gone. The activity line and the tool-call subtitle SHALL read `title` first and `task` as the
fallback.

#### Scenario: A Handoff call labels with its title

- **WHEN** a tool call carries `{"harness":"codex","title":"fix flaky test"}`
- **THEN** the step reads as a Codex delegation subtitled `fix flaky test`

#### Scenario: A launch with only a task still labels

- **WHEN** a delegation tool call carries `task` but no `description` or `prompt`
- **THEN** the subtitle falls back to the `task` text

### Requirement: Memory-tool output arrives as ordinary transcript text

The read-only Memory tool appends a staleness reminder after `</memory_content>` in its result since 0.34.104, and since 0.34.111 (arrived with the previous sync) its reads also mark edit dates — `[YYYY-MM-DD, Nd ago]` per line and a `last_edited` attribute — with a broadened reminder. The transcript SHALL render a Memory result exactly as it is returned, with no special handling for the reminder or the dates, and the shipped app-server build SHALL carry that text.

#### Scenario: The shipped build carries the staleness reminder

- **WHEN** the flow's review instance is deployed after the sync
- **THEN** the app-server's installed `@letta-ai/letta-code` bundle contains the staleness reminder text

#### Scenario: The shipped build carries the edit-date markers

- **WHEN** the app-server's installed `@letta-ai/letta-code` bundle is grepped for the `last_edited=` attribute
- **THEN** it is found — the dating arrived with the pinned release

#### Scenario: A Memory result renders with the reminder

- **WHEN** an agent turn calls the Memory tool in a review-instance conversation
- **THEN** the tool step shows the note and the appended reminder as ordinary text

### Requirement: Write-flagged read-only commands ask through the ordinary card

A Bash call whose command is otherwise read-only but carries a write flag (`sed -i`, `sort -o`, `tree -o`, `xxd -r`, `yq -i`) no longer runs silently since 0.34.105: it SHALL produce an ordinary approval request, and the transcript SHALL render that request with the standard approval card.

#### Scenario: A sed -i call opens the standard approval card

- **WHEN** an agent Bash call carries `sed -i` in a conversation with approvals on
- **THEN** the conversation shows an ordinary approval card naming the command, and approving it runs the command

### Requirement: Composer offers /recompile

The composer's slash palette SHALL list `/recompile` with a one-line description that names its cost:
recompiling rebuilds the conversation's prompt cache. The app-server never advertises the id in
`supported_commands`, so the web client adds the entry itself and renders it exactly like an advertised
command. If a future app-server advertises the id, the palette SHALL show one `/recompile` entry, not
two.

#### Scenario: The prefix lists it

- **WHEN** the operator types `/re` in the composer of an open conversation
- **THEN** the palette lists `/recompile` beside its description

### Requirement: Running /recompile recompiles the conversation

Running `/recompile` — from the palette or by typing the name — SHALL send the app-server's native
`conversation_recompile` command for the open conversation. It SHALL NOT send an `execute_command`
frame: upstream has no execute case for this id. The outcome SHALL be visible: a success toast after a
successful recompile, a toast naming the error otherwise. No confirmation step is inserted.

#### Scenario: Success

- **WHEN** the operator runs `/recompile` and the app-server answers with success
- **THEN** a toast confirms the recompile

#### Scenario: Failure

- **WHEN** the app-server answers with failure or the request times out
- **THEN** a toast names the failure and the conversation stays usable

### Requirement: A live turn reads as one collapsed activity line

While a turn is running, the transcript's live run SHALL render as one collapsed line — an activity
indicator, the current action, the generation speed while it can still change, and the overall turn
timer — and tapping it SHALL expand the steps live, as a finished run expands. The turn's streaming
answer SHALL NOT be folded: it shows below the line.

#### Scenario: A turn works through its steps

- **WHEN** a turn is streaming reasoning and tool calls in compact mode
- **THEN** the transcript shows one live line, e.g. `●●○ Writing · 25 tok/s · 1:43`, not a column of
  step rows

#### Scenario: Tapping the live line expands it

- **WHEN** the operator taps the live line
- **THEN** the step rows appear under it and keep streaming, and the steps stay after the turn ends

#### Scenario: The answer streams unfolded

- **WHEN** the turn's last text part is streaming
- **THEN** it renders as the answer's bubble below the live line, not inside it

### Requirement: The composer keeps no working status

The composer SHALL show no activity indicator and no status line while a turn runs; its stop control
stays. What the agent is doing is said by the transcript's activity line, a running `/compact` included:
with no turn in flight the line appears at the transcript's end.

#### Scenario: Nothing above the input while a turn runs

- **WHEN** a turn is running in any phase
- **THEN** the area above the composer box shows no dots and no status text, and the stop button still
  aborts the turn

#### Scenario: A compaction still announces itself

- **WHEN** a `/compact` is running with no turn in flight
- **THEN** the transcript ends with the activity line reading `Compacting`

### Requirement: Model silence reads as waiting, not stuck

While a turn processes with no tool running and no text streaming, the activity line SHALL say
`Waiting for model` from the first second of silence, never `Thinking`; `Thinking` is reserved for
streaming reasoning. The amber stuck reading SHALL appear only after 5 minutes of silence the
app-server has not confirmed as a model call.

#### Scenario: A long prefill

- **WHEN** the model has been called and has produced no frames for two minutes
- **THEN** the line reads `Waiting for model` with the overall timer, never amber

#### Scenario: A stranded turn still warns

- **WHEN** five minutes pass with silence and no app-server witness of a model call
- **THEN** the line shows the amber stuck reading with its Stop affordance

### Requirement: The turn timer survives a reload

The BFF's activity set SHALL remember when a scope's turn started and publish that time with it, and
the web SHALL count elapsed from it, so a refresh — or a second device opening the conversation —
shows the same continuing timer instead of restarting it.

#### Scenario: Refresh mid-turn

- **WHEN** the operator reloads the page while a turn is running at 1:43 elapsed
- **THEN** the live line keeps counting from 1:43, not from 0:00

#### Scenario: A second device agrees

- **WHEN** a second browser opens the mid-turn conversation
- **THEN** its live line shows the same elapsed time

### Requirement: Steps compact by default, extended one switch away

The Filter sheet's Display section SHALL offer a `Collapsed steps` choice, on by default and remembered.
With it on, a live run renders as the activity line; with it off, a live run shows its steps one by one
as today. A finished run folds identically either way.

#### Scenario: The default folds live steps

- **WHEN** a turn runs with the choice left at its default
- **THEN** its steps are folded into the live activity line

#### Scenario: One switch restores the extended reading

- **WHEN** the operator unticks `Collapsed steps` in Filter → Display and runs another turn
- **THEN** the live steps stream one per row again, and the choice survives a reload

### Requirement: A momentary link drop leaves no stale banner

When a conversation command failed only because the browser's own socket was briefly down, its error
banner SHALL clear by itself once the link is live again. A failure that states what the server refused
keeps its banner until dismissed.

#### Scenario: The link comes back

- **WHEN** a reload during a reconnect shows `Not connected` and the socket then reconnects
- **THEN** the banner is gone without a tap, with the live transcript showing the running turn

#### Scenario: A real refusal still stands

- **WHEN** the app-server refused something and named the reason
- **THEN** that banner stays until the operator dismisses it

### Requirement: A TrustWorkspace call is a labeled step and its approval says what it trusts

letta-code 0.34.113 adds the `TrustWorkspace` tool: it takes no arguments, always asks (`decision: "ask"`), and its approval frame carries the on-disk settings preview as `{ "description": ... }`. The app SHALL label the step — a shield icon on the live working line, a bare verb, a short object — and SHALL render the approval's description as readable text, not a raw JSON block.

#### Scenario: The step and the live line carry the label

- **WHEN** a transcript or a live turn holds a TrustWorkspace call
- **THEN** the step row and the working line show the shield icon, the verb "Trust" and the object "this workspace"

#### Scenario: The approval card shows the preview as text

- **WHEN** a TrustWorkspace approval arrives carrying its settings preview
- **THEN** the card shows the preview's lines as readable text above the Deny and Approve actions, and shows no JSON block

#### Scenario: The trust request text ships in the pinned build

- **WHEN** `/usr/local/lib/node_modules/@letta-ai/letta-code/letta.js` in the app-server image is grepped for the trust approval message
- **THEN** the text "TrustWorkspace requires human approval" is found
### Requirement: Agent text is never folded; a run folds only its steps

The transcript SHALL render every non-blank main-agent text and every user message as its own visible
bubble, wherever it falls in a turn, and SHALL fold only consecutive steps — reasoning, tool calls,
reminders, subagent replies — into a run of `N steps`. A step run ends at a message; a turn that works,
speaks, and works again renders as fold, bubble, fold.

#### Scenario: Narration between tool calls stays visible

- **WHEN** a turn arrives as thinking, a tool call, a sentence, another tool call, then a final sentence
- **THEN** both sentences render as ordinary agent messages and each run of consecutive steps is its
  own folded `N steps` line — no sentence sits hidden as a fold's headline

#### Scenario: Live text followed by a step stays visible

- **WHEN** a live turn streams text and then starts another tool call
- **THEN** the text stays a visible bubble and the following steps fold into a new run below it

#### Scenario: A run with nothing left in it

- **WHEN** a filter hides a turn's whole run of steps
- **THEN** no empty fold renders where the run was
