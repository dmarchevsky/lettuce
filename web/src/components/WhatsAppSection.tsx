import { useCallback, useEffect, useState } from "react";
import {
  approveWhatsAppPairing,
  describeExpiry,
  fetchWhatsAppStatus,
  ignoreWhatsAppPairing,
  removeChannelRoute,
  saveWhatsAppAccount,
  type WhatsAppAccount,
  type WhatsAppPending,
  type WhatsAppStatus,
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
 * Settings → WhatsApp: one WhatsApp account, linked as a second device, speaking
 * for one agent (bff/src/channels/). Its own section, gated on the `whatsapp`
 * token alone; the pane is titled with the channel, so no group repeats it and the
 * bound chats are simply **Chats**.
 *
 * It reads differently from the two token channels because there is no token. What
 * it has instead is a device link on disk, and that shapes three things here:
 *
 * - The link line says **linked on this machine**, never "connected". The record is
 *   a file the gateway wrote when a scan succeeded; no socket backs the claim, and
 *   a phone that unlinks this device leaves the file behind (design D2).
 * - Linking happens in a terminal. The gateway prints a QR to its own log about
 *   every 20 s while unlinked, and the pane says so and names the command rather
 *   than pretending to show a QR it cannot read (design D1).
 * - Answering as the operator's own number is an act, not a dropdown value. It
 *   needs the pane's confirm row pressed in the same save, which is why the confirm
 *   travels in the body the switch goes in (design D4).
 *
 * An agent is part of every save: upstream answers every chat with "this account
 * isn't connected to an agent", so a save that could only be refused is no press.
 */

type DmPolicy = "pairing" | "allowlist" | "open";
type GroupMode = "disabled" | "mention" | "open";

/** The QR command, exactly as the operator types it on the host. */
const LINK_COMMAND = "docker compose -f docker/compose.yml logs -f channel-gateway";

/**
 * `15550100@s.whatsapp.net` reads as the number it is: the `+` a phone writes, and no
 * invented digit grouping (the space-form the mockups show is one country's habit).
 * A device suffix (`15550100:12@…`) is stripped the way upstream strips it
 * (`whatsapp/jid.ts:stripDeviceSuffix`, applied to `sock.user.id`), because the linked
 * identity can carry one and `+15550100:12` is not a number anyone recognizes. A group
 * JID is not a number, so it keeps its local part unadorned; anything without a domain
 * is left exactly as it arrived.
 */
function numberPart(jid: string): string {
  const at = jid.indexOf("@");
  if (at <= 0) return jid;
  const domain = jid.slice(at);
  const local = jid.slice(0, at).replace(/:\d+$/, "");
  return domain === "@s.whatsapp.net" ? `+${local}` : local;
}

/** The numbers as typed — any comma, space or newline separates two of them. */
function parseNumbers(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

interface PairingPick {
  agentId: string;
  conversationId: string;
}

export function WhatsAppSection({ session }: { session: SessionApi }) {
  const [status, setStatus] = useState<WhatsAppStatus | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [agentId, setAgentId] = useState("");
  const [selfChatMode, setSelfChatMode] = useState(true);
  const [dmPolicy, setDmPolicy] = useState<DmPolicy>("pairing");
  const [allowedNumbers, setAllowedNumbers] = useState("");
  const [groupMode, setGroupMode] = useState<GroupMode>("disabled");
  /** The save's consent, never a stored field: it resets with the mode it guards. */
  const [confirmSendAsMe, setConfirmSendAsMe] = useState(false);
  const [agents, setAgents] = useState<AgentSummary[] | null>(null);
  const [conversations, setConversations] = useState<Record<string, ConversationSummary[]>>({});
  const [picks, setPicks] = useState<Record<string, PairingPick>>({});

  const load = useCallback(async () => {
    try {
      const next = await fetchWhatsAppStatus();
      setStatus(next);
      setAgentId(next.account?.agentId ?? "");
      setSelfChatMode(next.account?.selfChatMode ?? true);
      setDmPolicy(next.account?.dmPolicy ?? "pairing");
      setAllowedNumbers((next.account?.allowedUsers ?? []).join(", "));
      setGroupMode(
        (next.account?.groupMode === "mention" || next.account?.groupMode === "open"
          ? next.account.groupMode
          : "disabled") as GroupMode,
      );
      setConfirmSendAsMe(false);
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

  // A bound chat reads as "Assistant · Evening log", not a conversation id, so the
  // agents its chats point at get their lists fetched for display too.
  useEffect(() => {
    for (const route of status?.routes ?? []) if (route.agentId) loadConversations(route.agentId);
  }, [status, loadConversations]);

  const act = async (action: () => Promise<unknown>, done: string | (() => string)) => {
    setBusy(true);
    try {
      await action();
      await load();
      toast(typeof done === "function" ? done() : done);
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "bad");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const account: WhatsAppAccount | null = status?.account ?? null;
  const storedNumbers = (account?.allowedUsers ?? []).join(", ");

  /**
   * One draft record: the agent, how it sends, who may talk to it and what groups
   * answer. Every field comes back from the server, so — unlike the token channels
   * — nothing here is dirty by being typed: the Save answers a draft and nothing
   * else, and with nothing changed it offers no press.
   */
  const dirty =
    agentId !== (account?.agentId ?? "") ||
    selfChatMode !== (account?.selfChatMode ?? true) ||
    dmPolicy !== (account?.dmPolicy ?? "pairing") ||
    allowedNumbers !== storedNumbers ||
    groupMode !== (account?.groupMode ?? "disabled");

  /** The mode that answers as your number only saves with its consent pressed. */
  const maySave = agentId.length > 0 && (selfChatMode || confirmSendAsMe);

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
        await saveWhatsAppAccount({
          agentId,
          selfChatMode,
          // The consent rides in the same body the mode does, because the BFF
          // refuses the pair apart: the switch cannot be flipped by a form that
          // never showed the consequence.
          ...(selfChatMode ? {} : { confirmSendAsMyNumber: true }),
          dmPolicy,
          allowedUsers: parseNumbers(allowedNumbers),
          groupMode,
        });
      },
      account
        ? "Saved — the gateway reloads with it in a few seconds."
        : "Saved — now link a device below, then message the account. If it stays silent, the gateway log says why.",
    );
  };

  const chooseAgent = (code: string, id: string) => {
    loadConversations(id);
    setPicks((current) => ({
      ...current,
      [code]: {
        agentId: id,
        conversationId: current[code]?.agentId === id ? current[code].conversationId : "",
      },
    }));
  };

  const approve = (pending: WhatsAppPending) => {
    const pick = picks[pending.code];
    if (!pick?.conversationId) return;
    void act(
      async () => {
        await approveWhatsAppPairing(pending.code, pick.agentId, pick.conversationId);
        setPicks(({ [pending.code]: _dropped, ...rest }) => rest);
      },
      // There is no bot API to thank them with, so the pane never claims the chat
      // was told: the paired number finds out by speaking.
      `Paired — ${senderLabel(pending)} can message now.`,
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

  const storedAgentGone =
    account?.agentId && agents && !agents.some((agent) => agent.id === account.agentId)
      ? account.agentId
      : null;

  const statusLine = account ? (
    <p className="pane-status" role="status">
      {account.enabled && status.linked ? "Running" : "Saved"},{" "}
      {account.selfChatMode ? "Message Yourself mode" : "sending as your own number"}, as{" "}
      {agentName(account.agentId)}
      {status.linked ? (
        <>
          . Linked on this machine as <span className="mono">{numberPart(status.meId ?? "")}</span>{" "}
          — a restart never asks you to scan again. If the phone unlinks this device, WhatsApp stops
          answering until the session file is removed on the host.
        </>
      ) : status.linkReason === "no-mount" ? (
        " — and this container cannot see the WhatsApp session directory, so there is nothing to " +
        "link yet: the compose mount named whatsapp-auth is missing."
      ) : (
        " — but no device is linked yet, so WhatsApp is silent."
      )}
    </p>
  ) : null;

  const linkedDevice = (
    <section className="pane-section">
      <p className="pane-section-title">Linked device</p>
      {!account ? (
        <p className="muted pad">
          Nothing is connected yet. Save the account first — a device can only be linked to a saved
          account.
        </p>
      ) : status.linked ? null : status.linkReason === "no-mount" ? (
        <p className="section-copy">
          This container cannot see the WhatsApp session directory, so nothing can be linked to it
          yet. On this stack that directory is the compose mount named <code>whatsapp-auth</code>;
          until it is there, scanning a QR changes nothing this pane can read.
        </p>
      ) : (
        <>
          <p className="section-copy">
            WhatsApp asks you to scan a QR code, and the gateway prints a fresh one about every 20
            seconds until it is scanned. There is nothing to press here: scan it, Reload this pane,
            and it names the number it linked. A restart never asks you to scan again.
          </p>
          <p className="muted small pad">On the machine this stack runs on:</p>
          <pre className="tool-args pad-x">{LINK_COMMAND}</pre>
          <p className="muted small pad">
            Then in WhatsApp: Settings → Linked devices → Link a device.
          </p>
        </>
      )}
      {account && !status.linked ? (
        <div className="pad-x">
          <div className="button-row">
            <button
              type="button"
              className="button ghost"
              disabled={busy}
              onClick={() => void load()}
            >
              Reload
            </button>
            <span className="muted small">
              Reload re-reads the gateway&rsquo;s own files — this pane holds no socket.
            </span>
          </div>
        </div>
      ) : null}
    </section>
  );

  const connectionFields = (
    <>
      <label className="field">
        How it sends
        <select
          value={selfChatMode ? "self" : "asme"}
          onChange={(event) => {
            const next = event.target.value === "self";
            setSelfChatMode(next);
            // The consent belongs to the act it guards: leaving the mode takes it back.
            if (!next) setConfirmSendAsMe(false);
          }}
        >
          <option value="self">Only my Message Yourself chat</option>
          <option value="asme">As my own number, in any chat</option>
        </select>
        <span className="field-help">
          In Message Yourself mode every reply lands in your own thread. The other mode answers from
          your number, in front of whoever you write to.
        </span>
      </label>

      {/* The one dangerous switch, and the press that is the screen's version of
          upstream's "I understand". It appears only while the mode is the dangerous
          one, and Save will not answer without it. */}
      {!selfChatMode ? (
        <ToggleRow
          title="Replies leave as messages I sent"
          description="Anyone I write to sees them, and anyone who can message this number can start a turn that answers this way."
          checked={confirmSendAsMe}
          disabled={busy}
          onChange={setConfirmSendAsMe}
        />
      ) : null}

      <label className="field">
        This account speaks for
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
          Every chat that finds this account gets its own conversation with that agent; until one is
          chosen, WhatsApp answers that it is not connected.
        </span>
      </label>

      <label className="field">
        Who may talk to it
        <select value={dmPolicy} onChange={(event) => setDmPolicy(event.target.value as DmPolicy)}>
          <option value="pairing">Pairing — new chats get a code you approve here</option>
          <option value="allowlist">Only the numbers I list</option>
          <option value="open">Anyone who can message this number</option>
        </select>
        <span className="field-help">
          {dmPolicy === "pairing"
            ? "Your own number is a stranger at first: the first message answers with a code to approve below."
            : dmPolicy === "allowlist"
              ? "Only the numbers listed under this get an answer; everyone else gets a refusal, not the agent."
              : "With pairing or a number list, an unknown chat gets a code to approve here instead of an answer."}
        </span>
      </label>

      {dmPolicy === "allowlist" ? (
        <label className="field">
          Numbers
          <textarea
            value={allowedNumbers}
            rows={2}
            spellCheck={false}
            placeholder="15550100, 15550199@s.whatsapp.net"
            onChange={(event) => setAllowedNumbers(event.target.value)}
          />
          <span className="field-help">
            In the form WhatsApp writes them — a number, or a full JID.
          </span>
        </label>
      ) : null}

      <label className="field">
        Groups
        <select
          value={groupMode}
          onChange={(event) => setGroupMode(event.target.value as GroupMode)}
        >
          <option value="disabled">Off</option>
          <option value="mention">Only when mentioned</option>
          <option value="open">Any group it is in</option>
        </select>
        <span className="field-help">
          Which groups, and what counts as a mention, are the gateway&rsquo;s own settings for now.
        </span>
      </label>
    </>
  );

  const saveRow = (label: string) => (
    <div className="button-row">
      <button
        type="button"
        className="button"
        disabled={busy || !maySave}
        onClick={() => void save()}
      >
        {label}
      </button>
      {!busy && dirty ? <span className="muted small">Unsaved changes</span> : null}
    </div>
  );

  /**
   * The settings group as one node, so its place in the pane can change: it comes
   * second while nobody has scanned yet (the link line is what the operator came back
   * for and the settings are what unblocks it), and last once the account runs, so
   * what is happening leads and what is configured follows.
   */
  const connectionSection = (
    <section className="pane-section">
      <p className="pane-section-title">Connection settings</p>
      <div className="pad-x">
        {connectionFields}
        {dirty ? saveRow("Save") : null}
      </div>
    </section>
  );

  const pairings =
    account && (status.pending.length > 0 || dmPolicy === "pairing") ? (
      <section className="pane-section">
        <p className="pane-section-title">
          Pending pairings
          {status.pending.length > 0 ? (
            <span className="count">{status.pending.length}</span>
          ) : null}
        </p>
        {status.pending.length === 0 ? (
          <p className="muted pad">
            Nothing is waiting. A chat that is allowed to ask gets a code here, and nothing about it
            routes until you approve it.
          </p>
        ) : (
          <div className="pad-x">
            {status.pending.map((pending) => {
              const pick = picks[pending.code];
              const known = pick ? (conversations[pick.agentId] ?? null) : null;
              const expiry = describeExpiry(pending.expiresAt);
              return (
                <div key={pending.code}>
                  <p className="small">
                    <span className="mono">{senderLabel(pending)}</span> — code{" "}
                    <span className="mono">{pending.code}</span>
                    {expiry ? `, ${expiry}` : ""}
                  </p>
                  <label className="field">
                    Bind to agent
                    <select
                      value={pick?.agentId ?? ""}
                      disabled={busy}
                      onChange={(event) => chooseAgent(pending.code, event.target.value)}
                    >
                      <option value="" disabled>
                        {agents === null
                          ? "Loading agents…"
                          : agents.length === 0
                            ? "No agents"
                            : "Choose an agent"}
                      </option>
                      {agents?.map((agent) => (
                        <option key={agent.id} value={agent.id}>
                          {agent.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    Conversation
                    <select
                      value={pick?.conversationId ?? ""}
                      disabled={busy || !pick?.agentId}
                      onChange={(event) =>
                        pick &&
                        setPicks((current) => ({
                          ...current,
                          [pending.code]: {
                            agentId: pick.agentId,
                            conversationId: event.target.value,
                          },
                        }))
                      }
                    >
                      <option value="" disabled>
                        {pick && known === null
                          ? "Loading…"
                          : known && known.length === 0
                            ? "No conversations"
                            : "Choose a conversation"}
                      </option>
                      {known?.map((conversation) => (
                        <option key={conversation.id} value={conversation.id}>
                          {conversation.summary}
                          {conversation.archived ? " (archived)" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="button-row">
                    <button
                      type="button"
                      className="button"
                      disabled={busy || !pick?.conversationId}
                      onClick={() => approve(pending)}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className="button ghost"
                      disabled={busy}
                      onClick={() =>
                        void act(
                          () => ignoreWhatsAppPairing(pending.code),
                          "Ignored — the code will not pair.",
                        )
                      }
                    >
                      Ignore
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    ) : null;

  const chats = account ? (
    <section className="pane-section">
      <p className="pane-section-title">
        Chats
        {status.routes.length > 0 ? <span className="count">{status.routes.length}</span> : null}
      </p>
      {status.routes.length > 0 ? (
        <ul className="list">
          {status.routes.map((route) => (
            <li key={`${route.chatId}|${route.threadId ?? ""}`}>
              <div className="row static">
                <span className="grow-text">
                  <strong>
                    <span className="mono">{numberPart(route.chatId)}</span>
                    {status.meId && numberPart(route.chatId) === numberPart(status.meId)
                      ? " · Message Yourself"
                      : ""}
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
                      () => removeChannelRoute("whatsapp", route.chatId, route.threadId),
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
      ) : (
        <p className="muted pad">No chats yet.</p>
      )}
      <p className="section-copy">
        The first message is what creates a row. What is on screen is a read of the gateway&rsquo;s
        own files, not a socket, so a scan or a new chat shows up on the next read of this pane.
      </p>
    </section>
  ) : null;

  return (
    <>
      {statusLine}

      <section className="pane-section">
        <p className="section-copy">
          WhatsApp links this server to your own WhatsApp account as a second device — no bot, no
          token, no port to open. It is not an official API: WhatsApp can rate-limit or block a
          linked device, so the quiet choice is to talk to the assistant in your own Message
          Yourself chat, where nothing is sent as you.
        </p>
        {account ? (
          <div className="pad-x">
            <ToggleRow
              title="WhatsApp connection"
              description="Off stops it within ~10 seconds; the chats below are kept."
              checked={account.enabled}
              disabled={busy || !account.agentId}
              onChange={(next) =>
                void act(
                  () => saveWhatsAppAccount({ enabled: next, agentId: account.agentId ?? "" }),
                  next
                    ? "On — the gateway reloads with the account."
                    : "Off — the account stops; its chats survive.",
                )
              }
            />
          </div>
        ) : null}
      </section>

      {/* With nothing saved the fields are the connect form and they come first, because
          a device can only be linked to a saved account. Once one exists the order says
          what the pane is for: an unlinked account leads with the group that says what to
          do about it, and a running one leads with its chats — and shows no "Linked
          device" group at all, because its status line already names who is linked. A
          heading over nothing is worse than no heading. */}
      {account ? (
        status.linked ? (
          <>
            {pairings}
            {chats}
            {connectionSection}
          </>
        ) : (
          <>
            {linkedDevice}
            {connectionSection}
            {pairings}
            {chats}
          </>
        )
      ) : (
        <>
          <section className="pane-section">
            <p className="pane-section-title">Connect WhatsApp</p>
            <div className="pad-x">
              {connectionFields}
              {saveRow("Save & connect")}
            </div>
          </section>
          {linkedDevice}
        </>
      )}

      <p className="section-copy">
        This section is offered only when the <code>whatsapp</code> compose token is on. What you
        save writes the gateway&apos;s own state files, so <code>letta channels</code> inside the
        gateway container and this screen are the same truth.
      </p>
    </>
  );
}

/** A sender arrives as a JID; the row says the number when the JID is one. */
function senderLabel(pending: { senderName: string | null; senderId: string }): string {
  const name = pending.senderName?.trim();
  return name && name !== pending.senderId ? name : numberPart(pending.senderId);
}
