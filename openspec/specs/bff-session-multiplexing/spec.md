# bff-session-multiplexing

## Purpose

The BFF is the only thing in this deployment that talks to the letta app-server, and it holds exactly
one WebSocket there: opened at boot, re-subscribed after every drop, never closed because a browser
went away. Every browser session multiplexes over that single connection, which turns "my phone
backgrounded the tab" into a non-event: the turn keeps running, its frames are journalled, and the
tab catches up on return instead of losing the work. This capability is the set of promises that
single connection buys the user — turns that survive a dropped tab, replay of what was missed,
resumption of interrupted turns after an app-server restart, a redeploy that drains before it exits,
and a retry loop that treats an absent app-server as an ordinary Tuesday rather than a crash.

## Where it lives

- `bff/src/upstream/connection.ts` — `UpstreamConnection` (the one socket, backoff, owner syncs, the
  reconnect re-subscribe and the periodic scope sweep) and `HandshakeTolerantClient` (the permanent
  socket `error` listener that keeps a failed handshake out of the process).
- `bff/src/session/registry.ts` — browser sessions, `request_id` translation, the fan-out of
  unsolicited frames, `handleResume` (`__bff_resume` → `__bff_resume_result`), the `__bff_ping` →
  `__bff_pong` answer beside `__bff_watching`, and the fact that a browser `close` only removes the
  session.
- `bff/src/session/protocol.ts` — the BFF's own envelope: `BffResumeCommand`, `BffWatchingCommand`,
  and now `BffPingCommand` / `BffPongMessage`.
- `bff/src/session/buffer.ts` — the global monotonic ring buffer (`scopeKeyOf`, `MAX_REPLAY_FRAMES`
  = 1000, `resyncRequired`).
- `bff/src/session/inflight.ts` — the journal of forwarded-but-unanswered requests and the
  `not_sent` / `delivery_uncertain` codes on `__bff_error`.
- `bff/src/shutdown.ts` — `drainActiveTurns`, with `SHUTDOWN_DRAIN_TIMEOUT_SECONDS` in
  `docker/compose.yml` and the matching `stop_grace_period`.
- `bff/src/index.ts` — `/ws` (origin check, session resolution, the `4401` "signed out" close),
  `GET /readyz` (`app-server connecting|disconnected`), the boot line `App-server: <url>`, and the
  one place `onFrame` hands every upstream frame to the consumers and then the browsers.
- `web/src/lib/session-client.ts` — `from_seq` resume, `lastSeq`, link states, the `resyncing`
  transition on `resync_required`, the verdict it hands its own pending requests when the socket
  closes, and the browser-side watchdog (`PING_INTERVAL_MS` 20 s / `PONG_DEADLINE_MS` 45 s, armed only
  while the tab is visible).
- `web/src/lib/protocol.ts` — `isBffControlFrame` (`__bff_` prefix) and the control-frame union a
  `__bff_pong` joins.
- The app-server's WebSocket is reached at the container's own loopback
  (`LETTA_APP_SERVER_URL=ws://…:4500` in `docker/compose.yml`); `bff` and `channel-gateway` join its
  network namespace (`network_mode: "service:app-server"`) and it publishes no port of its own.

## Upstream boundary

- Turn ownership, queued messages, pending approvals and terminals belong to the app-server
  *connection* that created them (`letta-code`
  `src/websocket/listener/connection-lifecycle.ts`). That is why the BFF's connection is permanent:
  with another subscribed connection always present, none of that cleanup runs.
- Since letta-code 0.34.2, queued messages are process-owned and run when a subscribed connection
  returns; the BFF relies on that rather than re-sending queues itself.
- A `sync` carrying a runtime scope is what subscribes a connection to that scope and replays its
  state; `resume_interrupted_turn` marks the sender as the conversation's execution owner
  (`listener/recovery-sync.ts`, `sync-replay.ts`). There is no wildcard subscribe, which is why the
  BFF enumerates scopes.
- Incident history: `docs/upstream-notes.md#bff-redeploy-drain` and
  `docs/upstream-notes.md#bff-ws-error-crash-story`.

## Requirements

### Requirement: A browser disconnect never reaches the app-server

The BFF SHALL hold exactly one WebSocket to the app-server, opened at boot and never closed in
response to a browser event, so an in-flight turn survives any number of tabs closing, backgrounding
or reloading.

#### Scenario: Phone backgrounds the tab mid-turn

- **WHEN** a turn is running and the browser drops its `/ws` socket
- **THEN** the agent keeps working and the turn's frames keep arriving at the BFF
- **AND** the app-server observes no disconnect, so the turn is not cancelled and its pending
  approvals are not rejected
- **AND** the tab shows the answer when it comes back

#### Scenario: Many sessions, one upstream connection

- **WHEN** any number of browser sessions open, disconnect and reconnect over the life of the BFF
  process
- **THEN** the BFF opens no second upstream socket and never closes the one it has
- **AND** the BFF log prints `Upstream connected: letta-code …` once per app-server socket
  re-establishment, not once per browser

#### Scenario: A browser's own request ids stay inside the BFF

- **WHEN** a browser sends a command carrying its own `request_id`
- **THEN** the BFF allocates the upstream `request_id` and forwards the command under it
- **AND** the browser receives its answer with the `request_id` it sent, so it never learns the
  upstream one

### Requirement: Frames a session missed replay from the BFF ring buffer

Every unsolicited upstream frame SHALL be stamped with a BFF-assigned monotonic sequence number and
kept in a bounded ring buffer, so a returning session can ask for exactly what it missed with
`__bff_resume {from_seq}`.

#### Scenario: A tab returns after a short absence

- **WHEN** a session reconnects and sends `__bff_resume` with the last sequence it saw
- **THEN** the BFF answers `__bff_resume_result {from_seq, latest_seq, replayed, resync_required:
  false}`
- **AND** it then replays the buffered frames newer than `from_seq`, narrowed to the scopes that
  session has subscribed, in sequence order and each carrying the same sequence it was buffered under
- **AND** the client's link state returns to live

#### Scenario: A replay is capped

- **WHEN** the frames needed to cover a session's gap exceed `MAX_REPLAY_FRAMES` (1000) or have
  already been evicted from the ring
- **THEN** the BFF sends no frames and answers `resync_required: true` instead of streaming a huge
  catch-up that would stall every other session

### Requirement: A gap the buffer cannot cover rebuilds from conversation history

When the BFF answers `resync_required: true`, the web client SHALL rebuild the conversation from
`conversation_messages_list` rather than treat a partial replay as complete.

#### Scenario: The tab was away longer than the buffer

- **WHEN** a tab returns after the ring has overwritten what it missed, or after a BFF restart
  cleared it
- **THEN** the client sees `resync_required: true`, moves its link state to `resyncing`, and reloads
  the transcript with `conversation_messages_list` (cursor `next_before` / `has_more`)
- **AND** a message the user sent that the app-server stored is retired by its `otid` rather than
  shown twice

### Requirement: Queued user messages run when a subscribed connection is present

Because the BFF's connection is the only subscribed connection and it never closes, user messages
queued behind a running turn SHALL run when the turn ahead of them finishes, whether or not a
browser is attached at that moment.

#### Scenario: A second message sent from a tab that then closes

- **WHEN** the user sends a message while a turn is in flight and closes the tab before it is
  answered
- **THEN** the queued message runs when the running turn finishes
- **AND** its answer is present when the tab reloads the conversation

### Requirement: The BFF's own syncs are owner syncs and the browser's are not

The BFF SHALL mark its reconnect re-subscribe and its periodic scope sweep as the conversation's
execution owner by sending `resume_interrupted_turn: true`, and SHALL leave browser-originated
`sync` commands as observer syncs without that flag.

#### Scenario: The app-server restarted with a turn left waiting on unsafe calls

- **WHEN** the app-server comes back and the BFF re-subscribes the scope it owned
- **THEN** the interrupted turn resumes at once with its replay-unsafe pending tool calls denied,
  instead of waiting for a user message a cron or Telegram conversation may never receive

#### Scenario: A browser syncs the conversation it is looking at

- **WHEN** a browser sends `sync` for its scope
- **THEN** the command is relayed without `resume_interrupted_turn` and cannot resume or restart a
  turn on its own

#### Scenario: A conversation no browser has ever opened

- **WHEN** a cron or channel-gateway turn runs in a conversation no browser has touched
- **THEN** the periodic sweep (agent list, then each agent's conversation list) finds the scope and
  owner-syncs it, so its events reach the BFF and its push triggers fire

### Requirement: A bff redeploy drains in-flight turns before it exits

On SIGTERM the BFF SHALL wait until no conversation reports a turn in progress, up to
`SHUTDOWN_DRAIN_TIMEOUT_SECONDS`, before closing its upstream socket, and a second signal SHALL end
the wait immediately.

#### Scenario: Redeploy while a turn is running

- **WHEN** `bff` is redeployed while a conversation is processing
- **THEN** the BFF logs `Draining before shutdown: waiting on …` and exits only after the turn
  finishes
- **AND** no "Conversation is still busy because run … remained active" error push arrives about five
  minutes later

#### Scenario: A turn that never ends

- **WHEN** the drain timeout expires with a turn still running (one parked on an unanswered approval
  keeps its scope active too)
- **THEN** the BFF logs the timeout and exits rather than holding the deploy open forever

### Requirement: A refused upstream handshake is retried, never fatal

A failed handshake to the app-server SHALL be logged and retried with backoff (500 ms doubling to a
15 s ceiling) for as long as the process lives, and SHALL NOT end the BFF process.

#### Scenario: The app-server is not listening yet

- **WHEN** the BFF starts before the app-server's WebSocket accepts connections, as on a cold
  container start
- **THEN** each attempt fails, the first and every twentieth is logged with the socket's own reason,
  and the process stays up
- **AND** the attempt that succeeds re-subscribes every known scope and runs a sweep for scopes never
  seen

#### Scenario: The operator asks whether the app-server is reachable

- **WHEN** the operator fetches `GET /readyz`
- **THEN** a connected upstream answers `ok`
- **AND** a connecting or disconnected one answers 503 naming which of the two it is; what deployment
  makes of that answer is `state-and-deployment`'s claim

### Requirement: A browser cannot reach the app-server directly

The app-server's WebSocket SHALL be reachable only from inside its own network namespace with the BFF
as its only client, so no browser can authenticate to it or hold a connection to it and the BFF is
mandatory.

#### Scenario: Something off-container tries to open the app-server socket

- **WHEN** a client outside the app-server's network namespace attempts a WebSocket connection
- **THEN** there is no published port to reach it on — `docker/compose.yml` publishes only the BFF's
  port
- **AND** the only credential the app-server accepts on an upgrade is the `Authorization: Bearer` header
  the BFF sends, a header no browser can set on a WebSocket

#### Scenario: The app-server lives on another host

- **WHEN** `LETTA_APP_SERVER_TOKEN` is set for an off-loopback `LETTA_APP_SERVER_URL`
- **THEN** the BFF authenticates the upgrade with `Authorization: Bearer <token>`, a header a browser
  cannot set on a WebSocket
- **AND** the BFF says at boot what a remote app-server costs — the loopback-only tool callbacks, the
  sidecars, the agent workspaces and the coding-worker CLIs are absent there

### Requirement: A command whose answer the socket lost gets a verdict

After the upstream socket reconnects, the BFF SHALL settle every forwarded request it still has no
answer for: an idempotent read from its allow-list, or an `input` carrying a `client_message_id`, is
re-sent once under the same BFF `request_id`; anything else is reported to the browser as an unknown
outcome rather than left to time out.

#### Scenario: A safe read was in flight when the socket dropped

- **WHEN** the upstream socket dies with an allow-listed read unanswered and then reconnects
- **THEN** the BFF re-sends it exactly once, after the re-subscribe so the command is routed, and the
  browser receives one answer

#### Scenario: A write was in flight when the socket dropped

- **WHEN** the unanswered request was a write with no de-dupe key — an approval answer, for instance
- **THEN** nothing is re-sent, and the browser is told the outcome is unknown
- **AND** a user message so affected shows its delivery note distinguishing `not_sent` from
  `delivery_uncertain`, and its `Send again` reuses the same `client_message_id` so a message that
  did land is not delivered twice

### Requirement: A silent upstream socket is declared dead and reconnected

The BFF SHALL send a WebSocket protocol ping on its upstream socket every 20 s and, when no pong
answers within 45 s, SHALL close that socket and reconnect through its ordinary retry path, re-syncing
every known scope (`bff/src/upstream/keepalive.ts`, `KEEPALIVE_PING_MS` / `KEEPALIVE_PONG_TIMEOUT_MS`
in `bff/src/upstream/connection.ts`).

#### Scenario: The app-server vanished without closing the socket

- **WHEN** the app-server's process is gone, or the network to it black-holes, and the socket still
  reports OPEN
- **THEN** within 45 s of the last pong — or of the connect that armed the deadline, if no pong has
  ever arrived — the BFF logs `Upstream keepalive expired (no pong within 45000 ms); reconnecting`,
  closes the dead socket once and opens exactly one replacement when the app-server accepts again
- **AND** browsers show "App-server offline" until it is back, then recover by themselves

#### Scenario: The keepalive is invisible to browsers

- **WHEN** pings and pongs pass on a healthy connection, or a whole expiry and reconnect runs
- **THEN** no frame is routed, journalled in the ring buffer or relayed to any browser for them

### Requirement: The upstream keepalive fails open

When the upstream socket offers no protocol ping/pong, or its pong listener cannot be attached, the
BFF SHALL run no keepalive on that connection and log that once, rather than guess at liveness and
tear down a connection that may carry running turns: an absent probe is no verdict.

#### Scenario: A socket without protocol ping

- **WHEN** the upstream client exposes no raw socket or one without `ping()`
- **THEN** the BFF logs that it runs no watchdog and the connection stays up past any deadline

#### Scenario: The pong listener is refused

- **WHEN** attaching the `pong` listener throws, whether or not the socket registered the listener on
  its way out
- **THEN** the BFF logs that it runs no watchdog, a pong arriving afterwards arms no deadline, and the
  connection stays up

### Requirement: A failed protocol ping ends the connection at once

When an armed keepalive's `ping()` throws, the BFF SHALL declare the connection dead immediately
rather than wait out the pong deadline, and SHALL take it through the same close-and-reconnect path as
any other dead verdict; no exception from the watchdog — a failing ping or a failing expiry handler —
SHALL escape to the process.

#### Scenario: The ping cannot be written

- **WHEN** the socket offers `ping()` and writing the protocol ping throws
- **THEN** the dead verdict is immediate with a reason reading `protocol ping failed: …`, and the socket
  is closed and reconnected once

#### Scenario: The watchdog itself throws

- **WHEN** the expiry handler raises while reporting a dead connection
- **THEN** the exception is caught and logged and the process keeps running

### Requirement: A shutdown drain is never cut short by the keepalive

Once SIGTERM starts the drain, a keepalive expiry SHALL NOT close or reconnect the upstream socket: the
drain owns the close (`upstream.requestShutdown()` in `bff/src/index.ts`).

#### Scenario: The keepalive expires mid-drain

- **WHEN** no pong answers while the BFF is draining in-flight turns before exit
- **THEN** the connection stays as it is and the BFF logs `keepalive: expired (…) during shutdown
  drain; the drain owns the close`

### Requirement: BFF file reads stay inside the app-server's read capacity

The app-server admits at most two concurrent `read_file` commands per connection and refuses a third with
`File read capacity reached`, and the BFF's own file reads share that one connection with browser file
reads it cannot see. The BFF SHALL keep no more than two of its own file reads in flight, and SHALL retry a
read the app-server refused for capacity rather than reporting it as a failure or as an absent file.

#### Scenario: Three of the BFF's own files are read at once

- **WHEN** the BFF asks for three files in parallel over the one upstream connection
- **THEN** at most two `read_file` commands are in flight at any moment, the rest wait, and every read
  answers with its content or with the honest "absent" — never with the capacity refusal surfacing as a
  502

#### Scenario: A browser read is already in flight

- **WHEN** a browser's own `read_file` occupies one of the app-server's two read slots while the BFF reads a
  file of its own
- **THEN** the BFF's read is retried after a short backoff and answers, instead of the caller seeing a
  failed or missing file

#### Scenario: A status read only wants to know if a file is there

- **WHEN** a status helper reads an optional file with a fallback for "missing" and the app-server answers
  the read with the capacity refusal
- **THEN** the refusal is retried for a bounded time, so a mod or a cron is not silently treated as
  unconfigured because the socket was busy with someone else's reads

#### Scenario: The app-server is refusing for some other reason

- **WHEN** a file read is refused with any error that is not the capacity limit
- **THEN** it is not retried: an absent path still reads as absent and any other failure is raised to the
  caller on the first answer, as before

### Requirement: A browser socket that says OPEN but answers nothing is declared dead

The web client SHALL write `__bff_ping` on its own socket every 20 s while its tab is visible, and SHALL
declare that socket dead when no frame of any kind arrives within 45 s — closing it and reconnecting at
once rather than waiting for a close event a half-open tunnel never sends. While the tab is hidden it SHALL
run no deadline: a background tab throttles timers, and a false verdict would drop a working link.

#### Scenario: A phone returns to a socket the tunnel killed

- **WHEN** the tab was backgrounded, its socket went half-open, and the tab becomes visible again
- **THEN** the client pings at once, and within 45 s of total silence closes the dead socket and opens
  exactly one replacement, so the status pill leaves "Live" and the ordinary resume replays what was missed

#### Scenario: A healthy link is never cut

- **WHEN** frames keep arriving — a pong, an app frame, a response to a request
- **THEN** the deadline is rearmed by each of them, the socket stays open, and no reconnect runs

### Requirement: A ping is answered by the BFF and never leaves it

The BFF SHALL answer a browser's `__bff_ping` with `__bff_pong` on its own socket, in the place it already
answers `__bff_resume` and `__bff_watching`: never forwarded to the app-server, never given a ring-buffer
sequence number, and never counted against that session's command rate limit.

#### Scenario: A ping arrives on a browser socket

- **WHEN** a browser session sends `{"type":"__bff_ping"}`
- **THEN** that socket receives `{"type":"__bff_pong"}` carrying no `__seq`, the app-server receives
  neither frame, and no other browser sees either one

#### Scenario: A session over its command budget still pings

- **WHEN** a session that has already hit `RATE_LIMIT_MAX_COMMANDS` sends a ping
- **THEN** the ping is answered with a pong like any other, while an ordinary command from that session is
  still refused

### Requirement: A send whose own socket closed before an answer gets a verdict

When the browser's own socket closes with a request still unanswered, the client SHALL settle that request
as an unknown outcome (`delivery_uncertain`) rather than as silence, so a user message shows its delivery
note instead of keeping a delivered look.

#### Scenario: The socket dies under a message in flight

- **WHEN** the browser socket closes while an `input` request has no answer
- **THEN** that request rejects with the `delivery_uncertain` code and the message's row shows "Delivery
  unconfirmed — the connection dropped before it answered" with `Send again`, whose click reuses the same
  `client_message_id`

#### Scenario: An answer that did arrive is not overwritten

- **WHEN** the app-server answered the request before anything dropped
- **THEN** the row keeps its ordinary look with no note, and nothing is held back to resend

### Requirement: A dropped send to a browser forces that session to resync

When Bun drops a fan-out or replay write to a browser session (`socket.send()` returns `0`), the BFF
SHALL tell that session to resync with an unsolicited
`__bff_resume_result {resync_required: true, latest_seq}`, and SHALL log the drop whatever the frame
size. It SHALL send the notice at most once per session until that session's next `__bff_resume`.
Enforced in `bff/src/session/registry.ts`.

#### Scenario: A dropped frame mid-turn

- **WHEN** a streamed frame to a browser session is dropped by send backpressure
- **THEN** the BFF sends that session `__bff_resume_result {resync_required: true, latest_seq}`
- **AND** the web client enters `resyncing`, reloads the conversation from history and re-primes live
  state, so the finished answer appears without a manual reload
- **AND** the BFF log records the drop

#### Scenario: Many drops instruct once

- **WHEN** consecutive fan-out writes to one session are all dropped
- **THEN** the BFF sends exactly one resync notice, and no further one until that session sends its
  next `__bff_resume`

#### Scenario: A healthy session is never instructed

- **WHEN** every fan-out write to a session is accepted by the socket
- **THEN** the BFF sends that session no unsolicited `__bff_resume_result`

### Requirement: Returning to the foreground reconciles a working conversation

When the web app returns to the foreground while the open conversation still claims to be processing,
the web client SHALL immediately reload that conversation's history and re-prime its live state,
rather than waiting for the socket watchdog's verdict. Enforced in `web/src/state/use-conversation.ts`.

#### Scenario: A phone slept through the turn's end

- **WHEN** the phone locks mid-turn, the agent finishes while the app is hidden, and the half-open
  socket delivers nothing
- **THEN** foregrounding reloads the transcript and the finished answer is visible within seconds,
  not after the watchdog's 45 s silence verdict

#### Scenario: Foreground while nothing is processing

- **WHEN** the app is foregrounded and the open conversation does not claim to be processing
- **THEN** no extra history reload is requested

### Requirement: An oversized stream update degrades instead of cancelling the turn

When an outbound stream update exceeds the app-server's wire byte budget, the app-server SHALL shrink
it in place — replace oversized tool-return content with a truncation notice, else emit a small
warning status delta — and SHALL let the turn continue. An unencodable stream frame SHALL NOT cancel
the active turn, and the BFF's ring buffer SHALL only ever hold frames that were encodable.

#### Scenario: An oversized tool-return delta survives

- **WHEN** a tool-return stream update exceeds the byte budget
- **THEN** the browser receives that delta with the return replaced by `… [display truncated]`,
  or a warning delta reading "A stream update was too large to display."
- **AND** the turn streams on to its normal end

#### Scenario: Resync after a degraded frame replays cleanly

- **WHEN** a browser reconnects and replays from the ring buffer after such a frame
- **THEN** replay proceeds with only encodable frames buffered
- **AND** the turn's completion still arrives
