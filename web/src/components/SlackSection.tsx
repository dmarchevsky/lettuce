import { useCallback, useEffect, useState } from "react";
import {
  fetchSlackStatus,
  removeChannelRoute,
  type SlackStatus,
  saveSlackAccount,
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
 * Settings → Slack: one Slack app, in Socket Mode, speaking for one agent
 * (bff/src/channels/). Its own section, gated on the `slack` token alone.
 *
 * Two things make it read differently from Telegram, and both are upstream's doing
 * rather than ours: Slack has no pairing — a member who is not
 * allowed is refused on the spot rather than being sent a code, so the gate here is
 * the member list beside the agent it protects — and the app must be told which
 * agent it represents before it answers anything at all, which is why an agent is
 * part of every save rather than a per-chat choice as in Telegram.
 *
 * The pane is titled with the channel, so no group repeats it: the bound chats are
 * simply **Chats**.
 *
 * Neither token is ever shown again: like a provider key it is write-only, and only
 * its last four characters come back. So the order of the fields follows what the
 * operator came to do: with nothing connected yet, the two tokens lead; once the app
 * exists, what it *is* leads and the tokens are a replacement.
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

export function SlackSection({ session }: { session: SessionApi }) {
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
          "Saved — now message the app in Slack. If it stays silent, the gateway log says why.",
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

  // A stored id the loaded list does not contain is named as what it is: a sentence
  // that reads "…as agent-probe" when no such agent exists is a lie of the same
  // shape as a select that silently reads "Choose an agent". While the list is
  // still loading the id alone is all we may claim.
  const agentName = (id: string | null): string => {
    if (!id) return "no agent";
    const known = agents?.find((agent) => agent.id === id)?.name;
    if (known) return known;
    return agents ? `${id} (no longer an agent)` : id;
  };

  // A stored agent id this app no longer lists is shown as itself, labelled: the
  // alternative is a select that quietly reads "Choose an agent" while the gateway
  // is pointed at something, and that is a worse thing to be told.
  const storedAgentGone =
    account?.agentId && agents && !agents.some((agent) => agent.id === account.agentId)
      ? account.agentId
      : null;

  const tokenFields = (
    <>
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
          <span className="field-help">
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
          <span className="field-help">
            From the same app, once it is installed to the workspace.
          </span>
        ) : null}
      </label>
    </>
  );

  const identityFields = (
    <>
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
        <span className="field-help">
          {account
            ? "Change it and the chats already connected keep their own agent; new ones get this one."
            : "Every chat that finds this app gets its own conversation with that agent."}
        </span>
      </label>

      <label className="field">
        Who may use it
        <select value={dmPolicy} onChange={(event) => setDmPolicy(event.target.value as DmPolicy)}>
          <option value="open">Everyone in the workspace</option>
          <option value="allowlist">Only the member IDs I list</option>
        </select>
      </label>

      {/* The list is worth the typing only under `allowlist`, and it is the one
          field that says what `open` costs: any member of the workspace. */}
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
          <span className="field-help">
            Slack → your profile → ⋯ → Copy member ID. Anyone not listed gets a refusal, not the
            agent.
          </span>
        </label>
      ) : null}
    </>
  );

  return (
    <>
      {/* What the app is running with is what the block reports, so it is the status line above the
          groups: a sentence between the switch and the fields used to read as more prose than answer
          (Section bodies, `lettuce-ui-conventions`). */}
      {account ? (
        <p className="pane-status" role="status">
          {account.enabled ? "Running" : "Saved"} with app token{" "}
          <span className="mono">••••{account.appTokenTail ?? "?"}</span> and bot token{" "}
          <span className="mono">••••{account.botTokenTail ?? "?"}</span>, as{" "}
          {agentName(account.agentId)}
          {account.enabled
            ? ". The first gateway start with this app on installs Slack's own runtime, so that start takes about ten seconds more."
            : ", but the switch below is off — as far as this page can tell nothing is listening, and the chats stay bound for when it is on again."}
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

      <section className="pane-section">
        <p className="section-copy">
          {account
            ? "One Slack app in Socket Mode, speaking for one agent: a direct message, or a channel that mentions it, opens a conversation of its own, and the agent answers back with its MessageChannel tool."
            : "One Slack app in Socket Mode — an outbound connection, so this needs no port, no tunnel and no new sign-in route. Slack has no pairing codes: the app speaks for one agent, and a workspace member reaches it only if you allow them. Save it with both tokens and an agent, then message it: the first message opens a conversation and appears under Chats."}
        </p>
        {account ? (
          <div className="pad-x">
            <ToggleRow
              title="Slack channel"
              description="Off stops the app within ~10 seconds; the chats below are kept."
              checked={account.enabled}
              disabled={busy || !account.agentId}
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
      </section>

      <section className="pane-section">
        <p className="pane-section-title">{account ? "App settings" : "Connect a Slack app"}</p>
        <div className="pad-x">
          {account ? (
            <>
              {identityFields}
              {tokenFields}
            </>
          ) : (
            <>
              {tokenFields}
              {identityFields}
            </>
          )}

          {/* The first save waits for what the gateway itself refuses to go without: an
              agent, and both tokens. A press that could only be refused is no press. */}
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
      </section>

      {status.routes.length > 0 ? (
        <section className="pane-section">
          <p className="pane-section-title">
            Chats<span className="count">{status.routes.length}</span>
          </p>
          {/* Upstream keys a route by chat *and* thread and gives each one its own conversation, so
              one channel can hold several of these: the row is that pair, and Remove is the row's
              verb alone. A bound chat is an object with one verb, so it is the divided object row,
              not a plate. */}
          <ul className="list">
            {status.routes.map((route) => (
              <li key={`${route.chatId}|${route.threadId ?? ""}`}>
                <div className="row static">
                  <span className="grow-text">
                    <strong>
                      <span className="mono">{route.chatId}</span> · {chatKind(route.chatId)}
                      {route.threadId ? (
                        <>
                          {" · "}
                          thread <span className="mono">{route.threadId}</span>
                        </>
                      ) : null}
                      {!route.enabled ? " (disabled)" : ""}
                    </strong>
                    <div className="muted small">
                      {agentName(route.agentId)} · {conversationLabel(route)}
                    </div>
                  </span>
                  <button
                    type="button"
                    className="link danger"
                    disabled={busy}
                    onClick={() =>
                      void act(
                        () => removeChannelRoute("slack", route.chatId, route.threadId),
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
          <p className="section-copy">
            The first message is what creates a row: a direct message, or a mention in a channel the
            app is installed to.
          </p>
        </section>
      ) : account?.enabled && account.agentId ? (
        // Nothing to list is a state of its own, and the one seen first after a connect. Only while
        // an agent is bound and the switch is on — an app with neither has its own sentence above,
        // and inviting a DM to an app that would refuse it is worse than the silence this replaced.
        <section className="pane-section">
          <p className="pane-section-title">Chats</p>
          <p className="muted pad">
            No chats yet. A direct message, or a mention in a channel the app is installed to, opens
            its own conversation with {agentName(account.agentId)} and shows up here.
          </p>
        </section>
      ) : null}

      <p className="section-copy">
        This section is offered only when the <code>slack</code> compose token is on. What you save
        writes the gateway&apos;s own state files, so <code>letta channels</code> inside the gateway
        container and this screen are the same truth.
      </p>
    </>
  );
}
