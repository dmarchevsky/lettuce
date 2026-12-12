import { useCallback, useEffect, useState } from "react";
import {
  fetchSlackStatus,
  removeChannelRoute,
  saveSlackAccount,
  type SlackStatus,
} from "../lib/channels.ts";
import {
  type AgentSummary,
  type ConversationSummary,
  readAgents,
  readConversations,
} from "../state/use-agents.ts";
import type { SessionApi } from "../state/use-session.ts";
import { ToggleRow } from "./MenuRow.tsx";
import { toast } from "./Toast.tsx";

/**
 * The Slack block of Settings → Channels: one Slack app, in Socket Mode, speaking
 * for one agent (bff/src/channels/).
 *
 * Two things make it read differently from the Telegram block, and both are
 * upstream's doing rather than ours: Slack has no pairing — an unlisted member is
 * refused on the spot rather than being sent a code (`channels/access-control.ts`
 * answers `allow` for Slack under a pairing policy), so the gate here is the
 * member list beside the agent it protects — and the app must be told which agent
 * it represents before it answers anything at all (`registry-routes.ts`
 * `ensureSlackRoute`), which is why an agent is part of every save rather than a
 * per-chat choice as in Telegram.
 *
 * Neither token is ever shown again: like a provider key, it is write-only, and
 * only its last four characters come back.
 */

type DmPolicy = "open" | "allowlist";

/** `D…` is a direct message, anything else a channel — upstream's own rule. */
function chatKind(chatId: string): string {
  return chatId.startsWith("D") ? "direct message" : "channel mention";
}

/** The member ids as typed — any comma, space or newline separates two of them. */
function parseMemberIds(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

export function SlackChannelCard({ session }: { session: SessionApi }) {
  const [status, setStatus] = useState<SlackStatus | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [appToken, setAppToken] = useState("");
  const [botToken, setBotToken] = useState("");
  const [agentId, setAgentId] = useState("");
  const [dmPolicy, setDmPolicy] = useState<DmPolicy>("open");
  const [memberIds, setMemberIds] = useState("");
  const [agents, setAgents] = useState<AgentSummary[] | null>(null);
  const [conversations, setConversations] = useState<Record<string, ConversationSummary[]>>({});

  const load = useCallback(async () => {
    try {
      const next = await fetchSlackStatus();
      setStatus(next);
      setAgentId(next.account?.agentId ?? "");
      setDmPolicy(next.account?.dmPolicy === "allowlist" ? "allowlist" : "open");
      setMemberIds((next.account?.allowedUsers ?? []).join(", "));
      setMessage(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (agents !== null) return;
    session
      .request("agent_list", { query: { limit: 100 } })
      .then((response) => setAgents(readAgents(response)))
      .catch(() => setAgents([]));
  }, [agents, session]);

  const loadConversations = useCallback(
    (id: string) => {
      if (conversations[id]) return;
      session
        .request("conversation_list", { query: { agent_id: id, limit: 100 } })
        .then((response) =>
          setConversations((current) => ({ ...current, [id]: readConversations(response) })),
        )
        .catch(() => setConversations((current) => ({ ...current, [id]: [] })));
    },
    [conversations, session],
  );

  // A bound chat reads as "Assistant · Slack DM", not a conversation id, so the
  // agents its chats point at get their lists fetched for display too.
  useEffect(() => {
    for (const route of status?.routes ?? []) if (route.agentId) loadConversations(route.agentId);
  }, [status, loadConversations]);

  const act = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await action();
      await load();
      toast(done);
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "bad");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const account = status?.account ?? null;
  const storedMembers = (account?.allowedUsers ?? []).join(", ");

  /**
   * One draft record: the two tokens, the agent, the policy and the member list.
   * A token typed *is* the draft (it never comes back); the rest are dirty when
   * they differ from what was loaded — so the Save answers a draft and nothing
   * else, and an app with nothing changed offers no press.
   */
  const dirty =
    appToken.trim().length > 0 ||
    botToken.trim().length > 0 ||
    agentId !== (account?.agentId ?? "") ||
    dmPolicy !== (account?.dmPolicy === "allowlist" ? "allowlist" : "open") ||
    memberIds !== storedMembers;

  const conversationLabel = (route: {
    agentId: string | null;
    conversationId: string | null;
  }): string => {
    const list = route.agentId ? conversations[route.agentId] : undefined;
    const found = list?.find((conversation) => conversation.id === route.conversationId);
    return found ? found.summary : (route.conversationId ?? "—");
  };

  const save = () => {
    void act(
      async () => {
        await saveSlackAccount({
          ...(appToken.trim() ? { appToken: appToken.trim() } : {}),
          ...(botToken.trim() ? { botToken: botToken.trim() } : {}),
          agentId,
          dmPolicy,
          allowedUsers: parseMemberIds(memberIds),
        });
        setAppToken("");
        setBotToken("");
      },
      account
        ? "Saved — the gateway reloads with it in a few seconds."
        : // Neither token is asked of Slack at save time: a wrong one saves and
          // simply leaves the app silent. Say who can actually tell.
          "Saved — now message the bot in Slack. If it stays silent, the gateway log says so.",
    );
  };

  if (!status) {
    return (
      <>
        {message ? (
          <p className="warning small" role="alert">
            <span>{message}</span>
          </p>
        ) : (
          <p className="muted pad">Loading…</p>
        )}
        <div className="pad-x">
          <button type="button" className="button ghost" onClick={() => void load()}>
            Reload
          </button>
        </div>
      </>
    );
  }

  const agentName = (id: string | null): string =>
    !id ? "no agent" : (agents?.find((agent) => agent.id === id)?.name ?? id);

  // A stored agent id this app no longer lists is shown as itself, labelled: the
  // alternative is a select that silently reads "Choose an agent" while the
  // gateway is pointed at something, and that is a worse thing to be told.
  const storedAgentGone =
    account?.agentId && agents
      ? !agents.some((agent) => agent.id === account.agentId)
        ? account.agentId
        : null
      : null;

  return (
    <>
      <p className="muted small pad">
        One Slack app in Socket Mode — an outbound connection, so this needs no port, no tunnel and no
        new sign-in route. Slack has no pairing codes: the app speaks for{" "}
        <em>one agent</em>, and a workspace member reaches it only if you allow them.
      </p>

      {account ? (
        <div className="pad-x">
          <ToggleRow
            title="Slack channel"
            description="Off stops the app within ~10 seconds; the chats below are kept."
            checked={account.enabled}
            disabled={busy}
            onChange={(next) =>
              void act(
                () => saveSlackAccount({ enabled: next, agentId: account.agentId ?? "" }),
                next
                  ? "On — the gateway reloads with the app."
                  : "Off — the app stops; its chats survive.",
              )
            }
          />
        </div>
      ) : null}

      {account ? (
        <p className="small pad">
          Running with app token <span className="mono">••••{account.appTokenTail ?? "?"}</span> and
          bot token <span className="mono">••••{account.botTokenTail ?? "?"}</span>, as{" "}
          {agentName(account.agentId)}. Slack installs its own runtime the first time the gateway
          starts with this app on — that start takes about ten seconds more.
        </p>
      ) : null}

      {/* The app cannot answer a single message without an agent, so a saved app
          that has none (made outside this screen, or since edited) says so here
          rather than leaving the operator to wonder why Slack is quiet. */}
      {account && !account.agentId ? (
        <p className="warning small" role="alert">
          <span>No agent yet: every chat that finds this app is refused until one is chosen.</span>
        </p>
      ) : null}

      <p className="section-note">{account ? "App settings" : "Connect a Slack app"}</p>
      <div className="pad-x">
        <label className="field">
          This app speaks for
          <select value={agentId} onChange={(event) => setAgentId(event.target.value)}>
            <option value="" disabled>
              {agents === null ? "Loading agents…" : "Choose an agent"}
            </option>
            {agents?.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
            {storedAgentGone ? (
              <option value={storedAgentGone}>{storedAgentGone} (no longer an agent)</option>
            ) : null}
          </select>
          <span className="muted small">
            {account
              ? "Change it and the chats already connected keep their own agent; new ones get this one."
              : "Every chat that finds this app gets its own conversation with that agent."}
          </span>
        </label>

        <label className="field">
          Who may use it
          <select
            value={dmPolicy}
            onChange={(event) => setDmPolicy(event.target.value as DmPolicy)}
          >
            <option value="open">Everyone in the workspace</option>
            <option value="allowlist">Only the member IDs I list</option>
          </select>
        </label>

        {dmPolicy === "allowlist" ? (
          <label className="field">
            Member IDs
            <textarea
              value={memberIds}
              rows={2}
              spellCheck={false}
              placeholder="U01AB2CDE3, U09ZZ8YX7W"
              onChange={(event) => setMemberIds(event.target.value)}
            />
            <span className="muted small">
              Slack → your profile → ⋯ → Copy member ID. Anyone not listed gets a refusal, not the
              agent.
            </span>
          </label>
        ) : null}

        <label className="field">
          {account ? "Replace app token" : "App token"}
          <input
            type="password"
            value={appToken}
            placeholder="xapp-…"
            autoComplete="off"
            onChange={(event) => setAppToken(event.target.value)}
          />
          {!account ? (
            <span className="muted small">
              From the Slack app&apos;s Socket Mode settings. Saved to the gateway&apos;s state; the
              UI never shows it back.
            </span>
          ) : null}
        </label>

        <label className="field">
          {account ? "Replace bot token" : "Bot token"}
          <input
            type="password"
            value={botToken}
            placeholder="xoxb-…"
            autoComplete="off"
            onChange={(event) => setBotToken(event.target.value)}
          />
          {!account ? (
            <span className="muted small">
              From the same app, once it is installed to the workspace.
            </span>
          ) : null}
        </label>

        {dirty ? (
          <div className="button-row">
            <button
              type="button"
              className="button"
              disabled={busy || !agentId || (!account && !(appToken.trim() && botToken.trim()))}
              onClick={() => void save()}
            >
              {account ? "Save" : "Save & connect"}
            </button>
            {!busy ? <span className="muted small">Unsaved changes</span> : null}
          </div>
        ) : null}
      </div>

      {!account ? (
        <p className="small pad">
          Start the Slack app with a token and an agent chosen, then message it: the first message
          opens the conversation, and it appears under Chats below.
        </p>
      ) : null}

      {status.routes.length > 0 ? (
        <>
          <p className="section-note">Chats</p>
          <div className="pad-x">
            <ul className="menu-list">
              {status.routes.map((route) => (
                <li key={route.chatId}>
                  <div className="menu-row">
                    <span className="menu-row-text">
                      <span className="menu-row-title">
                        <span className="mono">{route.chatId}</span> · {chatKind(route.chatId)}
                        {!route.enabled ? " (disabled)" : ""}
                      </span>
                      <span className="menu-row-desc">
                        {agentName(route.agentId)} · {conversationLabel(route)}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="button ghost compact"
                      disabled={busy}
                      onClick={() =>
                        void act(
                          () => removeChannelRoute("slack", route.chatId),
                          "Unbound — messages from that chat stop reaching the agent.",
                        )
                      }
                    >
                      Remove
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
          <p className="small pad">
            A direct message or a channel mention that is allowed opens its own conversation with the
            app&apos;s agent; the first message you send is what creates the row here.
          </p>
        </>
      ) : null}
    </>
  );
}
