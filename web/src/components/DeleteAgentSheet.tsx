import { useState } from "react";
import { errorMessage } from "../lib/errors.ts";
import type { AgentsApi } from "../state/use-agents.ts";
import { ConfirmSheet } from "./ConfirmSheet.tsx";
import { toast } from "./Toast.tsx";

interface Props {
  agents: AgentsApi;
  agent: { id: string; name: string };
  onClose: () => void;
  /** After the agent is gone. */
  onDeleted?: () => void;
}

/**
 * Delete an agent, confirmed by typing its name: it takes every conversation
 * with it and cannot be undone. One sheet for the switcher's ⋯ menu and
 * Agent → General, so the two can never ask differently. The typed name is the
 * one thing this sheet adds to `ConfirmSheet`'s shape, and the reason the danger
 * button can be disabled for a reason other than an in-flight delete.
 */
export function DeleteAgentSheet({ agents, agent, onClose, onDeleted }: Props) {
  const [confirmName, setConfirmName] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    try {
      await agents.deleteAgent(agent.id);
      toast(`Deleted ${agent.name}.`);
      onDeleted?.();
      onClose();
    } catch (cause) {
      setStatus(errorMessage(cause));
      setBusy(false);
    }
  };

  return (
    <ConfirmSheet
      title="Delete agent"
      onClose={onClose}
      onConfirm={remove}
      busy={busy}
      disabled={confirmName.trim() !== agent.name.trim()}
      pendingLabel="Deleting…"
      status={status}
    >
      <p className="warning small">
        Deleting <strong>{agent.name}</strong> removes the agent and all of its conversations. This
        cannot be undone.
      </p>
      <label className="field">
        Type the agent name to confirm
        <input
          value={confirmName}
          placeholder={agent.name}
          autoComplete="off"
          onChange={(event) => setConfirmName(event.target.value)}
        />
      </label>
    </ConfirmSheet>
  );
}
