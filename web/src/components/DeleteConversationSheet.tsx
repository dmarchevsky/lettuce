import { useState } from "react";
import { errorMessage } from "../lib/errors.ts";
import type { AgentsApi } from "../state/use-agents.ts";
import { Sheet } from "./Sheet.tsx";
import { toast } from "./Toast.tsx";

interface Props {
  agents: AgentsApi;
  agentName: string;
  conversation: { id: string; summary: string };
  /** Whether this conversation has a response in flight (the BFF sees one from anywhere). */
  responding: boolean;
  onClose: () => void;
  /** After the conversation is gone. */
  onDeleted?: () => void;
}

/**
 * Delete one conversation, confirmed by a sheet that says what it takes and — because it cannot
 * happen yet — what it does not. There is no delete verb in the app-server protocol and upstream
 * has refused one, so ours is recorded here and carried out when the app-server next starts; the
 * copy says so out loud rather than letting the press of a button imply the bytes are gone.
 *
 * One sheet for the phone switcher and the desktop sidebar, so the two can never ask differently,
 * and no typed confirmation: a conversation title is long, free-form and often duplicated, unlike
 * an agent's name, so echoing it proves nothing a mis-tap could not already have done — the row
 * being a deliberate ⋯ press is the safety, and this is the last look.
 *
 * The shape is the one `DeleteAgentSheet` sets: the amber line of what is lost, one quiet line of
 * what is not, and nothing else. A confirmation is read under pressure, so it says the two facts
 * that change a decision and leaves the rest to the toast.
 */
export function DeleteConversationSheet({
  agents,
  agentName,
  conversation,
  responding,
  onClose,
  onDeleted,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    try {
      await agents.deleteConversation(agents.agentId ?? "", conversation.id);
      toast(`Deleted ${conversation.summary || conversation.id}.`);
      onDeleted?.();
      onClose();
    } catch (cause) {
      // The refusal worth seeing is the 409: something started answering between opening this
      // sheet and pressing Delete. It lands here rather than in the busy line above because the
      // browser could not have known when it drew them.
      setStatus(errorMessage(cause));
      setBusy(false);
    }
  };

  return (
    <Sheet
      title="Delete conversation"
      size="compact"
      onClose={onClose}
      status={status}
      actions={
        <>
          <button type="button" className="button ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="button danger"
            disabled={busy || responding}
            onClick={() => void remove()}
          >
            {busy ? "Deleting…" : "Delete"}
          </button>
        </>
      }
    >
      <p className="warning">
        Deleting <strong>{conversation.summary || conversation.id}</strong> removes its transcript —
        every message and tool run in it. This cannot be undone.
      </p>
      {responding ? (
        <p className="muted small">
          {agentName} is still answering here, and deleting cannot stop it. Let the answer finish.
        </p>
      ) : (
        <p className="muted small">
          {agentName}'s memory and its other conversations stay as they are. The transcript leaves
          the disk the next time Lettuce restarts.
        </p>
      )}
    </Sheet>
  );
}
