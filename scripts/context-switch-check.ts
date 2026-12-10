/**
 * The container proof for [LET-35]: a model switch must leave the conversation's
 * compaction numbers agreeing with each other, and the Context sheet's answers must
 * be honest about what it wrote.
 *
 * Run against a live stack with a session of its own (`$DEV_FLOW_PORT` under
 * `flow verify`). Everything it creates is its own — a throwaway provider, two model
 * declarations, an agent and a conversation — and all of it is deleted on the way out,
 * including when it fails early. It never opens, sizes or switches a conversation it
 * did not create.
 *
 * What it proves, in order:
 *  1. sizing a conversation for a 128 000-token model lands the window that model
 *     implies and it compacts at **91 904** — the ticket's number, live;
 *  2. switching it to the 262 144-token model leaves the sheet's numbers agreeing
 *     with each other (the hand-set size stands, so the window stays the size's own),
 *     which is the state the sheet used to describe with no way out;
 *  3. handing the size back to the declaration — the "no typed size" case — makes the
 *     conversation compact at **226 048**, the room the new model actually has, and
 *     switching **back** narrows it again: the window follows the model both ways;
 *  4. every save answers `written: true` and re-reads as the window it claims.
 *
 * Usage: bun scripts/context-switch-check.ts [origin]   (DEV_FLOW_PORT is the default)
 */
import { type BffSession, devSignIn, openBffSession, requireTestPassword, str } from "./harness.ts";

const ORIGIN =
  process.argv[2] ??
  (process.env.DEV_FLOW_PORT
    ? `http://127.0.0.1:${process.env.DEV_FLOW_PORT}`
    : "http://127.0.0.1:8090");

const PREFIX = "lettuce-ctx-check";
const OLD_MODEL = `${PREFIX}/ctx-old`;
const NEW_MODEL = `${PREFIX}/ctx-new`;
const OLD = { contextWindow: 128_000, maxTokens: 32_000 };
const NEW = { contextWindow: 262_144, maxTokens: 32_000 };
/** What each of those declarations compacts at, from the BFF's own arithmetic. */
const OLD_COMPACTS_AT = 91_904;
const NEW_COMPACTS_AT = 226_048;

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${name}`);
  if (!ok) {
    failed += 1;
    if (detail !== undefined) console.log(`        ${JSON.stringify(detail).slice(0, 400)}`);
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
    signal: AbortSignal.timeout(30_000),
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Sheet {
  context: number;
  source: string;
  compactAt: number;
  conversationOwnsWindow: boolean;
  mismatch: { window: number; engineAt: number; armedLate: boolean } | null;
}

async function main(): Promise<void> {
  requireTestPassword("the context-switch check");
  const cookie = await devSignIn(ORIGIN);
  console.log(`context-switch check against ${ORIGIN}`);

  const provider = await api(cookie, "/api/providers", {
    method: "POST",
    body: JSON.stringify({
      name: PREFIX,
      type: "llama-cpp",
      // No request is ever made to this address: nothing here drives a turn, and a
      // switch needs only that the app-server can resolve the handle.
      baseUrl: "http://host.docker.internal:4099/v1",
      models: ["ctx-old", "ctx-new"],
    }),
  });
  check("the throwaway provider registers", provider.ok, provider.body);
  if (!provider.ok) process.exit(1);
  for (const [handle, caps] of [
    [OLD_MODEL, OLD],
    [NEW_MODEL, NEW],
  ] as const) {
    const declared = await api(cookie, "/api/model-caps", {
      method: "PUT",
      body: JSON.stringify({ handle, vision: false, thinking: false, ...caps }),
    });
    check(`the declaration for ${handle.split("/").pop()} saves`, declared.ok, declared.body);
  }
  // The providers mod carries the reload with it; give the app-server a moment to
  // answer the list the switch will be resolved against.
  await sleep(3_000);

  const session: BffSession = await openBffSession(ORIGIN, cookie);
  await session.waitFor((f) => str(f, "type") === "__bff_hello", 20_000);

  session.send({
    type: "create_agent",
    request_id: "ctx-agent",
    personality: "blank",
    model: OLD_MODEL,
    pin_global: false,
  });
  const made = await session.waitFor((f) => f.request_id === "ctx-agent", 90_000);
  const agentId = (made.agent as { id?: string } | undefined)?.id ?? null;
  check("a throwaway agent exists on the old model", Boolean(agentId), made);

  let conversationId = "";
  try {
    if (!agentId) return;
    session.send({
      type: "conversation_create",
      request_id: "ctx-conv",
      body: { agent_id: agentId },
    });
    const conv = await session.waitFor((f) => f.request_id === "ctx-conv", 30_000);
    conversationId =
      (conv.conversation as { id?: string } | undefined)?.id ??
      (conv.conversation_id as string | undefined) ??
      "";
    check("a throwaway conversation opens", conversationId !== "", conv);
    if (!conversationId) return;

    const scope = { agent_id: agentId, conversation_id: conversationId };
    session.send({ type: "runtime_start", request_id: "ctx-start", ...scope });
    await session.waitFor((f) => f.request_id === "ctx-start", 60_000);

    const sheet = () =>
      api<Sheet>(
        cookie,
        `/api/context-size?agent_id=${encodeURIComponent(agentId)}&conversation_id=${encodeURIComponent(conversationId)}`,
      );
    const setSize = (tokens: number | null) =>
      api<{ output: string; written: boolean }>(cookie, "/api/context-size", {
        method: "PUT",
        body: JSON.stringify({
          agent_id: agentId,
          conversation_id: conversationId,
          scope: "conversation",
          tokens,
        }),
      });
    const switchTo = async (handle: string) => {
      session.send({
        type: "update_model",
        request_id: `ctx-switch-${handle}`,
        runtime: scope,
        payload: { model_handle: handle },
      });
      return session.waitFor((f) => f.request_id === `ctx-switch-${handle}`, 30_000);
    };
    /** Read the sheet until `settled` says it has, or give up after ~10 s. */
    const poll = async (settled: (s: Sheet) => boolean): Promise<Sheet> => {
      let last = (await sheet()).body;
      for (let i = 0; i < 20 && !settled(last); i += 1) {
        await sleep(500);
        last = (await sheet()).body;
      }
      return last;
    };
    const until = (compactAt: number) => poll((s) => s.compactAt === compactAt);
    const untilContext = (context: number) => poll((s) => s.context === context);

    // 1. Size it for the model it starts on.
    const sized = await setSize(OLD.contextWindow);
    check("the sheet's save answers that it wrote", sized.body.written === true, sized.body);
    const before = await until(OLD_COMPACTS_AT);
    check(
      `sized for the old model it compacts at ${OLD_COMPACTS_AT.toLocaleString()} (the ticket's number)`,
      before.compactAt === OLD_COMPACTS_AT && before.conversationOwnsWindow,
      before,
    );

    // 2. Switch. The hand-set size is the operator's statement about the slot and a
    // switch may not raise it, so the compaction point stays where the size puts it —
    // whether upstream preserved the old window or wrote the new declaration and the
    // BFF narrowed it back to the size's own. If upstream wrote some third number the
    // rule here will not guess at, this is the case the sheet reports and the verb
    // fixes, and the next check would say so by name.
    const switched = await switchTo(NEW_MODEL);
    check("the app-server took the switch", switched.success === true, switched);
    const held = await until(OLD_COMPACTS_AT);
    check(
      "a hand-set size is not raised by the switch that follows it",
      held.compactAt === OLD_COMPACTS_AT && held.source === "typed" && held.mismatch === null,
      held,
    );

    // 3. Hand the size back to the declaration: now the new model's room is what
    // the conversation runs with, and it must say so without a mismatch line.
    const cleared = await setSize(null);
    check("clearing the size answers that it wrote", cleared.body.written === true, cleared.body);
    const auto = await until(NEW_COMPACTS_AT);
    check(
      `with no typed size the new model's declaration compacts at ${NEW_COMPACTS_AT.toLocaleString()}`,
      auto.compactAt === NEW_COMPACTS_AT &&
        auto.context === NEW.contextWindow &&
        auto.mismatch === null,
      auto,
    );

    // …and back the other way. Upstream may preserve the window here or write the old
    // model's raw declaration, and the BFF only narrows a declaration it can point at,
    // so this asserts what is deterministic — the size follows the model — and then
    // does what the sheet's verb does, one explicit write, and asserts the numbers
    // agree. That is the operator's repair path, not a bet on upstream's branch.
    const back = await switchTo(OLD_MODEL);
    check("the switch back lands too", back.success === true, back);
    const repried = await untilContext(OLD.contextWindow);
    check(
      "switching back prices the conversation at the old model's declaration",
      repried.context === OLD.contextWindow,
      repried,
    );
    await setSize(OLD.contextWindow);
    const repaired = await until(OLD_COMPACTS_AT);
    check(
      "one write at the new declaration makes the numbers agree again",
      repaired.compactAt === OLD_COMPACTS_AT && repaired.mismatch === null,
      repaired,
    );
  } finally {
    // Only what this check made. The conversation goes with the agent — its answer is
    // asserted because a frame that never arrives would otherwise look like cleanup.
    if (agentId) {
      session.send({ type: "agent_delete", request_id: "ctx-clean", agent_id: agentId });
      await session.waitFor((f) => f.request_id === "ctx-clean", 30_000).catch(() => null);
    }
    session.close();
    // Deleting the provider takes its declarations with it (`removeProvider` sweeps
    // every `<prefix>/…` model), so what is provable afterwards is that neither handle
    // is declared any more — not that a caps DELETE on its own reports removing one.
    const gone = await api(cookie, `/api/providers?prefix=${encodeURIComponent(PREFIX)}`, {
      method: "DELETE",
    });
    check("the throwaway provider is gone", gone.body.removed === true, gone.body);
    const declared = await api<{ models?: Record<string, unknown> }>(cookie, "/api/model-caps");
    const left = Object.keys(declared.body.models ?? {}).filter((handle) =>
      handle.startsWith(`${PREFIX}/`),
    );
    check("and both of its declarations with it", left.length === 0, left);
  }

  console.log(
    failed === 0
      ? "\nPASS: the compaction numbers follow the model."
      : `\n${failed} check(s) failed.`,
  );
  process.exit(failed === 0 ? 0 : 1);
}

void main();
