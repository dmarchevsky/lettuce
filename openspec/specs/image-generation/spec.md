# image-generation

## Purpose

Image generation is a capability the app configures rather than hosts: the operator points it at any
OpenAI-compatible image endpoint or a stable-diffusion.cpp server, and every agent gains a
`generate_image` tool whose work the BFF does — the BFF holds the endpoint and its key, makes the draw
itself, and hands the pictures back so the model can look at what it asked for. Nothing image-server-ish
is baked into an image and nothing is bundled as a default model. This capability is that feature: the
`images` token that switches it, where its credential lives and why it is never echoed, when the tool
exists for an agent, what a draw returns and where its bytes land, and what Settings → Image generation
says when the feature is off or incomplete.

## Where it lives

- `bff/src/images/settings.ts` — the settings record (`enabled`, `api`, `baseUrl`, `apiKey`, `model`,
  `size`, `defaults`, `previewSize`, `timeoutMs`), `toPublicImagesSettings` (`hasKey`, never the key),
  `imagesConfigured` and `imagesEndpointUsable`, the bounds the tool reuses, `InvalidImagesSettingsError`.
- `bff/src/images/service.ts` — `ImagesSettingsStore` (0600, temp-file-then-rename, the whole
  read-modify-write queued), `generateImageTool`, `imageModelsTool`, `SAVE_DIR` (`generated`), the prompt
  and argument checks, `sdEffective` / `describeSdParams`.
- `bff/src/images/client.ts` — `drawImages`, the two wire dialects, the error text a refusal produces.
- `bff/src/images/sdcpp.ts` — `probeSdCpp`: the host's own models, samplers, schedulers and size limits.
- `bff/src/images/mod.ts` — `IMAGES_MOD_PATH` (`lettuce-images.mjs`), `renderImagesMod`,
  `imageToolSpecs` (`generate_image`, and `image_models` only for the sd-cpp dialect).
- `bff/src/images/routes.ts` — `GET|PUT /api/images/settings`, `GET /api/images/status`,
  `POST /api/images/test`, `GET /api/images/models`, `POST /api/images/draw-face`, and the 404 text while
  the token is off.
- `bff/src/images/status.ts` — `imagesStatus`: enabled, `configured`, `hasKey`, `modInstalled`,
  `modErrors` read back over the app-server's file channel.
- `bff/src/images/face.ts` — the avatar sheet's Draw path: the fixed style prefix, the prompt budget, the
  size ladder.
- `bff/src/index.ts` — the `ImagesSettingsStore` at `config.imagesSettingsFile`, `generate_image` and
  `image_models` in `toolHandlers`, and the images render in `renderAllMods`
  (`config.features.images && imagesConfigured(settings)`).
- `bff/src/internal-tools/mod.ts` — `savePictures`: base64 in the tool answer lands in the turn's own
  workspace and comes back to letta-code as image content parts.
- `bff/src/config.ts` — `imagesSettingsFile` (`IMAGES_SETTINGS_FILE`, default
  `/app/data/image-generation/settings.json`, on `bff-data`) and `features.images`.
- Web: `web/src/components/ImagesSection.tsx`, `web/src/lib/images.ts` (`describeImagesStatus`),
  `web/src/lib/settings-sections.ts` (the section's feature gate), and `web/src/lib/avatar-image.ts` for
  the Draw tab's crop path.
- `docker/agent-skills/image-generation/` — the shipped skill that tells an agent which parameters to
  choose (see `skill-scopes`).

## Upstream boundary

- The endpoint is pure configuration: which server answers, which models and sizes it takes, and whether a
  seed is honoured are that server's facts, read from it rather than assumed (`sdcpp.ts`, and the size
  error an OpenAI-style server gives back).
- The agent sees one native tool, registered by a BFF-rendered mod over the one upstream connection (see
  `bff-session-multiplexing`). The protocol has no way to unregister a tool, so rendering the mod with an
  empty tool list is the switch, and the pictures reach the model as ordinary image content parts.
- The `images` token itself, and the rule that a virtual token installs nothing, belong to
  `feature-profiles`; this spec describes only what is specific to image generation.

## Requirements

### Requirement: The `images` token is the whole feature, and it starts no container

Per `feature-profiles`, `images` is a virtual token: no Compose service declares it. While it is absent
every `/api/images/*` route SHALL answer 404 `Image generation is off: COMPOSE_PROFILES` and Settings →
Image generation SHALL not be offered at all.

#### Scenario: Token off

- **WHEN** `images` is not in `COMPOSE_PROFILES`
- **THEN** the Settings section appears nowhere, its routes 404, and no agent's tool list carries
  `generate_image` whatever the stored switch says

#### Scenario: Turning it on is a profile edit, not a rebuild

- **WHEN** the token is added and the stack is restarted
- **THEN** the previously saved endpoint, model and switch are exactly as they were and the tool appears
  with the next mod sync, because nothing image-specific is baked into an image — the token decides only
  whether the tool is offered

### Requirement: The endpoint and its key sit on the BFF's own volume and the key is never echoed

The settings file SHALL be written 0600 under `bff-data` — never on the state tree an agent's shell mounts
read-write — and every response SHALL reduce the key to `hasKey`.

#### Scenario: An agent cannot read the key it draws through

- **WHEN** an agent runs a shell in the app-server container and reads the whole state tree
- **THEN** the image key is not there, and no route, status payload or error text carries it

#### Scenario: Editing the form without the key

- **WHEN** a save arrives with a blank key field, or with `clearApiKey` set
- **THEN** a blank field keeps the stored key so the form can show `hasKey` without holding it, and only
  the explicit clear removes it

#### Scenario: A server that quotes the credential back

- **WHEN** an endpoint's error text repeats the bearer value it just refused
- **THEN** the message stored in the tool return and the one shown in Settings have it replaced with
  `[redacted]` before either is persisted

### Requirement: The agent gets generate_image only when the switch is on and the endpoint is usable

The mod SHALL be rendered with the tool specs only while the token is on and `imagesConfigured` holds —
enabled, a base URL, and a model for the OpenAI dialect — and otherwise it SHALL be rendered registering
nothing.

#### Scenario: Configured but switched off

- **WHEN** the endpoint is complete and the stored switch is off
- **THEN** the section says `Configured but switched off — the agents have no generate_image yet.` and
  the mod carries no tools

#### Scenario: A field the dialect needs is missing

- **WHEN** no endpoint is set, or the OpenAI dialect has no model id
- **THEN** the status line names what is required (`an endpoint URL and a model are both required`), while
  an sd.cpp host is complete without a model because it draws with its current one

#### Scenario: The tool is not in the app-server yet

- **WHEN** the mod has not been written yet, or letta-code refused to load it
- **THEN** `GET /api/images/status` says the tool is not installed — it lands on the BFF's next connection
  — or quotes the mod's own load errors, and a save answers with the mod's state rather than claiming a
  reload it cannot prove

### Requirement: A draw is the BFF's own request, and its pictures come back to the model and land under generated/

The mod SHALL carry no credential: `generate_image` SHALL draw in the BFF and answer with base64 pictures
plus a workspace-relative path, which the mod writes into the turn's own workspace and returns to
letta-code as image content, so the agent can look at its own drawing.

#### Scenario: A draw that works

- **WHEN** an agent calls `generate_image` with a prompt and `n: 2`
- **THEN** the tool answer names the count, the size and the seed when one was used, the files it saved as
  `generated/<prompt-slug>-1.png` and `-2.png`, and the pictures travel back as image parts the model sees

#### Scenario: A save that would leave the workspace

- **WHEN** a returned path resolves outside the turn's working directory
- **THEN** the picture is not written and the answer says the destination left the workspace, while the
  text result still stands

#### Scenario: The server refuses

- **WHEN** the endpoint rejects the size, the count or the prompt
- **THEN** the tool returns its own words as an error so the agent can change `size` and retry, and a call
  that fails validation first (empty or over-long prompt, a size that is not `WxH`, `n` outside 1–4) never
  reaches the network

### Requirement: A stable-diffusion.cpp endpoint speaks a wider dialect, and the tool says so

When the stored server type is `sd-cpp`, the mod SHALL render the extra parameters — `negative_prompt`,
`steps`, `cfg`, `sampler`, `scheduler`, `model` — plus the read-only `image_models` tool, and the
operator's saved defaults SHALL fill anything a call omits.

#### Scenario: An sd-only argument against an OpenAI-style endpoint

- **WHEN** a call passes `steps` and the stored server type is `openai`
- **THEN** the tool refuses with the argument's name and points at the server type in Settings → Image
  generation instead of sending a body the server would ignore

#### Scenario: Asking the host what it has

- **WHEN** an agent calls `image_models`, or the operator opens the Models card
- **THEN** the host's own recipes, samplers, schedulers and size limits are listed as it reported them, and
  choosing a recipe there only takes effect with the next save

#### Scenario: The wrong dialect asks for the list

- **WHEN** `GET /api/images/models` is requested while the stored type is `openai`
- **THEN** it answers 400 saying the model list needs a stable-diffusion.cpp server type

### Requirement: Settings → Image generation says what is missing, and its test draw is the real probe

The section's status line SHALL be derived, not asserted: it names the field that is missing, repeats the
last failed test draw, and reports the mod's own state; the test draw SHALL run the same path an agent's
call runs.

#### Scenario: Nothing to draw with yet

- **WHEN** a test draw is asked for with no usable endpoint
- **THEN** it answers 400 with `Set an endpoint URL and a model first — there is nothing to draw with
  yet.` rather than calling a URL that does not exist

#### Scenario: A preview that is honest about itself

- **WHEN** an sd.cpp operator presses Test
- **THEN** the draw renders at the optional smaller preview size, applies the saved defaults, returns the
  picture inline and names the parameters it actually used
- **AND** a failure repeats the server's words under `Last test draw failed:` and the status stops claiming
  ready

#### Scenario: Status with no app-server

- **WHEN** `GET /api/images/status` arrives while the upstream connection is down
- **THEN** it answers 503 `App-server is not connected` — the mod's state cannot be read from anywhere else

### Requirement: The same endpoint draws an agent's face on request and stores nothing

The avatar sheet's Draw tab SHALL post a description to `POST /api/images/draw-face`, which SHALL prefix
the fixed style line, keep the description inside the budget the servers cut at, and return the picture
inline for the browser to crop and store through the avatar path (`agent-management`).

#### Scenario: A description over budget

- **WHEN** the typed description exceeds the face prompt budget
- **THEN** the request is refused with 400 before the settings are even read, so the user's own words are
  never silently truncated by the server

#### Scenario: One press, one picture

- **WHEN** the operator presses Draw
- **THEN** exactly one size is attempted — the ladder is tried one rung per press — and closing the sheet
  aborts the request rather than paying for a rung nobody wants

#### Scenario: Every rung refused

- **WHEN** the endpoint refuses the face draw
- **THEN** what reaches the sheet is the server's own message, key redacted, and nothing is saved — the
  only face library is the one the browser posts to
