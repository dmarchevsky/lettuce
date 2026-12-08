---
name: lettuce-access-and-signin
description: 'lettuce access and sign-in: `ACCESS=lan|cloudflared` (route) vs `SIGNIN=none|password|cf-access|google` (method), the boot refusals that reconcile them, LETTA_HOST_BIND/BFF_BIND and why the in-container bind is not the boundary, the scrypt password store on bff-auth, first-run setup and lockout, session via/epoch revocation, the request-origin check, the shared GOOGLE_CLIENT_ID, GOOGLE_ALLOW_INSECURE_SIGNIN, /api/status''s anonymous fields, and how the test harness signs in. Read before touching bff/src/config.ts, bff/src/auth/, bff/src/google/settings.ts client resolution, compose auth variables, or the sign-in screens.'
---

# Access and sign-in (the two axes)

- **`config.access` is the route, `config.signin` the method.** Compose passes `ACCESS` and `SIGNIN` under
  those names (no `LETTA_` prefix); unset, both derive from `COMPOSE_PROFILES` (`cloudflared`/`cf-access`
  with the tunnel token, `lan`/`none` without), so an old `docker/.env` boots as before. `LETTA_MODE` is only
  the feature-token list — nothing reads `mode` for auth. `checkUpgradeOrigin` takes `access`;
  `resolve-session` gates on `signin === "cf-access"`, the only method with a header to read.
- **Boot refusals live in `assertSigninIsSafe` (`bff/src/config.ts`)** because compose cannot derive one
  default from another: `ACCESS` must match the `cloudflared` token both ways; `cf-access` needs a tunnel; no
  `none` behind a tunnel or with a non-loopback `hostBind`. A new combination goes there, with a message
  naming the variable and a case in `config.test.ts`.
- **The in-container bind is not the boundary.** `BFF_BIND` publishes the host port, and DNAT never lands on
  the container's loopback, so `bindHostname` (`index.ts`) binds `127.0.0.1` only when **no
  `LETTA_HOST_BIND` is declared** (a bare `bun run dev`); under Compose it binds `0.0.0.0` and the boot check
  on the declared `hostBind` enforces the rule. Binding loopback unconditionally kills every published port.
- **Removed variables are boot errors** (`assertNoRemovedAuthVariables`, naming the replacement):
  `DEV_BYPASS_EMAIL`, `DEV_BYPASS_ALLOW_REMOTE`. `GOOGLE_ALLOW_DEV_BYPASS` became
  `GOOGLE_ALLOW_INSECURE_SIGNIN` (under `SIGNIN=none` a Google policy change needs it, since agent shells reach
  the loopback port).
- **The password is a scrypt hash on the `bff-auth` volume, never under `LETTA_STATE_DIR`** (agent shells
  mount that rw as uid 0). `bff/src/auth/password.ts`: N=2^14, r=8, p=1, `signin.json` 0600, write-then-rename.
  The file is the instance's claim: absent = unclaimed; `claimed()` is memoised and feeds `setup_required`.
  `AttemptLockout` is in memory (5 wrong → 60 s, doubling, 15 min cap; a restart clears it — a throttle),
  admits **one verify at a time** (`begin()/end()`), and `/auth/*` has its own anonymous limiter bucket
  (`__anonymous_auth__`) so polled `/api/status` cannot 429 the owner's sign-in. `/auth/*` is rate-limited per
  identity by the API's `HttpRateLimiter`; `ANONYMOUS_API_PATHS` needs no Google callback (it is under
  `/auth`, which `requireSession` never gated).
- **First run is UI setup**: `POST /auth/setup` answers until a credential exists (410 after) and mints the
  session — so set the password before widening `BFF_BIND`.
- **One Google OAuth client from env**: `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` are all `SIGNIN=google`
  can use; `bff/src/google/service.ts` prefers them over the stored pair (kept as fallback), and `clientOf()`
  is the single answer for consent, sidecar config and refresh (a refresh token is tied to its client).
  Register both redirect URIs per origin: `/auth/google/callback`, `/api/google/oauth/callback`.
  `PublicGoogleSettings.clientSource` says which is live.
- **`/api/status` unauthenticated** returns only `authenticated`, `access`, `signin`, `setup_required` — no
  fingerprinting. `host_bind`, `public_origin`, `password_updated_at` (Settings → Access / Sign-in) need a
  session.
- **Sessions carry their method and an epoch.** `SessionPayload` = `{email, exp, via, epoch}`; `password` and
  `none` mint the identity `owner`. `decodeSession(token, secret, via, epoch)` refuses a cookie whose `via`
  differs from the current `config.signin` (else a tightened `SIGNIN` honours `none`'s free sessions for the
  TTL) or whose epoch differs (absent included). The epoch is the `session-epoch` file in `config.signinDir`
  (`auth/session-epoch.ts`); `revokeSessions()` (`index.ts`) bumps it and `registry.closeAll(4000, …)` — called
  by `POST /auth/logout` (with a session) and `/auth/change-password`, which re-mints the caller's cookie, so
  that device reconnects and others get 4401. `registry.closeExpired` sweeps sockets past `exp` each minute
  (a socket is otherwise authenticated only at upgrade). `AuthPill` warns when `signin === "none"`.
- **State-changing requests must come from the app's origin** (`auth/request-origin.ts` on `/api/*`, `/push/*`,
  `/auth/*`, ahead of the session middleware) — `SameSite=Lax` ignores ports, so an agent app on `:3005` is
  same-site. Non-GET/HEAD/OPTIONS: `Origin` → `checkUpgradeOrigin`; else `Sec-Fetch-Site` must not be
  `same-site`/`cross-site`; neither header → not a browser, allowed (smoke, `deploy-check`, curl).
  `checkUpgradeOrigin` refuses a **loopback Origin on a published agent-app port** (the host side of
  `AGENT_APP_PORTS`, and none at all when `AGENT_APPS_PUBLISHED=off`) unless it equals the
  request's `Host` (the loopback allowance is for Vite). `GET /api/google/reconnect` starts only when
  `Sec-Fetch-Site` is not foreign.
- **`GET /auth/login` under `none` refuses a loopback peer when `LETTA_HOST_BIND` is set** (a host browser
  arrives via the published port; an agent's `curl localhost:8080` does not). The peer reaches Hono as
  `c.env.clientAddress` from `app.fetch(request, {clientAddress})`.
- **The harness signs in like anyone.** `scripts/ui-check.ts` and `scripts/persistence-smoke.ts` use
  `GET /auth/login` under `none`; under `password` they read `LETTUCE_TEST_PASSWORD` or the first line of the
  main checkout's gitignored local-secrets `test-password.md` (found via `git rev-parse --git-common-dir`).
  `scripts/dev-login.ts` prints a 0600 cookie-jar path and a `curl -b` line (never the password or cookie);
  `--agent-ids` lists ids from `$LETTA_STATE_DIR/workspaces`. There is no dev-login route. Password handling
  rules: `.dev-flow/project.md` `## implement`.
