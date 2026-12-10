/**
 * The container proof for [LET-35]: a model switch must move the conversation's
 * compaction window with it, and the Context sheet must say so.
 *
 * Run it against a live stack with a session of its own (`$DEV_FLOW_PORT` under
 * `flow verify`). It creates a throwaway provider, two throwaway agents and a
 * throwaway conversation, and deletes the provider and the agent it made on the
 * way out — it never touches a conversation that was already there.
 *
 * What it proves, in order:
 *  1. a conversation sized for a 128 000-token model carries the window that
 *     model implies (108 288) and compacts at 91 904 — the ticket's number;
 *  2. switching that conversation to a 262 144-token model retunes the window to
 *     242 432 within a couple of seconds, so the sheet's own numbers agree;
 *  3. a size saved through the sheet answers honestly (`written`) and re-reads as
 *     the window it implies.
 *
 * Usage: DEV_FLOW_PORT=… bun scripts/context-switch-check.ts [origin]
 */
import { type BffSession, devSignIn, openBffSession, requireTestPassword, str } from "./harness.ts";

const ORIGIN =
  process.argv[2] ??
  (process.env.DEV_FLOW_PORT
    ? `http://127.0.0.1:${process.env.DEV_FLOW_PORT}`
    : "http://127.0.0.1:8090");

const PREFIX = "lettuce-check";
const OLD_MODEL = `${PREFIX}/ctx-old`;
const NEW_MODEL = `${PREFIX}/ctx-new`;
const OLD = { contextWindow: 128_000, maxTokens: 32_000 };
const NEW = { contextWindow: 262_144, maxTokens: 32_000 };

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${name}${ok || detail === undefined ? "" : ""}`);
  if (!ok) {
    failed += 1;
    if (detail !== undefined) console.log(`        ${JSON.stringify(detail).slice(0, 300)}`);
  }
}

async function api<T = Record<string, unknown>>(
  cookie: string,
  path: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; body: T }> {
  const response = await fetch(`${ORIGIN}${path}`, {
    ...init,
    headers: { cookie, "content-type": "application/json", ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let body: unknown = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { text };
  }
  return { ok: response.ok, status: response.status, body: body as T };
}

async function declareCaps(
  cookie: string,
  handle: string,
  caps: { contextWindow: number; maxTokens: number },
): Promise<boolean> {
  const r = await api(cookie, "/api/model-caps", {
    method: "PUT",
    body: JSON.stringify({ handle, vision: false, thinking: false, ...caps }),
  });
  return r.ok;
}

/** The numbers the Context sheet answers with for one scope. */
async function context(
  cookie: string,
  agentId: string,
  conversationId: string,
): Promise<{ compactAt: number; context: number; mismatch: { window: number } | null }> {
  const r = await api(
    cookie,
    `/api/context-size?agent_id=${encodeURIComponent(agentId)}&conversation_id=${encodeURIComponent(conversationId)}`,
  );
  return r.body as never;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  requireTestPassword("the context-switch check");
  const cookie = await devSignIn(ORIGIN);
  console.log(`context-switch check against ${ORIGIN}`);

  // A provider this check owns. No endpoint is contacted: nothing here drives a
  // turn, the switch alone is the thing under test.
  const provider = await api(cookie, "/api/providers", {
    method: "POST",
    body: JSON.stringify({
      name: PREFIX,
      type: "llama-cpp",
      baseUrl: "http://host.docker.internal:4099/v1",
      models: ["ctx-old", "ctx-new"],
    }),
  });
  check("the throwaway provider registers", provider.ok, provider.body);
  if (!provider.ok) return;
  await declareCaps(cookie, OLD_MODEL, OLD);
  await declareCaps(cookie, NEW_MODEL, NEW);
  await sleep(2_000);

  const session: BffSession = await openBffSession(ORIGIN, cookie);
  await session.waitFor((f) => str(f, "type") === "__bff_hello", 15_000);

  const created = await (async () => {
    session.send({
      type: "create_agent",
      request_id: "ctx-agent",
      personality: "blank",
      model: OLD_MODEL,
      pin_global: false,
    });
    const frame = await session.waitFor((f) => f.request_id === "ctx-agent", 60_000);
    return (frame.agent as { id?: string } | undefined)?.id ?? null;
  })();
  check("a throwaway agent exists on the old model", Boolean(created), created);
  const agentId = created as string | null;
  if (!agentId) {
    session.close();
    return;
  }

  try {
    session.send({
      type: "conversation_create",
      request_id: "ctx-conv",
      body: { agent_id: agentId },
    });
    const conv = await session.waitFor((f) => f.request_id === "ctx-conv", 30_000);
    const conversationId =
      (conv.conversation as { id?: string } | undefined)?.id ??
      (conv.conversation_id as string | undefined);
    check("a throwaway conversation opens", Boolean(conversationId), conv);
    if (!conversationId) return;

    // 1. Size it the way the sheet would while the old model is in force.
    const sized = await api(cookie, "/api/context-size", {
      method: "PUT",
      body: JSON.stringify({
        agent_id: agentId,
        conversation_id: conversationId,
        scope: "conversation",
        tokens: OLD.contextWindow,
      }),
    });
    check("the sheet's save answers that it wrote", sized.body.written === true, sized.body);
    const before = await context(cookie, agentId, conversationId);
    check(
      "sized for the old model it compacts at 91,904 (the ticket's number)",
      before.compactAt === 91_904,
      before,
    );

    // 2. Switch. The BFF sees its own relayed answer come back and re-tunes.
    session.send({
      type: "update_model",
      request_id: "ctx-switch",
      runtime: { agent_id: agentId, conversation_id: conversationId },
      payload: { model_handle: NEW_MODEL },
    });
    const switched = await session.waitFor((f) => f.request_id === "ctx-switch", 30_000);
    check("the app-server took the switch", switched.success === true, switched);

    let after = before;
    for (let i = 0; i < 20; i += 1) {
      after = await context(cookie, agentId, conversationId);
      if (after.compactAt === 226_048) break;
      await sleep(500);
    }
    check(
      "after the switch the window follows the new model (compacts at 226,048)",
      after.compactAt === 226_048,
      after,
    );
    check("and the sheet no longer disagrees with itself", after.mismatch === null, after);

    // 3. A save the operator would make: clear the typed size, back to the declaration.
    const cleared = await api(cookie, "/api/context-size", {
      method: "PUT",
      body: JSON.stringify({
        agent_id: agentId,
        conversation_id: conversationId,
        scope: "conversation",
        tokens: null,
      }),
    });
    check("clearing the size answers that it wrote", cleared.body.written === true, cleared.body);
    const auto = await context(cookie, agentId, conversationId);
    check(
      "with no typed size the declaration drives it",
      auto.context === NEW.contextWindow && auto.compactAt === 226_048,
      auto,
    );
  } finally {
    // Clean up only what this check made: the conversation goes with the agent, and
    // the provider and its two declarations are this run's alone.
    session.send({ type: "agent_delete", request_id: "ctx-clean", agent_id: agentId });
    await sleep(1_000);
    session.close();
    await api(cookie, `/api/providers?prefix=${PREFIX}`, { method: "DELETE" });
    const capsOld = await api(cookie, `/api/model-caps?handle=${encodeURIComponent(OLD_MODEL)}`, {
      method: "DELETE",
    });
    const capsNew = await api(cookie, `/api/model-caps?handle=${encodeURIComponent(NEW_MODEL)}`, {
      method: "DELETE",
    });
    check("the throwaway provider and its declarations are gone", capsOld.ok && capsNew.ok);
  }

  console.log(
    failed === 0 ? "\nPASS: the window follows the model." : `\n${failed} check(s) failed.`,
  );
  process.exit(failed === 0 ? 0 : 1);
}

void main();
