import { useState } from "react";
import type { CopyGaps } from "../lib/agent-flags.ts";
import { errorMessage } from "../lib/errors.ts";
import {
  AGENT_PRESETS,
  type AgentDraft,
  type AgentPreset,
  type AgentsApi,
  agentPresetDescription,
} from "../state/use-agents.ts";
import { type ModelsApi, useModels } from "../state/use-models.ts";
import type { SessionApi } from "../state/use-session.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { AvatarSheet } from "./AvatarSheet.tsx";
import { Icon } from "./Icon.tsx";
import { ModelChoices, useModelStatus } from "./ModelPicker.tsx";
import { Sheet } from "./Sheet.tsx";
import { toast } from "./Toast.tsx";

interface Props {
  session: SessionApi;
  agents: AgentsApi;
  onClose: () => void;
}

/**
 * Where a new agent's memory comes from. The two kinds share one `<select>`, so its values
 * carry the kind: an agent may well be named (or, in principle, identified) like a preset.
 */
type Start = { kind: "preset"; preset: AgentPreset } | { kind: "agent"; id: string };

function readStart(value: string): Start {
  const [kind, rest] = [value.slice(0, value.indexOf(":")), value.slice(value.indexOf(":") + 1)];
  return kind === "agent" ? { kind, id: rest } : { kind: "preset", preset: rest as AgentPreset };
}

/** The toast's words for what a copy left out: short, so a long list is a name and a count. */
export function copyGaps({ notCopied, notExecutable, sameReflection }: CopyGaps): string[] {
  const named = ([first, ...rest]: string[]) =>
    rest.length > 0 ? `${first} and ${rest.length} more` : first;
  return [
    ...(notCopied.length > 0
      ? [`${named(notCopied)} ${notCopied.length > 1 ? "were" : "was"} not copied`]
      : []),
    ...(notExecutable.length > 0 ? [`${named(notExecutable)} lost the executable flag`] : []),
    ...(sameReflection ? [] : ["its Reflection settings were not copied"]),
  ];
}

const EMPTY: AgentDraft = { name: "", system: "", modelHandle: null, avatar: {} };

/**
 * New agent. Editing an existing one is the Agent tab's General section
 * (`AgentGeneralSection`), next to the agent's other settings.
 *
 * The face is offered here too, because an agent being named deserves its face when
 * it is made — but there is no agent to write it to yet, so it is staged in the
 * draft the way the name is and applied by `createAgent` once the id exists.
 */
export function AgentEditor({ session, agents, onClose }: Props) {
  const models = useModels(session);
  const [draft, setDraft] = useState<AgentDraft>(EMPTY);
  const [startValue, setStartValue] = useState("preset:memo");
  const [choosingAvatar, setChoosingAvatar] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A copy can take a while and opens the new agent when it is done, so the dialog stays with
  // it: closed, it would hide a failure and later pull the operator out of another chat.
  const [copying, setCopying] = useState(false);

  // The preview has no id to hash a colour from yet, so it is seeded from the name;
  // the sheet's note says which part of it is a promise and which is a guess.
  const seed = draft.name.trim() || "new-agent";
  const avatar = draft.avatar ?? {};

  const start = readStart(startValue);
  // Archived agents are hidden from every list until asked for, and this is one.
  const copyable = agents.agents.filter((agent) => !agents.archivedAgents.has(agent.id));
  const sourceName =
    start.kind === "agent"
      ? (agents.agents.find((agent) => agent.id === start.id)?.name ?? start.id)
      : null;

  const create = async () => {
    setBusy(true);
    setCopying(start.kind === "agent");
    setStatus(null);
    try {
      let faceFailed: boolean;
      let gaps: string[] = [];
      if (start.kind === "agent") {
        const copy = await agents.cloneAgent(start.id, draft);
        faceFailed = copy.faceFailed;
        gaps = copyGaps(copy);
      } else {
        ({ faceFailed } = await agents.createAgent(start.preset, draft));
      }
      // `warn` is the kind that means "it happened, and one part of it did not":
      // the agent exists either way, so saying only "Created" would be a lie about
      // the face, and saying "failed" would be a lie about the agent.
      const name = draft.name.trim();
      const missing = [...(faceFailed ? ["its face was not applied"] : []), ...gaps];
      toast(
        missing.length > 0 ? `Created ${name} — but ${missing.join("; ")}.` : `Created ${name}.`,
        missing.length > 0 ? "warn" : "ok",
      );
      onClose();
    } catch (cause) {
      setStatus(errorMessage(cause));
      setBusy(false);
      setCopying(false);
    }
  };

  return (
    <Sheet
      title="New agent"
      onClose={copying ? () => undefined : onClose}
      status={status}
      actions={
        <>
          <button type="button" className="button ghost" disabled={copying} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="button"
            disabled={busy || !draft.name.trim()}
            onClick={() => void create()}
          >
            {busy ? "Creating…" : "Create"}
          </button>
        </>
      }
    >
      <label className="field">
        Name
        <input
          value={draft.name}
          placeholder="my-assistant"
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        />
      </label>

      <label className="field">
        Start from
        <select value={startValue} onChange={(event) => setStartValue(event.target.value)}>
          <optgroup label="Presets">
            {AGENT_PRESETS.map((name) => (
              <option key={name} value={`preset:${name}`}>
                {name}
              </option>
            ))}
          </optgroup>
          {copyable.length > 0 ? (
            <optgroup label="Copy an agent">
              {copyable.map((agent) => (
                <option key={agent.id} value={`agent:${agent.id}`}>
                  {agent.name}
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
        <span className="small">
          {start.kind === "agent"
            ? `Copies ${sourceName}'s memory and settings, not its conversations or files.`
            : agentPresetDescription(start.preset)}
        </span>
      </label>

      <ModelField
        models={models}
        value={draft.modelHandle}
        emptyLabel={sourceName === null ? "Preset default" : `Same as ${sourceName}`}
        onChange={(modelHandle) => setDraft({ ...draft, modelHandle })}
      />

      <div className="field">
        Avatar
        <div className="avatar-row">
          <AgentAvatar
            agentId={seed}
            name={seed}
            pref={avatar}
            className="agent-avatar avatar-preview"
          />
          <button
            type="button"
            className="button ghost compact"
            onClick={() => setChoosingAvatar(true)}
          >
            Choose…
          </button>
        </div>
        <span className="small">Optional — the same sheet an agent's own tab opens.</span>
      </div>

      {/* A sheet over a sheet: `Sheet` gives Back and Escape to the innermost one,
          so closing the picker leaves this draft exactly as it was. */}
      {choosingAvatar ? (
        <AvatarSheet
          agentId={seed}
          name={seed}
          pref={avatar}
          onPick={(next) => setDraft((current) => ({ ...current, avatar: next }))}
          onClose={() => setChoosingAvatar(false)}
          note="Applied as soon as the agent is created. Pick no colour and it gets the one its new id hashes to."
        />
      ) : null}
    </Sheet>
  );
}

/**
 * The agent's model: a field that opens the conversation's model sheet.
 *
 * Two idioms for the same choice is what this replaced — a native select here, a
 * grouped sheet there — and only one of them said which endpoint serves what.
 * Picking here **stages**: an agent's model is saved with everything else on its
 * tab, so the sheet sets the draft and `Save` commits, exactly as the name and
 * the system prompt do.
 */
export function ModelField({
  models,
  value,
  emptyLabel,
  hint,
  onChange,
}: {
  models: ModelsApi;
  value: string | null;
  emptyLabel: string;
  /** Shown under the field when the pick is staged rather than applied. */
  hint?: string | null;
  onChange: (handle: string | null) => void;
}) {
  const [picking, setPicking] = useState(false);
  // Same question the conversation's sheet asks, answered by the same route: an agent
  // whose model is gone is the case the default exists for, and the field is where it
  // is seen. Staged or stored, the handle either resolves or it does not.
  const status = useModelStatus(value);
  const known = models.models.find((model) => model.handle === value);
  // A handle the endpoint stopped serving shows as itself — the sheet keeps it
  // selectable so saving the name cannot silently move the agent.
  const shown = value === null ? emptyLabel : (known?.label ?? value);
  return (
    <div className="field">
      Model
      <button
        type="button"
        className="field-trigger"
        // The field used to be a `<label>` around a `<select>`, which named the
        // control for free. A button needs its name said out loud, or a screen
        // reader announces a model name with nothing to say what it belongs to.
        aria-label={`Model: ${shown}`}
        disabled={models.loading}
        onClick={() => setPicking(true)}
      >
        <span className={`trigger-value${value === null ? " muted" : ""}`}>{shown}</span>
      </button>
      {hint ? <span className="small">{hint}</span> : null}
      {picking ? (
        <Sheet
          title="Model"
          status={models.error}
          onClose={() => setPicking(false)}
          headerAction={
            <button
              type="button"
              className="sheet-head-icon"
              disabled={models.loading}
              onClick={() => void models.refresh()}
              aria-label="Refresh the model list"
              title="Refresh"
            >
              <Icon name="refresh" />
            </button>
          }
        >
          <ModelChoices
            models={models}
            currentHandle={value}
            gone={status.gone}
            defaultHandle={status.defaultHandle}
            emptyLabel={emptyLabel}
            onPick={(handle) => {
              onChange(handle);
              setPicking(false);
            }}
          />
        </Sheet>
      ) : null}
    </div>
  );
}
