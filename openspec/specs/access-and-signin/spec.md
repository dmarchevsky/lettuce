# access-and-signin

## Purpose

Two questions used to have one answer. *Where is this instance reachable from* and *how does a visitor
prove they are the owner* are separate settings now — `ACCESS` is the route, `SIGNIN` is the method —
and the app refuses to boot when the pair describes a deployment that would leave an unauthenticated
instance on a network, or an instance waiting for a credential nobody can deliver. This capability is
that decision and everything it gates: which of the four methods is live, where the password hash is
allowed to sit and why not next to the agent's own files, what the first visit to an unclaimed
instance is allowed to do, how a session is minted, bound to its method and revoked, and what a
stranger may learn from an unauthenticated request.

## Where it lives

- `bff/src/config.ts` — `readAccess` / `readSignin` (the two axes, their derived defaults, their
  allowed value lists), `assertSigninIsSafe` (the combinations refused at boot),
  `assertNoRemovedAuthVariables`, `readAllowedUsers` + `signinHasAddress`,
  `googleWritesAllowed`, and `hostBind` read from `LETTA_HOST_BIND`.
- `bff/src/auth/password.ts` — `PasswordStore` (scrypt N=2^14, r=8, p=1, `signin.json` mode 0600,
  write-then-rename to a unique temp name) and `AttemptLockout` (5 wrong → 60 s, doubling, 15 min
  cap, `begin()`/`end()` for one verify at a time).
- `bff/src/auth/routes.ts` — `GET /auth/login` (the `SIGNIN=none` door, with the loopback refusal),
  `POST /auth/login`, `POST /auth/setup`, `POST /auth/change-password`; `OWNER_IDENTITY = "owner"`.
- `bff/src/auth/resolve-session.ts` — the one path both the HTTP middleware and the `/ws` upgrade
  take: cookie first, then a Cloudflare Access JWT when and only when the method is `cf-access`.
- `bff/src/auth/session-cookie.ts` + `session-epoch.ts` — `SessionPayload {email, exp, via, epoch}`,
  `decodeSession(token, secret, via, epoch)`, and the epoch file beside the hash.
- `bff/src/auth/request-origin.ts` + `origin.ts` — the same-origin check for state-changing requests
  and `checkUpgradeOrigin`, which refuses a loopback Origin on an agent-app port.
- `bff/src/auth/cf-access.ts` (JWT verification against the team domain and AUD) and
  `bff/src/auth/signin-google.ts` (`/auth/google/start`, `/auth/google/callback`).
- `bff/src/index.ts` — `/api/status` (what an anonymous caller gets), the `4401` close,
  `revokeSessions()`, the `ALLOWED_USERS`-set-but-unused boot note, and the boot lines
  `Sign-in: <label>` / `Access: <route>`.
- `bff/src/http-rate-limit.ts` + the `httpLimiter` / `throttleAs` block in `bff/src/index.ts` — the HTTP
  token bucket (`take` → a `retry-after` hint or null), `DEFAULT_HTTP_CAPACITY` and
  `DEFAULT_HTTP_REFILL_PER_SECOND`, mounted on `/api/*` and `/push/*` after the session middleware, and on
  `/auth/*` as its own anonymous bucket (`bff/src/http-rate-limit.test.ts`).
- `docker/compose.yml` — `ACCESS`, `SIGNIN`, `BFF_BIND`/`BFF_PORT` (the published port),
  `LETTA_HOST_BIND` (the same value seen from inside), `ALLOWED_USERS`, `SESSION_SECRET`,
  `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, `GOOGLE_ALLOW_INSECURE_SIGNIN`, and the `bff-auth`
  named volume mounted at `/app/auth`.
- Web: the sign-in and first-run screens, `web/src/lib/auth-probe.ts`, and the `AuthPill` warning
  shown only when `signin === "none"`.

## Upstream boundary

- Cloudflare Access and Google OAuth are external gates this app consumes, not implements: the Access
  JWT (`Cf-Access-Jwt-Assertion`) is minted and signed by Cloudflare and verified here against the
  team domain and the Application's Audience; Google signs a visitor in through its own redirect
  round trip. Everything else — the password, the session cookie, the epoch, the allowlist — is
  entirely ours.
- The app-server knows nothing about any of it. It has no notion of a signed-in owner; the BFF is the
  only thing that decides whether a browser gets a session, and the app-server's own WebSocket is
  unreachable from outside its network namespace (see `bff-session-multiplexing`).

## Requirements

### Requirement: The route and the method are two settings, and an unset one derives from the tunnel token

`ACCESS` (`lan` | `cloudflared`) and `SIGNIN` (`none` | `password` | `cf-access` | `google`) SHALL be
read independently, and each SHALL fall back to a value derived from the `cloudflared` token in
`COMPOSE_PROFILES` when unset, so a deployment predating the split boots with the behaviour it had.

#### Scenario: A fresh LAN install asks for a password

- **WHEN** neither `ACCESS` nor `SIGNIN` is set and `COMPOSE_PROFILES` has no `cloudflared` token
- **THEN** the BFF boots with `access: "lan"` and `signin: "password"`, and `/api/status` reports both
- **AND** behind the tunnel token the same defaults are `cloudflared` and `cf-access`

#### Scenario: A value that is not one of the set is a typo, not a default

- **WHEN** `SIGNIN=passwrd` or `ACCESS=tunnel`
- **THEN** the BFF refuses to start and names the variable and its allowed values, rather than
  silently picking a default

### Requirement: Boot refuses every pairing that would leave an unauthenticated instance exposed

Because Compose cannot derive one setting's default from another's value, the BFF SHALL refuse at boot
each combination that cannot work or must not run, and each refusal SHALL name the variable to change.

#### Scenario: The app believes the wrong thing about its tunnel

- **WHEN** `COMPOSE_PROFILES` carries the `cloudflared` token but `ACCESS=lan`, or `ACCESS=cloudflared`
  and the token is absent
- **THEN** the BFF does not start — either a public hostname points at an app that does not know it is
  exposed, or the app is waiting for a tunnel nobody created

#### Scenario: A method with no header to read, or none to ask for

- **WHEN** `SIGNIN=cf-access` without `ACCESS=cloudflared` (no `Cf-Access-Jwt-Assertion` can ever
  arrive), or `SIGNIN=none` behind a tunnel
- **THEN** the boot fails, saying that Access writes no header here, or that the tunnel would forward
  requests with no credential asked for

#### Scenario: An unauthenticated method on a wide bind

- **WHEN** `SIGNIN=none` and `LETTA_HOST_BIND` is not a loopback address, or `ACCESS=cloudflared` with
  a wide `BFF_BIND`
- **THEN** the boot fails and says to keep it machine-local with `BFF_BIND=127.0.0.1` or choose a
  method that asks for a credential

#### Scenario: A variable that no longer means anything is present

- **WHEN** `DEV_BYPASS_EMAIL`, `DEV_BYPASS_ALLOW_REMOTE` or `GOOGLE_ALLOW_DEV_BYPASS` is set to
  anything non-empty
- **THEN** the boot fails and names its replacement, rather than leaving the operator believing a door
  their `.env` no longer controls is open

### Requirement: The published host bind is the boundary, not the in-container bind

The BFF SHALL judge exposure by `LETTA_HOST_BIND` — the interface Compose publishes the port on — and
SHALL NOT rely on the address it binds inside the container, because a DNAT from a published port
never arrives on the container's own loopback.

#### Scenario: The LAN is opened on purpose

- **WHEN** the operator sets `BFF_BIND=0.0.0.0` with `SIGNIN=password`
- **THEN** the socket binds `0.0.0.0` in the container and answers the phone on the LAN, and the same
  value reaches the boot check as `hostBind`
- **AND** with no `LETTA_HOST_BIND` declared (a bare `bun run dev`) the server binds `127.0.0.1`
  instead

#### Scenario: An agent reaches the loopback port from inside the namespace

- **WHEN** a shell in the app-server's network namespace requests the BFF on `127.0.0.1`
- **THEN** the container's own loopback is not treated as "this machine only" — the boot rule works on
  the declared host bind, and `SIGNIN=none` additionally refuses such a peer (below)

### Requirement: ALLOWED_USERS is env-only and consulted only by the methods that receive an address

Only `cf-access` and `google` identify a visitor by an email address, so `ALLOWED_USERS` SHALL be read
from the environment alone, SHALL be required exactly for those two methods, and SHALL be ignored —
with a boot note — for `password` and `none`.

#### Scenario: A method that signs people in by address has no list

- **WHEN** `SIGNIN=cf-access` (or `google`) and `ALLOWED_USERS` is unset or blank
- **THEN** the BFF refuses to start: who may hold a session cannot be inferred
- **AND** the list stays a comma-separated list, not one address, because the policy it mirrors is one

#### Scenario: A list for a method that has no address

- **WHEN** `ALLOWED_USERS` is set while `SIGNIN=password` or `none`
- **THEN** the BFF boots, logs that the variable is unused, and gates nothing with it — an address
  presented to `password` or `none` grants nothing

#### Scenario: An address outside the list

- **WHEN** a valid Cloudflare Access JWT carries an address that is not in `ALLOWED_USERS`
- **THEN** no session is minted and the BFF logs the rejection — the list is the defense left standing
  when the Access policy itself is misconfigured

### Requirement: The sign-in password is a scrypt hash on its own volume, and first run is a UI setup that closes behind itself

The password behind `SIGNIN=password` SHALL be stored only as a scrypt hash with a per-instance salt,
on the `bff-auth` named volume and never under `LETTA_STATE_DIR`, which agent shells mount read-write as
uid 0. Whether that file exists SHALL be the single definition of "claimed": `/auth/setup` is open
exactly while it is absent and answers 410 once it exists, and `/auth/login` answers 409 while none has
been chosen.

#### Scenario: The hash is out of an agent's reach

- **WHEN** an agent runs a command in the app-server container as root and reads the whole state tree
- **THEN** the hash is not there — it is on a volume only the BFF mounts — so an offline crack needs a
  volume, not a workspace
- **AND** losing `bff-auth` costs only that the first visitor sets a new password and re-does the
  Codex workers' ChatGPT sign-in

#### Scenario: A credential that cannot be read is not "no credential"

- **WHEN** `signin.json` exists but is unparseable or missing a field
- **THEN** sign-in fails with "the stored sign-in credential is unreadable" and the setup route stays
  shut, rather than reopening the door that only an absent file unlocks
- **AND** a half-written file cannot cause that, because the write goes to a unique temp name and is
  renamed into place

#### Scenario: The operator claims a new instance

- **WHEN** the first visitor posts a password of at least 10 characters to `/auth/setup`
- **THEN** the hash is written, the response carries the session cookie, and the BFF logs that the
  instance is claimed
- **AND** a second call to `/auth/setup` — a phone and a laptop both finishing the form — gets 410,
  not a password reset

#### Scenario: An unclaimed instance is not locked, and not open either

- **WHEN** `SIGNIN=password` and no credential exists
- **THEN** `/api/status` reports `setup_required: true`, and `POST /auth/login` answers 409 with "No
  password has been chosen on this instance."

#### Scenario: The password routes on an instance that does not use one

- **WHEN** `SIGNIN` is `none`, `cf-access` or `google` and something posts to `/auth/login`,
  `/auth/setup` or `/auth/change-password`
- **THEN** every one of them answers 404 naming the method in use, so there is no password door to try

### Requirement: Wrong passwords are throttled, one verify at a time

The BFF SHALL pause sign-in for 60 s after five consecutive wrong passwords, doubling each time up to
15 minutes, SHALL answer the pause with the wait and a `retry-after` header, and SHALL allow only one
scrypt verification in flight at a time.

#### Scenario: Five wrong guesses

- **WHEN** five consecutive wrong passwords are posted
- **THEN** the fifth answers 429 `Too many attempts — sign-in pauses for 60s.` with
  `retry-after: 60`, and the next pause after another five is 120 s
- **AND** a correct password inside the pause is still refused until it expires, and a success resets
  the counters

#### Scenario: A burst of parallel guesses

- **WHEN** several sign-in posts arrive while one scrypt is still running
- **THEN** only the first is verified and the others are told to wait, so five attempts per pause stays
  five rather than however many fit in one hash

### Requirement: SIGNIN=none hands out a session, but not to the container's own loopback

Under `SIGNIN=none`, `GET /auth/login` SHALL mint the fixed identity `owner` for any caller — and
SHALL refuse when a host port is published and the peer address is loopback, because that peer is
inside the app-server's network namespace, where agent shells live.

#### Scenario: The owner opens a laptop instance

- **WHEN** a browser on the host requests `/auth/login` from a machine-local instance
- **THEN** it is redirected to `/` with an `owner` session, and the web shows the warning pill that
  sign-in is off
- **AND** the same URL from an agent's `curl localhost:8080` in the shared namespace gets 403 with
  "Open this instance from a browser on the host." and a line in the BFF log

#### Scenario: An instance with no door gets a Google consent anyway

- **WHEN** `SIGNIN=none` and a signed-in session tries to change Google access
- **THEN** the write is refused with 403 unless `GOOGLE_ALLOW_INSECURE_SIGNIN=true`, because a session
  that authenticated nobody is not proof a human asked

### Requirement: A session belongs to the method that minted it and ends when the epoch moves

`SessionPayload` SHALL carry the method (`via`) and the session epoch, and `decodeSession` SHALL refuse
a cookie whose `via` is not the current `config.signin` or whose `epoch` is not the current one, so a
tightened method and a revocation both take effect immediately rather than at the end of the TTL.

#### Scenario: The method is tightened

- **WHEN** an instance that ran `SIGNIN=none` — which mints a session for every visitor — is restarted
  with `SIGNIN=password`
- **THEN** every cookie minted under `none` is refused despite a valid signature, and each holder is
  treated as signed out

#### Scenario: The password changes

- **WHEN** a signed-in session posts the current password and a new one to `/auth/change-password`
- **THEN** the hash is replaced, the epoch is bumped, every browser socket is closed, and the caller's
  own cookie is re-minted in the same response
- **AND** the device that made the change reconnects as signed-in while every other device is told
  `4401` signed-out

### Requirement: One Google client serves sign-in and Google Workspace, and an anonymous caller learns only the method

`SIGNIN=google` SHALL read its client pair from the environment and nowhere else, the same pair SHALL
be preferred over the pair stored in Settings while the stored one remains as the fallback, and the
Google app must register two redirect URIs per origin. `/api/status` SHALL reveal nothing beyond the
sign-in surface to a caller with no session.

#### Scenario: A deployment signs people in with Google

- **WHEN** `SIGNIN=google` and `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` are set
- **THEN** `/auth/google/start` redirects to Google with `<origin>/auth/google/callback` as the
  redirect URI, while the Workspace consent uses `<origin>/api/google/oauth/callback` — both must be
  listed on the client, and `clientSource` says whether the env pair or the stored one is live
- **AND** with the pair absent the BFF refuses to boot, because signing in happens before anybody could
  have opened Settings

#### Scenario: A stranger probes the deployment

- **WHEN** an unauthenticated `GET /api/status` arrives
- **THEN** it answers `authenticated: false` with `access`, `signin` and `setup_required` only — no
  letta-code version, host bind, session count or feature list — which is enough to render a sign-in
  screen and not enough to fingerprint the deployment
- **AND** those same fields plus `user.email` for a session are all the method carries: `password` and
  `none` both report the fixed identity `owner`, so nothing downstream branches on the method

### Requirement: HTTP routes are throttled per identity, and the unauthenticated `/auth` routes share a bucket of their own

`/api/*` and `/push/*` SHALL draw from a token bucket keyed by the signed-in identity (capacity
`DEFAULT_HTTP_CAPACITY`, refilling `DEFAULT_HTTP_REFILL_PER_SECOND`), and `/auth/*` from one anonymous
bucket; an exhausted caller SHALL get `429 Too many requests` with a `retry-after` naming the seconds
until a token is back.

#### Scenario: A scripted flood

- **WHEN** one client issues more requests than its bucket holds — a Files download makes the app-server
  read a whole file and the BFF hold it, so this is the amplification the limit exists for
- **THEN** the surplus is refused with 429 and `retry-after`, and the caller's later requests succeed once
  tokens refill
- **AND** health probes sit outside the throttled prefixes, so an orchestrator polling them never spends a
  user's bucket

#### Scenario: Why the anonymous bucket is the one that matters under SIGNIN=password

- **WHEN** nobody is signed in — which is every request until the password is proved, and every request
  from someone who does not know it
- **THEN** there is no identity to key on, so a stranger can spend only the shared anonymous buckets and
  can never exhaust the signed-in owner's; and because the method gives every session the fixed identity
  `owner`, the per-user bucket is that one owner's, not a per-device one

#### Scenario: Signing in must not be reachable by flooding the status poll

- **WHEN** `/auth/*` had to share the bucket that every anonymous `/api/status` poll spends
- **THEN** anyone able to reach the port could keep the owner from signing in just by asking for the status
  page fast enough, so `/auth/*` answers from its own bucket — and its 429 is a separate clock from the
  password-aware lockout in `auth/password.ts`, not the same pause twice
