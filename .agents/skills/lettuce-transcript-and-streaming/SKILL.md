---
name: lettuce-transcript-and-streaming
description: 'lettuce wire shapes the UI depends on (several untyped, so typecheck cannot catch drift): tool_return_message''s two shapes, every call as approval_request_message, async AskUserQuestion receipts and the question card, channel_send promotion, groupTranscript folding steps only (messages never fold), provider errors as JSON, why Stop cannot cancel a local generation, the browser socket's own ping/pong watchdog and the hold that keeps an unconfirmed send through a reload, the live-only data the BFF keeps (turn errors, token usage, step limit) and what a deleted conversation drops, turn-push settling, otid echo retirement, signed-out vs offline, the live activity line's phase grammar, and streaming render cost. Read before touching web/src/lib/messages.ts, QuestionCard/ApprovalSheet, web/src/lib/working.ts or LiveActivityLine.tsx, bff/src/session/turn-errors.ts, turn-usage.ts, step-limit-watchdog.ts, inflight.ts, bff/src/push/turn-watcher.ts, web/src/lib/auth-probe.ts or use-conversation.ts.'
---

# Transcript shapes, approvals, questions, stop

## Frame shapes

- **A composer attachment is our own block inside a user message, not a frame.** `lib/attachments.ts`
  `attachmentsBlock` appends `<lettuce-attachments>` plus one JSON row per file (`path`, `name`, `bytes`, and
  `image: true` for a picture's workspace copy) to the text part, and `readContentParts(content, fromUser)`
  lifts it back into `entry.files` — **only for a user turn** (`kind === "user"`), and from the **last** tag
  (`lastIndexOf`), because a message may quote the tag in its own prose or a model may quote it back: strip
  either and the row loses half its text and grows pills that are not ours. `groupTranscript` must not fold it;
  `queue-actions.ts` `displayText` strips it too, since that text is what "edit queued message" refills the box
  with, and a block left there is re-typed and sent twice. A send whose text is *only* the block shows as
  `[file]`, never blank. Upstream honours the paths as `file_paths` on `Handoff` / `Agent` /
  `SendAgentMessage` (`letta-code/src/tools/impl/agent-files.ts`, ≤10 paths and ≤32 MiB per launch), and
  `tool-summary.ts` names them in the step line — the arguments are opaque JSON to us, so the rendering needs
  nothing upstream to do.
- **Stop cannot cancel a local generation, and the app-server says it did.** The abort controller is wired
  to nothing; the turn ends at the model's **next chunk**, so Stop during prefill lets llama.cpp finish. Abort
  must use `request()`, not `send()`: a second press returns no frames and a stale runtime answers
  `success: false, error: "Runtime is no longer active"`, visible only in `abort_message_response`.
  `use-conversation.ts` shows its own "Stopping" line for the gap. A real fix is upstream's:
  docs/upstream-notes.md#stop-cancellation-call-chain.
- **`tool_return_message` has two shapes and one call emits several frames.** A live delta carries singular
  `tool_call_id`/`status`/`tool_return` **and** a `tool_returns[]` array (absent from `protocol_v2.ts` —
  untyped); history keeps only the singular fields. A running snapshot and a canonical frame arrive with
  different ids and no `otid`, so `web/src/lib/messages.ts` keys returns `return:<tool_call_id>` on both paths;
  the later frame carries the **corrected** status (the snapshot says `success` even for a command that
  fails, and the store persists the snapshot's — upstream's bug):
  docs/upstream-notes.md#tool-return-message-capture-detail.
- **Every tool call arrives as `approval_request_message`**, approved or not — the transcript labels it
  "Tool". The real prompt is the `control_request` frame driving `ApprovalSheet`. The live activity line
  (`LiveActivityLine.tsx`, grammar in `web/src/lib/working.ts`) reads the same fact twice over: a live tool
  call is an `approval_request`-kind entry (`tool_call` is history's kind), and a mid-turn streamed entry
  keeps its `streaming` flag until `turn_finished` settles it — so **only the newest main-agent entry may
  claim the current phase**; an older reasoning block's stale flag once claimed "Thinking" over a running
  Bash call. The line heads the live steps fold (closed by default; `lib/steps-view.ts` remembers the switch)
  or stands alone until a fold exists; silence with nothing running reads `Waiting for model` from its first
  second, amber only after `STALL_AFTER_MS` (five minutes) without the `modelCallActive` witness, while
  `STALL_PROBE_AFTER_MS` keeps the reconciliation probe early. The turn timer rides `__bff_activity` as
  `started_at` so a reload mid-turn keeps counting. And a `Not connected` error — the exported
  `LINK_DOWN_MESSAGE` of `web/src/lib/link-status.ts`, matched by identity — clears itself when the tab's
  link rises back to live; error words that came from the server never do.
- **A `CodeMode` script can raise that same frame** (letta-code 0.34.98): a nested approval is shaped like a
  direct one and carries **no provenance field**, so the only marker is the `script-` prefix upstream mints
  on the tool call id (`script-tool-scope.ts`). `readApproval` maps it through
  `web/src/lib/approval-origin.ts` and the sheet says "Code Mode script" plus how many approvals are queued
  behind the one shown (the sheet renders `approvals[0]` only) — it decorates and never gates, because the
  prefix is a convention, not a contract. Upstream also skips `WAITING_ON_APPROVAL` for a nested request, so
  the card arrives over a transcript whose activity line still reads as running.
- **`AskUserQuestion` is an asynchronous question card, not an approval** (since 0.34.1;
  `AskUserQuestionAsync` under the old model-facing name). It never raises a `control_request` and is in no
  default toolset; it is offered only via `input.payload.client_preferences.toolset.include` (omitted =
  inherit; supplied = **replaces** the per-conversation snapshot in settings.json; `{}` clears; additive to
  the base toolset, validated against bundled names). The BFF stamps `include: ["AskUserQuestion"]` on every
  browser `create_message` relay (`session/protocol.ts` `withWebClientPreferences`) — the same value each
  time, so the sticky snapshot never drifts; BFF syncs carry no preferences.
  - The return is an immediate, persisted receipt `{type:"ask_user_question",version:2,toolCallId,questions}`,
    so a pending question survives tab-away, reconnect and history rebuild. `messages.ts` promotes each
    receipt to a standalone `question` entry (parsed with `@letta-ai/letta-code/ask-user-question`, the same
    module upstream uses), `groupTranscript` never folds it, and `QuestionCard` renders it; Skip is
    `status:"dismissed"` with no answers.
  - The answer is an **ordinary user message** (upstream's `prepareAskUserQuestionNotif`, a
    `<task-notification>`; `taskEntry` lifts `<ask-user-question-response>` into `entry.questionResponse`,
    making the card read-only), from any device or Telegram. The push says "Asked a question and is waiting for
    your answer" when the last turn carried a receipt (`bff/src/push/turn-watcher.ts`).
- **Outbound `MessageChannel` sends become standalone `channel_send` entries** (`promoteChannelSends`,
  `ChannelSendCard`, never folded), so the transcript shows the message, not the agent's claim. Only
  `send` / `send-rich` / `upload-file` count (the tool also reacts, binds threads, downloads). The paired
  return's `status === "error"` is the **only** failure signal (success text: `Message sent to telegram
  (message_id: N)`, `letta-code/src/channels/message-channel-executor.ts`). No return yet = pending, with **no**
  delivery badge.
- **Every model text part is an `assistant_message`, even `"\n"`.** `groupTranscript` drops blank text and
  folds **only steps** (reasoning, tool calls, reminders, subagent replies): every user message and every
  non-blank agent text is a visible bubble wherever it falls, and a text ends the current step run — an
  earlier design folded intermediate text into the run as its headline, which read as a collapsed message.
  So a turn that works, speaks, and works again renders as fold / bubble / fold. A run the Filter sheet's
  `thinking` / `tool_runs` switches leave with no steps renders as its messages, not "0 steps".
- **Provider errors arrive as JSON**: `localProviderErrorDetail` (`local-provider-errors.ts`) appends
  `JSON.stringify()` of `responseBody`/`data`/`body`/`detail`/`code` to the terminal `loop_error`;
  `splitErrorDetail` (`messages.ts`) lifts the payload's `message` as headline and keeps the body behind a
  disclosure.
- **A reload retires our echo by `otid`, never by key.** The store keys a sent message `ui-msg-N` and keeps
  our `client_message_id` only as `otid`, while our echo is keyed by the client id. `mergeStreamIntoHistory`
  compares user entries on `otid` (`TranscriptEntry.otid`, both paths) and the stored copy wins, taking any
  delivery note; an unrecorded send keeps its echo and `Send again`. The retirement is remembered on the
  stream index (`supersededOtid`, carried across `commitHistory`'s rebuild) so a queued echo landing just
  after a reload is not duplicated.

## Unanswered requests after a socket drop

`bff/src/session/inflight.ts` journals a forwarded, unanswered request that carries a browser `request_id` —
an idempotent read on its allow-list, or an `input` with a `client_message_id`.
`SessionRegistry.handleUpstreamReconnected()` settles it **after** `resubscribe()` (not on
`onStateChange("connected")` — a command routes only once the scope is subscribed): a safe read or such an
`input` is re-sent **once under the same BFF `request_id`** (the listener de-dupes `input` by
`client_message_id`, `src/websocket/listener/input-disposition.ts`). Everything else — most writes, and
fire-and-forget commands with no top-level `request_id` such as approval answers — is never replayed.
`list_memory` stays off the allow-list (its chunk-merged answer would duplicate). `__bff_error` codes:
`not_sent` (never left; resend is free) and `delivery_uncertain` (written, then the socket died).
`web/src/lib/delivery.ts` renders the note under the bubble and a `Send again` reusing the same
`client_message_id`.

**The browser's own socket is the other half, and the client watches it.** `web/src/lib/session-client.ts`
writes `__bff_ping` every 20 s while the tab is visible and declares the socket dead on 45 s of total
silence — the upstream keepalive's rule turned around, for a worse case: a phone's half-open WSS through
the tunnel never fires `close`, so `send` succeeds into nothing and the message is gone while the row looks
delivered (LET-42). The BFF answers `__bff_pong` in `handleSessionMessage`, ahead of the rate limit; neither
frame is forwarded, sequenced or journalled. Any inbound frame rearms the deadline — our own pings do not,
or a silent-but-writable socket would be believed forever. A **hidden tab runs no deadline**: its timers are
throttled, and a false verdict would drop a working link; foregrounding pings at once instead. When a socket
does close, `rejectAllPending` answers every pending request `delivery_uncertain` — an unknown is a verdict,
not silence — while a plain timeout keeps no code, because a slow answer is not a lost one.

**A dropped delivery is a resync, never a silent hole.** Bun returns `0` from a `send` it discards for a
browser that is not keeping up, and the client cannot notice: the sequence is global and a session sees
only its own scopes' frames, so a hole reads as a healthy stream while pings keep answering. The BFF
treats a `0` from a fan-out or replay write as that session's loss and answers with the one verdict the
client already acts on — an unsolicited `__bff_resume_result {resync_required: true}` — once per gap,
re-armed by that session's next `__bff_resume`; the first drop of a gap logs and later ones count, so
the resume reports the whole gap (a locked phone would else print tens of lines a second). Beside it,
foregrounding a web app that still claims to be processing reloads the open conversation once
(`use-conversation.ts`): a half-open socket waits up to 45 s for the watchdog's verdict, and a person
with a reload button wins that race.

**A held text message outlives its echo.** `web/src/lib/send-outbox.ts` keeps `unsent` / `uncertain` sends
per conversation in `sessionStorage` and restores them after a reload, reconciled against loaded history by
`otid` (a web send's record carries our `client_message_id` there — not a `client_message_id` field, which
the store never writes), pruned at 24 h. `holdableSend` is the gate: only a send whose whole payload is its
text is held, because restoring an attachment or structured send as plain text would resend different bytes
under the same `client_message_id`. `refused` is held by nobody: that note needs the person's own edit.

## Live-only data the BFF keeps

- **A history reply is bounded on the way out** (`bff/src/session/history-images.ts`, wired in the registry's
  correlated-reply path next to the `get_tree` size merge): oversized inline base64 pictures in a
  `conversation_messages_list_response` are replaced with a preview of themselves from a hot LRU cache, and
  an undecodable one is dropped. The store is never touched — an old conversation with 55 MB of stored PNGs
  opens because of this, not a migration — and what the model is given is unchanged, so *what the browser is
  handed is not what the store holds*. `sendText` also logs a >1 MB frame Bun dropped or backpressured.
- **Turn errors** (`loop_error`, `turn_finished.error`) are never stored upstream. `bff/src/session/turn-errors.ts`
  keeps the last few per scope in memory (`GET /api/turn-errors`); `mergeTurnErrors` slots them into the
  rebuilt transcript by date. The failure push carries the error's first line.
- **Token usage** comes from one `usage_statistics` delta per model step (`turn_finished.usage` needs CLI
  `execution_settings`, never set). `bff/src/session/turn-usage.ts` folds every scope's steps (skipping
  `subagent_id` deltas, which share the parent's scope) and serves the last finished turn plus the in-flight
  one at `GET /api/turn-usage`; the web refetches on each usage delta and `turn_finished`, and the BFF observes
  frames **before** fan-out so the refetch finds the step. Per-browser `localStorage` folding made devices
  disagree. pi-ai's `prompt_tokens` is **net of the prompt cache** (`cached_input_tokens`, llama.cpp's slot
  cache): an 85k context behind a 790-token prompt is a cache hit.
- **The per-agent step limit is the BFF's**, not upstream's `max_turns` (that rides the browser's runtime, so
  cron/Telegram turns would be uncapped, and it pins runtimes and replaces the shell's `MEMORY_DIR`).
  `bff/src/session/step-limit-watchdog.ts` keeps its own step count (`turn-usage.ts` forgets the turn at
  compaction). At the limit (`bff/src/agents/step-limit.ts`, Agent → General's **Model call limit**) it sends
  `abort_message` with the turn's `run_id`, only on a step that asked for a tool (its `approval_request_message`
  precedes `usage_statistics`; a final answer is never stopped), parks queued user messages (`resume_queue` after the finish) and drops the run's "Interrupted"
  status. On `aborted: true` the `cancelled` `turn_finished` is rewritten to `max_steps` with an injected
  `loop_error`, in `translate` (first in `onFrame`), before any consumer. A user's Stop that landed first keeps
  its finish; an unseen stop is forgotten on reconnect (releasing its parked queue). Limits: a running call
  finishes its prefill, and the model is told "the user interrupted" (`interrupt_recovery_alert.txt`) —
  `abort_message` carries no reason.

- **A deleted conversation drops all of it, now.** There is no delete verb upstream, so the BFF's own
  deletion (`bff/src/conversations/deletions.ts`) has to forget what this section lists: the replay
  ring's frames for the scope, the activity set, the turn-error log, the token usage (memory *and*
  its `context-usage.json` record) and the step-limit state. It must, because the app-server hands
  conversation ids out again — *max surviving + 1* — so anything kept would be read as belonging to
  whichever conversation wears the id next. The push watcher likewise never announces a finished turn
  in a deleted conversation (a turn already in flight still finishes).

## Turn push settling

One request spans several turns. `bff/src/push/turn-watcher.ts` holds a finished turn until the scope has had
nothing processing (`update_device_status`), nothing runnable queued (`update_queue`, paused excluded) and no
pending/running subagent (`update_subagent_state`) for `SETTLE_MS` (5 s), then pushes the **last** outcome,
capped at `MAX_HOLD_MS` (30 min). Whether a session is watching is decided when due. Titles name the agent
(`agent_retrieve`, cached 10 min in `push/agent-names.ts`, "Letta" on failure).

## Signed-out is not offline

A refused upgrade reaches the browser as close 1006, like a dropped network.
- `/ws` resolves the session like HTTP (`bff/src/auth/resolve-session.ts`: cookie, else the Access JWT,
  minting a cookie onto the 101). A signed-out upgrade is **accepted, sent `__bff_auth_required`, and closed
  4401** — a close code is the one signal a browser can read.
- An expired **Cloudflare Access** login is blocked at the edge. After two failed opens `SessionClient` probes
  `/api/status` with `redirect: "manual"` (`web/src/lib/auth-probe.ts`): `opaqueredirect`, 401/403 or
  `authenticated: false` → link state `signed-out`; `use-session.ts` reloads once (at most every 5 min), then
  shows a "Sign in again" button. A network error keeps the ordinary backoff.

## Rendering cost while streaming

- **A streaming bubble parses only its unsettled tail**: `Markdown` with `streaming` cuts at
  `settledPrefixLength` (`web/src/lib/markdown-stream.ts`) into two memoised `MarkdownBlocks` inside one `.md`
  (siblings, because `.md > :first-child/:last-child` reset margins). The cut refuses a code fence's inside and
  anything that may span a blank line (lists, quotes, tables, indented continuations); a settled message is
  parsed whole.
- **Past 150 rows, off-screen rows are skipped**: `.messages.long` sets `content-visibility: auto` on direct
  children inside `@supports (overflow-anchor: auto)` (Safari untouched). Rows that `:has()` an open `.sheet`,
  `.sheet-scrim` or `.lightbox` are excluded — a new overlay in a row needs one of those classes or the
  selector. No JS windowing: `MessageItem` keeps local state and find-in-page would break.
- `sortedEntries` sorts only when `inArrivalOrder` finds the map out of order.
