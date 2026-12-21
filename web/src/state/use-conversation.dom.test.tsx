/**
 * The link-word banner's own two claims, observed on the live hook: an error
 * carrying the client's link word clears when the link rises back to `live`
 * (the reconnect already refetched what the drop missed), and an error whose
 * words came from the server survives exactly that return — a refusal is not
 * a half-open socket, and the link coming back has not answered it.
 */
import { expect, test } from "bun:test";
import { useCallback, useMemo, useState } from "react";
import { LINK_DOWN_MESSAGE } from "../lib/link-status.ts";
import type { LinkState } from "../lib/session-client.ts";
import { mount, settle } from "../test/harness.tsx";
import type { ConversationApi } from "./use-conversation.ts";
import { useConversation } from "./use-conversation.ts";
import type { SessionApi } from "./use-session.ts";

/** The next history load rejects once with this message, then answers empty. */
let failNext: string | null = null;
/** What the fake socket reports as this scope's remembered turn start. */
let turnStartsOverride: ReadonlyMap<string, number> = new Map();
/** The frame handler the hook subscribed with — a test's way in. */
let pushFrame: (frame: Record<string, unknown>) => void = () => {};
const request = async (type: string): Promise<unknown> => {
  if (type === "conversation_messages_list" && failNext) {
    const message = failNext;
    failNext = null;
    throw new Error(message);
  }
  return { messages: [], has_more: false, next_before: null };
};

const view: {
  api: ConversationApi | null;
  setLink: (l: LinkState) => void;
  setTurnStarts: (m: ReadonlyMap<string, number>) => void;
} = { api: null, setLink: () => {}, setTurnStarts: () => {} };

function Probe() {
  const [link, setLink] = useState<LinkState>("connecting");
  const [starts, setStarts] = useState<ReadonlyMap<string, number>>(turnStartsOverride);
  const session: SessionApi = useMemo(
    () => ({
      link,
      upstream: "connected",
      ready: link === "live",
      appServerInfo: null,
      request: request as SessionApi["request"],
      send: () => {},
      setScopes: () => {},
      setPiWatch: () => {},
      markResynced: () => {},
      onFrame: (handler) => {
        pushFrame = handler as (frame: Record<string, unknown>) => void;
        return () => {};
      },
      onResync: () => () => {},
      lastError: null,
      clearError: () => {},
      activeScopes: new Set<string>(),
      turnStarts: starts,
      activeAgentIds: new Set<string>(),
      deletionPulse: 0,
      archivalNotice: null,
    }),
    [link, starts],
  );
  const api = useConversation(session, "agent-1", "conv-1");
  view.api = api;
  view.setLink = useCallback((next: LinkState) => setLink(next), []);
  view.setTurnStarts = useCallback((m: ReadonlyMap<string, number>) => setStarts(m), []);
  return null;
}

async function offlineWithAFailedLoad(message: string) {
  failNext = message;
  const handle = await mount(<Probe />);
  // The cold load runs once the link is up — and lands on the broken socket,
  // which is exactly the sequence the socket drop-then-return describes.
  await settle(() => view.setLink("live"));
  await settle(() => view.setLink("offline"));
  await settle();
  return handle;
}

test("a Not-connected banner clears when the link returns", async () => {
  const handle = await offlineWithAFailedLoad(LINK_DOWN_MESSAGE);
  expect(view.api?.error).toBe(LINK_DOWN_MESSAGE);
  // The rising edge back to live is what the banner waits for.
  await settle(() => view.setLink("live"));
  expect(view.api?.error).toBeNull();
  handle.unmount();
});

test("a server-worded error survives the link returning", async () => {
  const handle = await offlineWithAFailedLoad("Workspace quota exceeded for this agent");
  await settle(() => view.setLink("live"));
  // Only the client's own word clears itself; the refusal stands until it is
  // answered or dismissed.
  expect(view.api?.error).toBe("Workspace quota exceeded for this agent");
  handle.unmount();
});

test("the BFF's earlier turn start seeds the timer, and only when earlier", async () => {
  // A reload mid-turn (or a second device) must continue the elapsed timer, not
  // restart it: the BFF's remembered start wins over the tab's own clock —
  // but only when it is earlier, so a re-healed activity entry (a BFF restart
  // mid-turn heals its start late) cannot push a running timer backwards.
  const remembered = Date.now() - 60_000;
  failNext = null;
  turnStartsOverride = new Map([["agent-1::conv-1", remembered]]);
  const handle = await mount(<Probe />);
  await settle(() => view.setLink("live"));
  // The app-server says this scope is processing; the tab's own first tick
  // would have started the clock now, and the remembered one must win.
  await settle(() =>
    pushFrame({
      type: "update_device_status",
      runtime: { agent_id: "agent-1", conversation_id: "conv-1" },
      device_status: { is_processing: true },
    }),
  );
  expect(view.api?.processing).toBe(true);
  expect(view.api?.turnStartedAt).toBe(remembered);
  // A later remembered start arriving next must not move it: within a live
  // session the send that started the turn owns the clock once seeded.
  await settle(() => view.setTurnStarts(new Map([["agent-1::conv-1", Date.now() + 60_000]])));
  await settle(() =>
    pushFrame({
      type: "update_device_status",
      runtime: { agent_id: "agent-1", conversation_id: "conv-1" },
      device_status: { is_processing: true },
    }),
  );
  expect(view.api?.turnStartedAt).toBe(remembered);
  await settle(() => view.setTurnStarts(new Map()));
  handle.unmount();
});
