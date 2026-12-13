/**
 * Settings → Telegram and Settings → Slack: one route family per channel, addressed
 * by the id in the path. The state files themselves are explained in `state.ts`;
 * these routes gate them by the compose-profile token of the channel a request
 * names — the token that makes that channel's bot exist — and by a live
 * app-server, because the io goes through the app-server file channel.
 *
 * One segment carries both channels (`/api/channels/slack`, `/api/channels/telegram`)
 * because the gateway is one process and the screen is one section: a per-channel
 * module would be two copies of the same five handlers, and the copy is where the
 * gating would drift.
 *
 * What applies live and what does not: routes and pairing approvals are re-read by
 * the gateway per inbound message, so approve/remove need nothing; account changes
 * (tokens, `enabled`, the Slack app's agent) are applied when the supervise
 * wrapper restarts the gateway on the file change
 * (docker/channel-gateway-supervise.sh).
 *
 * The session check is not here on purpose: `index.ts` gates every `/api/*` route
 * with `requireSession` before registering these.
 */

import type { Context, Hono } from "hono";
import { errorMessage } from "../errors.ts";
import type { RouteEnv } from "../route-env.ts";
import type { ChannelsIo } from "./service.ts";
import {
  approvePairing,
  dropPending,
  dropRoutes,
  InvalidTelegramRequestError,
  loadChannelStatus,
  notifyPairingApproved,
  type PairingBindingNames,
  saveSlackAccount,
  saveTelegramAccount,
  TelegramPairingNotFoundError,
} from "./service.ts";
import { type ChannelId, isChannelId } from "./state.ts";

export interface ChannelRouteDeps {
  /** The one upstream connection: the file channel dies with it. */
  isReady: () => boolean;
  /** The compose-profile token of one channel — no gateway bot, no channel. */
  channelEnabled: (channel: ChannelId) => boolean;
  io: ChannelsIo;
  /** Injected in tests; the real Bot API call is the global fetch. */
  send?: typeof fetch;
  /** Server-side line when a notice fails — the UI already told its own half. */
  log?: (message: string) => void;
  /** Human-readable names for the bound pair, for the chat's notice. */
  bindingNames?: (agentId: string, conversationId: string) => Promise<PairingBindingNames>;
}

const LABELS: Record<ChannelId, string> = { telegram: "Telegram", slack: "Slack" };

type Gate = { channel: ChannelId } | { error: Response };

export function registerChannelRoutes<Env extends RouteEnv>(
  app: Hono<Env>,
  deps: ChannelRouteDeps,
): void {
  const { isReady, channelEnabled, io, send = fetch, bindingNames, log } = deps;

  /**
   * The order is the answer: an unknown channel id is not this app's channel, an
   * off one never touches a file, and a dead upstream connection is 503 rather
   * than a 502 from the first read.
   */
  const gate = (c: Context<Env>, raw: string | undefined): Gate => {
    if (!isChannelId(raw)) return { error: c.text("No such channel", 404) };
    if (!channelEnabled(raw))
      return { error: c.text(`${LABELS[raw]} is off: COMPOSE_PROFILES`, 404) };
    if (!isReady()) return { error: c.text("App-server is not connected", 503) };
    return { channel: raw };
  };

  app.get("/api/channels/:channel", async (c) => {
    const g = gate(c, c.req.param("channel"));
    if ("error" in g) return g.error;
    try {
      return c.json(await loadChannelStatus(io, g.channel));
    } catch (error) {
      return c.text(errorMessage(error), 502);
    }
  });

  app.put("/api/channels/:channel/account", async (c) => {
    const g = gate(c, c.req.param("channel"));
    if ("error" in g) return g.error;
    const body = await c.req.json().catch(() => null);
    try {
      // The account summary only — a token is write-only and never leaves the
      // BFF, not even to this session.
      const account =
        g.channel === "telegram"
          ? await saveTelegramAccount(io, body)
          : await saveSlackAccount(io, body);
      return c.json({ account });
    } catch (error) {
      if (error instanceof InvalidTelegramRequestError) return c.text(error.message, 400);
      return c.text(errorMessage(error), 502);
    }
  });

  app.post("/api/channels/:channel/pairings/approve", async (c) => {
    const g = gate(c, c.req.param("channel"));
    if ("error" in g) return g.error;
    // Not a missing form: upstream gives Slack no pairing at all, so there is
    // nothing pending to approve and no notice to send.
    if (g.channel !== "telegram") return c.text("Slack has no pairing codes", 404);
    const body = await c.req.json().catch(() => null);
    try {
      const result = await approvePairing(io, body);
      // The pairing is real the moment the files are written; telling the
      // chat is a courtesy to the human on the other side, and its failure
      // never unwinds the approval — it only says so in `notified`.
      let binding: PairingBindingNames | null = null;
      if (bindingNames && result.route.agentId && result.route.conversationId) {
        binding = await bindingNames(result.route.agentId, result.route.conversationId).catch(
          () => null,
        );
      }
      const notified = await notifyPairingApproved(io, result.route.chatId, binding, send);
      if (!notified)
        log?.(`telegram: pairing approved for chat ${result.route.chatId}, notice not delivered`);
      return c.json({ ...result, notified });
    } catch (error) {
      if (error instanceof InvalidTelegramRequestError) return c.text(error.message, 400);
      if (error instanceof TelegramPairingNotFoundError) return c.text(error.message, 404);
      return c.text(errorMessage(error), 502);
    }
  });

  // Ignore a pending pairing. The code arrives as a query param: DELETE
  // bodies are not a thing browsers send reliably.
  app.delete("/api/channels/:channel/pairings", async (c) => {
    const g = gate(c, c.req.param("channel"));
    if ("error" in g) return g.error;
    if (g.channel !== "telegram") return c.text("Slack has no pairing codes", 404);
    const code = c.req.query("code")?.trim() ?? "";
    if (!code) return c.text("code is required", 400);
    try {
      return (await dropPending(io, code))
        ? c.json({ dropped: true })
        : c.text("No such pending pairing", 404);
    } catch (error) {
      return c.text(errorMessage(error), 502);
    }
  });

  app.delete("/api/channels/:channel/routes", async (c) => {
    const g = gate(c, c.req.param("channel"));
    if ("error" in g) return g.error;
    const chatId = c.req.query("chatId")?.trim() ?? "";
    if (!chatId) return c.text("chatId is required", 400);
    // Optional, because a thread is a row of its own: without it the whole chat
    // goes, with it only that thread's conversation does.
    const threadId = c.req.query("threadId")?.trim() || null;
    try {
      return (await dropRoutes(io, g.channel, chatId, threadId))
        ? c.json({ dropped: true })
        : c.text("No route for this chat", 404);
    } catch (error) {
      return c.text(errorMessage(error), 502);
    }
  });
}
