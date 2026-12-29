/**
 * Settings → Codex and the run viewer. The files themselves are explained in
 * `service.ts`; the settings and run routes gate them by the `codex` compose-profile token
 * and by a live app-server, because the io goes through the app-server file
 * channel. `index.ts` registers them where they used to sit, so middleware order
 * is unchanged. The ChatGPT sign-in routes touch no app-server file, so they need
 * only the token.
 * The session check is not here on purpose: `index.ts` gates every `/api/*` route
 * with `requireSession` before registering these.
 * */

import type { Context, Hono } from "hono";
import { errorMessage } from "../errors.ts";
import type { RouteEnv } from "../route-env.ts";
import { parseAgentScope } from "../runs/attribution.ts";
import type { ChatGptLogin } from "./chatgpt/login.ts";
import type { ProxySwitch } from "./chatgpt/switch.ts";
import { isCodexThreadId } from "./rollout.ts";
import {
  type CodexFileIo,
  getCodexRun,
  listCodexRuns,
  loadCodexSettings,
  saveCodexSettings,
  suggestedCodexBaseUrl,
} from "./service.ts";
import {
  type CodexSettings,
  InvalidCodexSettingsError,
  toPublicCodexSettings,
} from "./settings.ts";

const PROFILE_OFF = "Codex workers are off: COMPOSE_PROFILES";
const PLAN_READ_ONLY =
  "The ChatGPT subscription is read-only while SIGNIN=none: nothing authenticates a session, " +
  "so an agent could sign itself in. Choose SIGNIN=password, or run workers on an endpoint.";

class PlanReadOnlyError extends Error {}

export interface CodexRouteDeps {
  /** The one upstream connection: the file channel dies with it. */
  isReady: () => boolean;
  /** The `codex` compose-profile token — nothing to configure without the CLI. */
  codexEnabled: boolean;
  /** Somebody signs in here, so a session proves a person asked (`codexPlanWritable`). */
  planWritable: boolean;
  io: CodexFileIo;
  /** The login subscription mode runs on (`chatgpt/login.ts`). */
  login: Pick<ChatGptLogin, "status" | "ready" | "start" | "cancel" | "signOut">;
  /** Where subscription mode points Codex (`chatgpt/proxy.ts`). */
  proxyBaseUrl: string;
  /** What the proxy obeys, out of agents' reach (`chatgpt/switch.ts`). */
  proxySwitch: ProxySwitch;
}

const spendsPlan = (s: CodexSettings) => s.enabled && s.mode === "subscription";

export function registerCodexRoutes<Env extends RouteEnv>(
  app: Hono<Env>,
  deps: CodexRouteDeps,
): void {
  const { isReady, codexEnabled, planWritable, io, login, proxyBaseUrl, proxySwitch } = deps;

  /** What every route that changes the ChatGPT login passes first. */
  const refusal = (c: Context): Response | null => {
    if (!codexEnabled) return c.text(PROFILE_OFF, 404);
    return planWritable ? null : c.text(PLAN_READ_ONLY, 403);
  };
  const loginStatus = async () => ({ ...(await login.status()), writable: planWritable });

  app.get("/api/codex/settings", async (c) => {
    if (!isReady()) return c.text("App-server is not connected", 503);
    try {
      const [settings, suggestedBaseUrl, proxyOn] = await Promise.all([
        loadCodexSettings(io),
        suggestedCodexBaseUrl(io),
        proxySwitch.isOn(),
      ]);
      // The file can say more than the proxy allows (an agent can edit it): show what holds.
      if (spendsPlan(settings) && !proxyOn) settings.enabled = false;
      return c.json({ settings: toPublicCodexSettings(settings), suggestedBaseUrl });
    } catch (error) {
      return c.text(errorMessage(error), 502);
    }
  });

  app.put("/api/codex/settings", async (c) => {
    // Gated by the `codex` profile token: nothing to configure without the CLI,
    // and the connect-time reapply has already forced the stored switch off.
    if (!codexEnabled) return c.text(PROFILE_OFF, 404);
    if (!isReady()) return c.text("App-server is not connected", 503);
    const body = await c.req.json().catch(() => null);
    try {
      const saved = await saveCodexSettings(io, body, {
        signedIn: await login.ready(),
        proxyBaseUrl,
        // Shut before the files change, so a write that fails cannot leave it open.
        beforeWrite: async (next) => {
          if (!spendsPlan(next)) await proxySwitch.set(false);
          else if (!planWritable) throw new PlanReadOnlyError(PLAN_READ_ONLY);
        },
      });
      if (spendsPlan(saved)) await proxySwitch.set(true);
      return c.json({ settings: toPublicCodexSettings(saved) });
    } catch (error) {
      if (error instanceof InvalidCodexSettingsError) return c.text(error.message, 400);
      if (error instanceof PlanReadOnlyError) return c.text(error.message, 403);
      return c.text(errorMessage(error), 502);
    }
  });

  // Sign-in for subscription mode. No answer here ever carries a token.
  app.get("/api/codex/chatgpt", async (c) => {
    if (!codexEnabled) return c.text(PROFILE_OFF, 404);
    return c.json(await loginStatus());
  });

  app.post("/api/codex/chatgpt/login", async (c) => {
    const refused = refusal(c);
    if (refused) return refused;
    try {
      await login.start();
      return c.json(await loginStatus());
    } catch (error) {
      return c.text(errorMessage(error), 502);
    }
  });

  app.delete("/api/codex/chatgpt/login", async (c) => {
    const refused = refusal(c);
    if (refused) return refused;
    login.cancel();
    return c.json(await loginStatus());
  });

  app.delete("/api/codex/chatgpt", async (c) => {
    const refused = refusal(c);
    if (refused) return refused;
    await login.signOut();
    return c.json(await loginStatus());
  });

  app.get("/api/codex/runs", async (c) => {
    if (!isReady()) return c.text("App-server is not connected", 503);
    const limit = Math.min(Math.max(Number(c.req.query("limit")) || 10, 1), 30);
    // `?agent=<id>` is the Runs pane's scope: that agent's runs, plus `other`
    // saying how many the filter dropped. An unknown id is a 400, not an empty list.
    const agent = parseAgentScope(c.req.query("agent"));
    if (agent === null) return c.text("Not an agent id", 400);
    try {
      return c.json(await listCodexRuns(io, limit, Date.now(), agent.agentId));
    } catch (error) {
      return c.text(errorMessage(error), 502);
    }
  });

  app.get("/api/codex/runs/:threadId", async (c) => {
    if (!isReady()) return c.text("App-server is not connected", 503);
    const threadId = c.req.param("threadId");
    // The id becomes part of a file lookup; only a real Codex thread id gets that far.
    if (!isCodexThreadId(threadId)) return c.text("Not a Codex thread id", 400);
    try {
      const run = await getCodexRun(io, threadId);
      return run ? c.json({ run }) : c.text("No such Codex run", 404);
    } catch (error) {
      return c.text(errorMessage(error), 502);
    }
  });
}
