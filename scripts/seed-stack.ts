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
 *   3. one conversation for that agent, created with `conversation_create`.
 *
 * It is idempotent: an existing agent is reused, and an existing conversation is
 * never duplicated. A fixture agent created here is named `ui-check` so it is
 * unmistakable in a real install (best effort — the app may keep its own name).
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

/** The name a fixture agent gets when this script creates one. */
export const FIXTURE_AGENT_NAME = "ui-check";

export interface StackSeedResult {
  agentId: string;
  agentCreated: boolean;
  conversationId: string | null;
  conversationsCreated: number;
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
    const listed = await tap.request("conversation_list", {
      agent_id: agentId,
      query: { limit: SEED_CONVERSATIONS },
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
    last = conversation.id;
  }
  return { conversationId: last, created: Math.max(0, SEED_CONVERSATIONS - existing) };
}

export async function seedStack(opts: { origin: string }): Promise<StackSeedResult> {
  const tap = await openFrameTap({ origin: opts.origin });
  try {
    const agent = await ensureAgent(tap);
    const conversation = await ensureConversations(tap, agent.agentId);
    return {
      agentId: agent.agentId,
      agentCreated: agent.created,
      conversationId: conversation.conversationId,
      conversationsCreated: conversation.created,
      alreadySeeded: !agent.created && conversation.created === 0,
    };
  } finally {
    tap.close();
  }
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
        ? `${origin} already has an agent and its conversations — nothing to seed`
        : `seeded ${origin}: agent ${r.agentId}${r.agentCreated ? " (created)" : ""}` +
            ` + ${r.conversationsCreated} conversation(s)`,
    );
  } catch (error) {
    console.error(`✗ seed failed: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
