/**
 * Claim a flow's own review instance and seed it to something the UI can be looked at:
 * the one standard review password, a provider when a local model endpoint answers,
 * and at least one agent.
 *
 * dev-flow runs it as the playbook's `seedData`, after `dev` and before the
 * health probe, against `$DEV_FLOW_PORT`. A fresh instance has throwaway data
 * and no password yet: `/auth/setup` is open until one is set, and answers 410
 * once it is. So this waits for the bff to answer, then sets the password; a
 * second run over the same instance is a no-op.
 *
 * Password-only seeding was the 34-hit problem: `ui-check`'s Phone/Desktop
 * sections walk the agent rail, the switcher and the Runs scope, and every one of
 * them fails on an instance with no agent — for reasons unrelated to the change
 * under review. So after the password this seeds:
 *
 * - a provider named `review`, when a local OpenAI-compatible endpoint answers.
 *   The endpoint is `LETTUCE_REVIEW_LLM_URL` (environment, else `docker/.env`),
 *   given in container form and probed from here in host form; the default is the
 *   llama.cpp every machine of ours runs beside the stack. No answer, no provider:
 *   the seed says so and moves on — a red provider is worse than none.
 * - one agent (`Review`, from the `blank` preset) when the instance has none,
 *   pointed at that provider when there is one.
 *
 * The password is `LETTUCE_TEST_PASSWORD`: the environment, else the line in
 * this checkout's `docker/.env`, else the main checkout's (gitignored, set once
 * per machine). It is never printed. It is not the machine's own stack's
 * password — that one stays in `.pi/local-secrets/test-password.md`.
 *
 * Usage: DEV_FLOW_PORT=8091 bun scripts/seed-review-instance.ts
 */

import { join } from "node:path";
import { openFrameTap } from "./frame-tap.ts";
import { checkoutRoot, devSignIn, envFileValue, ROOT, reviewPassword } from "./harness.ts";

/** The provider name (and handle prefix) a seeded instance gets. */
const PROVIDER_NAME = "review";
/** The agent name a seeded instance gets. Distinctive on purpose: seed data reads as seed data. */
const AGENT_NAME = "Review";
/** Container-form default: llama.cpp sits beside the stack at host :8081. */
const DEFAULT_LLM_URL = "http://host.docker.internal:8081/v1";

const port = process.env.DEV_FLOW_PORT;
if (!port) {
  console.error("  DEV_FLOW_PORT is not set — run me as the playbook's seedData");
  process.exit(1);
}
const origin = `http://127.0.0.1:${port}`;

/** Container-form URL for the local model endpoint (env > this checkout > main checkout). */
function reviewLlmUrl(): string {
  const key = "LETTUCE_REVIEW_LLM_URL";
  return (
    process.env[key] ||
    envFileValue(join(ROOT, "docker", ".env"), key) ||
    envFileValue(join(checkoutRoot(), "docker", ".env"), key) ||
    DEFAULT_LLM_URL
  );
}

/** The same URL as seen from this host: `host.docker.internal` is 127.0.0.1 from out here. */
function hostForm(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === "host.docker.internal") parsed.hostname = "127.0.0.1";
    return parsed.toString();
  } catch {
    return url;
  }
}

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
if (signin === "password") {
  const response = await fetch(`${origin}/auth/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: standard }),
    redirect: "manual",
  });
  if (response.status === 410) {
    console.log(`  ${origin} already has its password`);
  } else if (!response.ok) {
    console.error(
      `  ${origin}/auth/setup refused (HTTP ${response.status}): ${(await response.text()).slice(0, 200)}`,
    );
    process.exit(1);
  } else {
    console.log(`  ${origin} claimed with the standard review password`);
  }
} else {
  console.log(`  ${origin} signs in with "${signin || "none"}" — no password to set`);
}

const cookie = await devSignIn(origin);

interface ProvidersBody {
  providers?: { prefix?: string; problem?: string; models?: string[] }[];
  defaultModel?: string | null;
}

/** The BFF answers 503 until the app-server connection is up; a fresh instance gets ~90s of it. */
async function postProviders(body: unknown): Promise<Response> {
  const until = Date.now() + 90_000;
  for (;;) {
    const response = await fetch(`${origin}/api/providers`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status !== 503 || Date.now() >= until) return response;
    await Bun.sleep(3000);
  }
}

/** Register the `review` provider when a local endpoint answers. Returns a model handle or null. */
async function seedProvider(): Promise<string | null> {
  const listed = await fetch(`${origin}/api/providers`, { headers: { cookie } })
    .then((r) => (r.ok ? (r.json() as Promise<ProvidersBody>) : null))
    .catch(() => null);
  const stored = listed?.providers?.find((p) => p.prefix === PROVIDER_NAME);
  if (stored) {
    console.log(`  provider ${PROVIDER_NAME} is already registered`);
    return stored.models?.length ? `${PROVIDER_NAME}/${stored.models[0]}` : null;
  }

  const containerUrl = reviewLlmUrl();
  const probeUrl = `${hostForm(containerUrl).replace(/\/$/, "")}/models`;
  const served = await fetch(probeUrl, { signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? r.json() : null))
    .then((body) => {
      // Endpoints differ in their answer shape; the BFF's own registry accepts
      // `data` or `models` (bff/src/providers/registry.ts), and so does this probe.
      const raw = Array.isArray(body?.data)
        ? body.data
        : Array.isArray(body?.models)
          ? body.models
          : [];
      return (
        raw
          .map((m: { id?: unknown }) => (typeof m.id === "string" ? m.id : ""))
          // A handle is `<prefix>/<model>`, so a served id carrying `/` cannot be a handle.
          .filter((id: string) => id !== "" && !id.includes("/"))
      );
    })
    .catch(() => null);
  if (!served || served.length === 0) {
    console.log(`  no model endpoint answers at ${probeUrl} — seeding without a provider`);
    return null;
  }

  const reg = await postProviders({
    name: PROVIDER_NAME,
    type: "llama-cpp",
    baseUrl: containerUrl,
    models: served,
  });
  if (!reg.ok) {
    console.log(
      `  provider ${PROVIDER_NAME} could not be registered (HTTP ${reg.status}) — seeding without a provider: ${(await reg.text()).slice(0, 200)}`,
    );
    return null;
  }
  const after = await fetch(`${origin}/api/providers`, { headers: { cookie } })
    .then((r) => (r.ok ? (r.json() as Promise<ProvidersBody>) : null))
    .catch(() => null);
  const entry = after?.providers?.find((p) => p.prefix === PROVIDER_NAME);
  if (!entry || entry.problem) {
    console.log(
      `  provider ${PROVIDER_NAME} registered but reports "${entry?.problem ?? "it is not listed"}" — removing it`,
    );
    await fetch(`${origin}/api/providers?prefix=${PROVIDER_NAME}`, {
      method: "DELETE",
      headers: { cookie },
    }).catch(() => null);
    return null;
  }
  // A default model is what makes "Provider is not configured" stop answering every
  // message. Failures here are logged, not fatal: the provider is still seeded.
  if (!after?.defaultModel) {
    const handle = `${PROVIDER_NAME}/${served[0]}`;
    const setDefault = await fetch(`${origin}/api/providers/default-model`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ handle }),
    }).catch(() => null);
    if (!setDefault?.ok)
      console.log(`  default model ${handle} could not be set (HTTP ${setDefault?.status})`);
  }
  console.log(`  provider ${PROVIDER_NAME} seeded from ${containerUrl} (${served.length} models)`);
  return `${PROVIDER_NAME}/${served[0]}`;
}

/** Create the one `Review` agent when the instance has none. */
async function seedAgent(modelHandle: string | null): Promise<void> {
  const tap = await openFrameTap({ origin, cookie });
  try {
    const listed = await tap.request("agent_list", { query: { limit: 100 } });
    const agents = Array.isArray(listed.agents) ? (listed.agents as Record<string, unknown>[]) : [];
    if (agents.length > 0) {
      console.log(`  ${agents.length} agent(s) already exist — nothing to seed`);
      return;
    }
    const made = await tap.request<Record<string, unknown>>("create_agent", {
      personality: "blank",
      pin_global: false,
      ...(modelHandle ? { model: modelHandle } : {}),
    });
    const id = ((made.agent as { id?: unknown } | undefined)?.id ?? made.agent_id) as
      | string
      | undefined;
    if (!id)
      throw new Error(
        `create_agent answered without an agent id: ${JSON.stringify(made).slice(0, 200)}`,
      );
    await tap
      .request("agent_update", { agent_id: id, body: { name: AGENT_NAME } })
      .catch(() => console.log(`  agent ${id} was created but could not be renamed`));
    console.log(`  agent ${AGENT_NAME} seeded (${id})${modelHandle ? ` on ${modelHandle}` : ""}`);
  } finally {
    tap.close();
  }
}

// A provider the seed cannot register is a soft failure by contract — but that
// includes the throwing paths (ECONNREFUSED, the timeout abort), not just the
// non-OK responses handled inside.
const modelHandle = await seedProvider().catch((error) => {
  console.log(
    `  provider seeding failed outright — seeding an agent anyway: ${error instanceof Error ? error.message : error}`,
  );
  return null;
});
try {
  await seedAgent(modelHandle);
} catch (error) {
  console.error(`  seeding an agent failed: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
