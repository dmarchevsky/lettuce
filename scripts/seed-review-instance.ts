/**
 * Claim a flow's own review instance with the one standard review password, so
 * every review instance signs in the same way.
 *
 * dev-flow runs it as the playbook's `seedData`, after `dev` and before the
 * health probe, against `$DEV_FLOW_PORT`. A fresh instance has throwaway data
 * and no password yet: `/auth/setup` is open until one is set, and answers 410
 * once it is. So this waits for the bff to answer, then sets the password; a
 * second run over the same instance is a no-op.
 *
 * The password is `LETTUCE_TEST_PASSWORD`: the environment, else the line in
 * this checkout's `docker/.env`, else the main checkout's (gitignored, set once
 * per machine). It is never printed. It is not the machine's own stack's
 * password — that one stays in `.pi/local-secrets/test-password.md`.
 *
 * Usage: DEV_FLOW_PORT=8091 bun scripts/seed-review-instance.ts
 */

import { reviewPassword } from "./harness.ts";

const port = process.env.DEV_FLOW_PORT;
if (!port) {
  console.error("  DEV_FLOW_PORT is not set — run me as the playbook's seedData");
  process.exit(1);
}
const origin = `http://127.0.0.1:${port}`;
const standard = reviewPassword();
if (!standard) {
  console.error(
    "  LETTUCE_TEST_PASSWORD is not set — the standard review-instance password. Add one line to the main " +
      "checkout's docker/.env (gitignored): LETTUCE_TEST_PASSWORD=<at least 10 characters>",
  );
  process.exit(1);
}

const deadline = Date.now() + 180_000;
let signin: string | undefined;
while (Date.now() < deadline) {
  const status = await fetch(`${origin}/api/status`, { signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? (r.json() as Promise<{ signin?: string }>) : null))
    .catch(() => null);
  if (status) {
    signin = status.signin ?? "";
    break;
  }
  await Bun.sleep(2000);
}
if (signin === undefined) {
  console.error(`  ${origin} did not answer /api/status within 180s — the instance is not up`);
  process.exit(1);
}
if (signin !== "password") {
  console.log(`  ${origin} signs in with "${signin || "none"}" — nothing to seed`);
  process.exit(0);
}

const response = await fetch(`${origin}/auth/setup`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ password: standard }),
  redirect: "manual",
});
if (response.status === 410) {
  console.log(`  ${origin} already has its password`);
} else if (response.ok) {
  console.log(`  ${origin} claimed with the standard review password`);
} else {
  console.error(
    `  ${origin}/auth/setup refused (HTTP ${response.status}): ${(await response.text()).slice(0, 200)}`,
  );
  process.exit(1);
}
