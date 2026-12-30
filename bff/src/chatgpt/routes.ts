/**
 * `/api/chatgpt` — the one ChatGPT sign-in, shared by Codex workers and the
 * ChatGPT plan provider, and the plan's usage. No answer here ever carries a token.
 *
 * Offered on every install: no compose profile stands in front of it. The session
 * check is not here on purpose: `index.ts` gates every `/api/*` route with
 * `requireSession` before registering these.
 */

import type { WsProtocolMessage } from "@letta-ai/letta-code/app-server-protocol";
import type { Context, Hono } from "hono";
import { errorMessage } from "../errors.ts";
import type { RouteEnv } from "../route-env.ts";
import type { ChatGptLogin } from "./login.ts";

export const CHATGPT_READ_ONLY =
  "The ChatGPT subscription is read-only while SIGNIN=none: nothing authenticates a session, " +
  "so an agent could sign itself in. Choose SIGNIN=password.";

export type ChatGptUsageResponse = Extract<
  WsProtocolMessage,
  { type: "chatgpt_usage_read_response" }
>;

export interface ChatGptRouteDeps {
  login: Pick<ChatGptLogin, "status" | "start" | "cancel" | "signOut">;
  /** Somebody signs in here, so a session proves a person asked (`chatGptWritable`). */
  writable: boolean;
  /** What runs on the login right now, so a sign-out can say what it stops. */
  usedBy: () => Promise<{ mainModel: boolean; codexWorkers: boolean }>;
  /** How many agents are still set to one of the plan's models; null when nobody can say. */
  agentsLeft: () => Promise<number | null>;
  isReady: () => boolean;
  /** `chatgpt_usage_read`, passed on as it is; throws with what upstream said. */
  readUsage: () => Promise<NonNullable<ChatGptUsageResponse["usage"]>>;
}

export function registerChatGptRoutes<Env extends RouteEnv>(
  app: Hono<Env>,
  { login, writable, usedBy, agentsLeft, isReady, readUsage }: ChatGptRouteDeps,
): void {
  const answer = async (c: Context, extra = {}) =>
    c.json({ ...(await login.status()), writable, usedBy: await usedBy(), ...extra });
  const refusal = (c: Context) => (writable ? null : c.text(CHATGPT_READ_ONLY, 403));

  app.get("/api/chatgpt", async (c) => {
    const { state } = await login.status();
    const over = state === "signed_out" || state === "expired";
    // The plan's row says what became of its agents, and only then.
    if (!over || !(await usedBy()).mainModel) return answer(c);
    return answer(c, { agentsLeft: await agentsLeft() });
  });

  app.post("/api/chatgpt/login", async (c) => {
    const refused = refusal(c);
    if (refused) return refused;
    try {
      await login.start();
      return await answer(c);
    } catch (error) {
      return c.text(errorMessage(error), 502);
    }
  });

  app.delete("/api/chatgpt/login", async (c) => {
    const refused = refusal(c);
    if (refused) return refused;
    login.cancel();
    return answer(c);
  });

  app.delete("/api/chatgpt", async (c) => {
    const refused = refusal(c);
    if (refused) return refused;
    await login.signOut();
    return answer(c);
  });

  app.get("/api/chatgpt/usage", async (c) => {
    if (!isReady()) return c.text("App-server is not connected", 503);
    if (!(await usedBy()).mainModel) return c.text("The ChatGPT plan is not a provider here", 404);
    try {
      return c.json({ usage: await readUsage() });
    } catch (error) {
      return c.text(errorMessage(error), 502);
    }
  });
}
