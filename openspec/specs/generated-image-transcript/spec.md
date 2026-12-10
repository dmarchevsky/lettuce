# generated-image-transcript Specification

## Purpose

What a picture an agent draws costs the conversation it was drawn in. The picture is two different things:
the pixels a model needs to look at to decide whether to draw again, and the file a person opens to keep.
Until now they were the same bytes, so every replay of every later turn carried full-resolution PNGs and a
conversation that had drawn pictures enough stopped opening at all. This capability separates the two, says
what a browser may be handed, and says how the full-resolution file comes back.

## Requirements

### Requirement: A drawn picture reaches the conversation as a bounded preview

The image content a `generate_image` result gives back SHALL be a preview, not the full-resolution picture:
`image/jpeg`, longest edge at most **512 px**, at most **48 KB** raw. A picture already at or under **128 KB**
SHALL travel unchanged rather than be re-encoded for nothing. A preview that cannot be produced SHALL be said
in words, not answered by quietly carrying the full picture.

#### Scenario: Two full-resolution pictures from one call

- **WHEN** a `generate_image` call draws two 1024×1024 PNGs of ~3 MB each
- **THEN** the answer carries, for each picture, the full bytes to save and a separate preview
- **AND** each preview is `image/jpeg` with a longest edge of at most 512 px and at most 48 KB
- **AND** the JSON the tool result contributes to the transcript is under 150 KB in total, not ~8 MB

#### Scenario: Ten such calls in one conversation

- **WHEN** an agent has drawn ten calls of two pictures each in one conversation
- **THEN** that conversation's `messages.jsonl` is under 2 MB
- **AND** the conversation opens on a phone in seconds

#### Scenario: A picture too small to be worth re-encoding

- **WHEN** the picture a server returned is at most 128 KB
- **THEN** the answer carries that picture as it arrived, with its own media type
- **AND** no preview is built

### Requirement: The full-resolution file stays on disk and is named in words

The full-resolution picture SHALL still be written into the agent's workspace under `generated/`, at the
path the tool's own text names, and the text of the result SHALL keep saying what was drawn, at what size,
with which seed and parameters, and where each file was saved. The preview changes what travels; it removes
nothing a person or a model could ask for.

#### Scenario: The words still point at the file

- **WHEN** a call draws two pictures
- **THEN** the text names both saved paths, one per picture, in the order the pictures appear
- **AND** the bytes on disk are the full-resolution originals, byte for byte what the server returned

#### Scenario: The model still knows what it drew

- **WHEN** the turn continues after a draw
- **THEN** the model's history carries a picture it can see for each one that travelled
- **AND** it can ask for the file by name to look closer or link it

### Requirement: An old oversized inline image is normalised for the browser, never rewritten on disk

When the BFF relays a `conversation_messages_list_response` to a browser, every inline base64 image part
bigger than the same bound SHALL be replaced with a preview of itself, built once per distinct picture and
cached while it stays hot. The messages, their order and their text SHALL otherwise reach the browser
unchanged. The stored transcript SHALL NOT be written to, and what the model is given SHALL NOT change.

#### Scenario: The 55 MB conversation

- **WHEN** a browser asks for the history of a conversation whose stored messages are ~55 MB of inline PNGs
- **THEN** the page the browser receives is bounded in bytes (each inline image part at or below the bound,
  whole response measured in single-digit megabytes, not tens)
- **AND** the conversation opens instead of timing out
- **AND** asking again right away is cheap, because the previews were cached

#### Scenario: A picture that cannot be decoded

- **WHEN** an oversized inline part cannot be decoded into a preview
- **THEN** that part is dropped rather than handed over whole
- **AND** the message's text and the other pictures are untouched
- **AND** the drop is visible in the BFF log with the size it saved

#### Scenario: Small parts and other traffic

- **WHEN** a history page carries no oversized part
- **THEN** the response is forwarded as it arrived, with no re-encode and no re-order
- **AND** no other frame type is touched by this normalisation

### Requirement: A history page is bounded and history gets its own clock

A cold start SHALL ask for at most **100** messages per page, and `conversation_messages_list` SHALL be
allowed **120 s** rather than the blanket 30 s every other request gets. Older pages SHALL still be fetched
only when the reader asks, and the newest page SHALL still paint before they arrive.

#### Scenario: A long conversation

- **WHEN** a conversation has more messages than one page
- **THEN** the first page arrives and paints, and the wall says older messages exist
- **AND** a slow page that takes a minute is waited for rather than abandoned at 30 s

### Requirement: A preview opens at the file's full resolution, and degrades when the file is gone

Tapping a picture a tool drew SHALL open the full-resolution file named in that same result when that file
is in the agent's workspace, through the BFF's existing inline file route — same session, same `/work` clamp,
no new way to read a file. Otherwise the lightbox SHALL show the preview it already had, offering no error
for a file nobody promised. A picture the person attached keeps today's behaviour exactly.

#### Scenario: The file is there

- **WHEN** a person taps a drawn picture whose `generated/…png` still exists
- **THEN** the lightbox shows the file, not the 512 px preview
- **AND** the picture is fetched lazily, only when it is opened

#### Scenario: The file is gone

- **WHEN** the named file no longer exists
- **THEN** the lightbox shows the preview it already had
- **AND** nothing on the row claims a failure

#### Scenario: An ambiguous result

- **WHEN** a result names a different number of paths than the pictures it carries
- **THEN** the tap shows the preview, and no path is guessed onto a picture

### Requirement: A frame too big to deliver leaves a trace

When a frame larger than 1 MB is sent to a browser, the BFF SHALL record the outcome of the send whenever it
was not a clean accept, with the frame's byte size; and a history response carrying over 4 MB of inline pictures SHALL be logged with
its size. The transcript failing to load with nothing in any log is what this is for.

#### Scenario: A browser that cannot keep up

- **WHEN** a large frame is sent to a session whose socket reports backpressure or drops it
- **THEN** the log says which frame, how big, and what the socket answered
- **AND** nothing about the turn changes

### Requirement: The tool's mod reloads when its answer's shape changes

The rendered `generate_image` mod SHALL prefer the preview bytes for its image content while writing the
full bytes to disk, and its render version SHALL move so an existing install picks the new shape up on the
BFF's next connect without an operator step.

#### Scenario: An install that already had the old mod

- **WHEN** the BFF reconnects to an app-server that was given the v2 mod
- **THEN** the mod file is rewritten and reloaded, and the next draw returns previews

### Requirement: A message too big to be read back is refused before it is written

A message's inline pictures SHALL be bounded on the way in, at **2.5 MB** of base64 for one message, because
a conversation carrying more than about 3.2 MB of attached picture data in one history page never answers that
read again: the size is not about speed, it is about the conversation surviving. The refusal SHALL answer the
request that came in — its own `request_id`, a message that says what to do — and SHALL NOT be a silent drop.
The web composer SHALL encode to stay inside it without the user meeting the refusal.

#### Scenario: Four photos at the composer's ceiling

- **WHEN** a user attaches four phone photos to one message
- **THEN** the web app sends four pictures whose base64 together stay under 2.5 MB
- **AND** the conversation still opens afterwards

#### Scenario: A client that ignores the bound

- **WHEN** any client sends an `input` whose inline pictures exceed the bound in one message
- **THEN** the BFF refuses it with that request's id and `code: attachment_too_large`
- **AND** nothing is written, so the conversation is unchanged

### Requirement: A conversation of attachments stays readable

The BFF SHALL answer a conversation's history by reading upstream in pages small enough that any one of them
can be answered, when a single page cannot be, and SHALL give the browser one reply of the shape it asked for.
A conversation that was already unreadable before this SHALL open again, unless a **single message** on its own
is too big to be carried — in which case the BFF SHALL say so in its log rather than go quiet.

#### Scenario: A page that never comes

- **WHEN** a requested history page has gone unanswered for eight seconds
- **THEN** the BFF re-reads the same window in pages of at most five messages, halving the page when one will
  not come, until the window is filled, or one message on its own refuses to arrive, or the answer is already
  big enough to be a page of its own (**2 MB** of content — a rescued answer is still one reply a phone has to
  take, so it is cut at a message boundary and the cursor names the last message kept)
- **AND** the browser receives one response under the id it asked with, with `has_more` true only when there is
  both more to come and a cursor to continue from — never more claimed with nowhere to go
- **AND** a request the rescue answered is finished: no reconnect re-reads the page that could not be answered,
  and the original reply, if it ever turns up, reaches nobody

#### Scenario: A whole attachment roll, measured live

- **WHEN** five legal messages each carry a ~0.6 MB picture into one conversation — over the cliff together,
  each legal alone — and the conversation's history is asked for as one page of a hundred
- **THEN** it arrives, with all five messages and every picture bounded, having taken longer than the eight
  seconds a one-page read is allowed
