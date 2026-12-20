/**
 * Seed a stack so the app has something to draw — the hermetic half of ui-check.
 *
 * Why this exists: nothing between merges ran `ui-check` against a real stack.
 * CI boots a fresh stack with an empty state dir, so the Phone and Desktop
 * sections (agent cards, the sidebar's conversation rows, the Agent slot) had
 * nothing to measure and the tier kept `UI_CHECK` off. Per-flow instances seeded
 * only the password, so the same sections failed there for the same reason.
 *
 * The seed is the minimal thing that makes those sections runnable, built only
 * from verbs the app itself uses — no app-server-side fixture files:
 *   1. the standard review password (`seed-review-instance.ts` owns that half);
 *   2. one agent, created with `create_agent` over the BFF's own browser
 *      WebSocket (the BFF has no create-agent HTTP route; the socket does);
 *   3. two conversations for that agent, created with `conversation_create` —
 *      the sidebar's menu section needs an inactive row beside the active one;
 *   4. one provider, POSTed to `/api/providers` with an explicit model list —
 *      the model sheet groups by provider and Providers & models lists them;
 *      no live endpoint is needed (the models ride in the body; nothing here
 *      probes the URL).
 *
 * Idempotent: existing agents are reused, and existing conversations on the
 * agent are counted, not duplicated. A fixture agent is named `ui-check` and a
 * fixture conversation summarized `ui-check seed`, so both are unmistakable in
 * a real install (best effort — the app owns names).
 *
 * A scripted model turn is deliberately out of scope: it needs a completion
 * endpoint and a default model, and the seeded sections measure layout around an
 * agent and a conversation, not transcript content. Message-level assertions
 * stay seed-limited on a hermetic stack and say so.
 *
 * ```
 * DEV_FLOW_PORT=8091 bun scripts/seed-stack.ts            # seeds http://127.0.0.1:$DEV_FLOW_PORT
 * bun scripts/seed-stack.ts http://127.0.0.1:8090         # or a named origin
 * ```
 */
import { openFrameTap } from "./frame-tap.ts";
import { devSignIn } from "./harness.ts";

/** The name a fixture agent gets when this script creates one. */
export const FIXTURE_AGENT_NAME = "ui-check";
/** The summary a fixture conversation gets, its counterpart of `fixture:` pi runs. */
export const FIXTURE_CONVERSATION_NAME = "ui-check seed";
/** The provider the model sheet groups by; local type, so no key is wanted. */
export const FIXTURE_PROVIDER_NAME = "ui-check seed";

export interface StackSeedResult {
  agentId: string;
  agentCreated: boolean;
  conversationId: string | null;
  conversationsCreated: number;
  providerCreated: boolean;
  /** True when the stack already had everything and nothing was made. */
  alreadySeeded: boolean;
}

/** The agent the app will show: the first listed, else a fresh `blank` one. */
async function ensureAgent(
  tap: Awaited<ReturnType<typeof openFrameTap>>,
): Promise<{ agentId: string; created: boolean }> {
  const listed = await tap.request("agent_list", { query: { limit: 100 } });
  const agents = Array.isArray(listed.agents) ? (listed.agents as Record<string, unknown>[]) : [];
  if (listed.success === false) {
    throw new Error(`agent_list failed: ${JSON.stringify(listed).slice(0, 300)}`);
  }
  if (agents.length > 0) {
    const first = agents[0]!;
    return { agentId: String(first.id), created: false };
  }
  const made = await tap.request("create_agent", { personality: "blank" }, 90_000);
  const agent = (made.agent as { id?: string } | undefined) ?? undefined;
  const agentId = agent?.id ?? made.agent_id;
  if (made.success === false || !agentId) {
    throw new Error(
      `agent_list was empty and create_agent made nothing: ${JSON.stringify(made).slice(0, 300)}`,
    );
  }
  // Best effort: a fixture agent should read as one. The app owns agent names;
  // a refusal here changes nothing about the seed's usability.
  try {
    await tap.request("agent_update", {
      agent_id: String(agentId),
      body: { name: FIXTURE_AGENT_NAME },
    });
  } catch {
    /* the created name stands */
  }
  return { agentId: String(agentId), created: true };
}

/** Conversations the sidebar needs: a row that is open and a row to act on. */
const SEED_CONVERSATIONS = 2;

/** At least `SEED_CONVERSATIONS` conversations on the agent — the sidebar needs rows. */
async function ensureConversations(
  tap: Awaited<ReturnType<typeof openFrameTap>>,
  agentId: string,
): Promise<{ conversationId: string | null; created: number }> {
  let existing = 0;
  try {
    // agent_id goes INSIDE `query`: that is the shape upstream reads
    // (`listConversations` takes the query alone); a top-level agent_id is
    // silently ignored and would count every agent's conversations.
    const listed = await tap.request("conversation_list", {
      query: { agent_id: agentId, limit: SEED_CONVERSATIONS },
    });
    const conversations = Array.isArray(listed.conversations)
      ? (listed.conversations as unknown[])
      : Array.isArray((listed as { results?: unknown[] }).results)
        ? ((listed as { results: unknown[] }).results as unknown[])
        : [];
    existing = conversations.length;
  } catch {
    // A list shape this driver does not know: create the full set and accept a
    // possible extra row — the seed's contract is "enough rows", never an exact
    // count, and an empty list is the failure it exists to fix.
  }
  let last: string | null = null;
  for (let i = 0; i < Math.max(0, SEED_CONVERSATIONS - existing); i += 1) {
    const created = await tap.request("conversation_create", { body: { agent_id: agentId } });
    const conversation = created.conversation as { id?: string } | undefined;
    if (created.success === false || !conversation?.id) {
      throw new Error(`conversation_create failed: ${JSON.stringify(created).slice(0, 300)}`);
    }
    // Best effort: a fixture conversation should read as one, the way a seeded
    // pi run carries its `fixture:` prefix.
    try {
      await tap.request("conversation_update", {
        conversation_id: conversation.id,
        body: { summary: FIXTURE_CONVERSATION_NAME },
      });
    } catch {
      /* an untitled row is still a row */
    }
    last = conversation.id;
  }
  return { conversationId: last, created: Math.max(0, SEED_CONVERSATIONS - existing) };
}

/** A provider with two listed models — enough for the model sheet to group by. */
async function ensureProvider(origin: string): Promise<boolean> {
  const cookie = await devSignIn(origin);
  const listed = (await (
    await fetch(`${origin}/api/providers`, { headers: { cookie } })
  ).json()) as { providers?: { name?: string }[] };
  if ((listed.providers ?? []).some((p) => p.name === FIXTURE_PROVIDER_NAME)) return false;
  const response = await fetch(`${origin}/api/providers`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      name: FIXTURE_PROVIDER_NAME,
      type: "llama-cpp",
      baseUrl: "http://host.docker.internal:4096/v1",
      models: ["model-a", "model-b"],
    }),
  });
  if (!response.ok) {
    throw new Error(
      `provider seed refused (HTTP ${response.status}): ${(await response.text()).slice(0, 200)}`,
    );
  }
  return true;
}

export async function seedStack(opts: { origin: string }): Promise<StackSeedResult> {
  const tap = await openFrameTap({ origin: opts.origin });
  let agent: { agentId: string; created: boolean };
  let conversation: { conversationId: string | null; created: number };
  try {
    agent = await ensureAgent(tap);
    conversation = await ensureConversations(tap, agent.agentId);
  } finally {
    tap.close();
  }
  const providerCreated = await ensureProvider(opts.origin);
  return {
    agentId: agent.agentId,
    agentCreated: agent.created,
    conversationId: conversation.conversationId,
    conversationsCreated: conversation.created,
    providerCreated,
    alreadySeeded: !agent.created && conversation.created === 0 && !providerCreated,
  };
}

if (import.meta.main) {
  const origin =
    process.argv[2] ??
    (process.env.DEV_FLOW_PORT
      ? `http://127.0.0.1:${process.env.DEV_FLOW_PORT}`
      : "http://127.0.0.1:8090");
  try {
    const r = await seedStack({ origin });
    console.log(
      r.alreadySeeded
        ? `${origin} already has an agent, its conversations and its fixture provider — nothing to seed`
        : `seeded ${origin}: agent ${r.agentId}${r.agentCreated ? " (created)" : ""}` +
            ` + ${r.conversationsCreated} conversation(s)` +
            `${r.providerCreated ? " + provider" : ""}`,
    );
  } catch (error) {
    console.error(`✗ seed failed: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
