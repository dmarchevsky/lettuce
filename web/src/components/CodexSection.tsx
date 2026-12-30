import { useCallback, useEffect, useState } from "react";
import type { ChatGptLogin } from "../lib/chatgpt.ts";
import {
  type CodexAuthMode,
  type CodexSettings,
  type CodexSettingsUpdate,
  fetchCodexSettings,
  REASONING_EFFORTS,
  type ReasoningEffort,
  saveCodexSettings,
} from "../lib/codex.ts";
import { SAVED_NEXT_WORKER } from "../lib/save-result.ts";
import { ChatGptSignIn } from "./ChatGptSignIn.tsx";
import { ToggleRow } from "./MenuRow.tsx";
import { toast } from "./Toast.tsx";

interface Draft {
  enabled: boolean;
  mode: CodexAuthMode;
  baseUrl: string;
  model: string;
  subscriptionModel: string;
  reasoningEffort: ReasoningEffort | "";
  contextWindow: string;
  streamIdleTimeoutSeconds: string;
  /** Typed only; the stored key is never sent back. */
  apiKey: string;
  clearApiKey: boolean;
}

/** The number field's text form, so `draftOf` and `isDirty` start from one rule. */
function intText(value: number | null): string {
  return value ? String(value) : "";
}

/**
 * What the endpoint field starts from: the stored URL, or the endpoint this
 * machine offers when nothing is stored yet. The suggestion is part of the
 * baseline, not an edit — a fresh install must not read as unsaved work.
 */
function storedBaseUrl(settings: CodexSettings, suggestedBaseUrl: string | null): string {
  return settings.baseUrl || suggestedBaseUrl || "";
}

function draftOf(settings: CodexSettings, suggestedBaseUrl: string | null): Draft {
  return {
    enabled: settings.enabled,
    mode: settings.mode,
    baseUrl: storedBaseUrl(settings, suggestedBaseUrl),
    model: settings.model,
    subscriptionModel: settings.subscriptionModel,
    reasoningEffort: settings.reasoningEffort ?? "",
    contextWindow: intText(settings.contextWindow),
    streamIdleTimeoutSeconds: intText(settings.streamIdleTimeoutSeconds),
    apiKey: "",
    clearApiKey: false,
  };
}

/**
 * Whether the draft differs from what is stored — Save is dead until it does,
 * the `PiSection` shape: one record, one Save, so an endpoint typed but a model
 * left wrong is one half-configured worker we refuse to write. It mirrors what
 * `save` sends: a value typed for the mode that is then switched away from is
 * neither asked about nor saved.
 */
function isDirty(draft: Draft, settings: CodexSettings, suggestedBaseUrl: string | null): boolean {
  if (
    draft.enabled !== settings.enabled ||
    draft.mode !== settings.mode ||
    draft.reasoningEffort !== (settings.reasoningEffort ?? "")
  ) {
    return true;
  }
  if (draft.mode === "subscription") {
    return draft.subscriptionModel.trim() !== settings.subscriptionModel;
  }
  return (
    draft.baseUrl.trim() !== storedBaseUrl(settings, suggestedBaseUrl) ||
    draft.model.trim() !== settings.model ||
    draft.apiKey.trim() !== "" ||
    draft.clearApiKey ||
    draft.contextWindow.trim() !== intText(settings.contextWindow) ||
    draft.streamIdleTimeoutSeconds.trim() !== intText(settings.streamIdleTimeoutSeconds)
  );
}

/** What saving does to workers that already exist, when it does more than start the next one differently. */
function switchNote(draft: Draft, settings: CodexSettings): string | null {
  const leaving = draft.mode !== settings.mode;
  if (settings.mode === "subscription") {
    const stops = settings.enabled && (leaving || !draft.enabled);
    return (
      [
        stops ? "Saving stops workers that are running on the subscription." : null,
        leaving ? "Its earlier workers can be continued only after you switch back." : null,
      ]
        .filter(Boolean)
        .join(" ") || null
    );
  }
  return leaving && settings.contextWindow !== null
    ? "Earlier workers can still be continued on the endpoint, but without your context window setting: a long one may no longer fit the model."
    : null;
}

function optionalInt(value: string): number | null {
  const trimmed = value.trim();
  return trimmed ? Number(trimmed) : null;
}

/**
 * Settings → Codex: what Codex subagent workers run on — the user's ChatGPT plan
 * or an endpoint and model — and the switch that allows them at all. Saved server-side into
 * Codex's own config (see bff/src/codex/settings.ts); applies to the next
 * worker started, no restart needed.
 */
export function CodexSection() {
  const [settings, setSettings] = useState<CodexSettings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  /** Kept alongside `settings` because it is part of the baseline `isDirty` compares to. */
  const [suggestedBaseUrl, setSuggestedBaseUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** The ChatGPT plan provider runs on the same sign-in, and agents can read what it uses. */
  const [planIsProvider, setPlanIsProvider] = useState(false);
  const onLogin = useCallback(
    (login: ChatGptLogin) => setPlanIsProvider(login.usedBy.mainModel),
    [],
  );

  const load = useCallback(async () => {
    try {
      const loaded = await fetchCodexSettings();
      setSettings(loaded.settings);
      setSuggestedBaseUrl(loaded.suggestedBaseUrl);
      setDraft(draftOf(loaded.settings, loaded.suggestedBaseUrl));
      setStatus(null);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (!draft) return;
    const update: CodexSettingsUpdate = {
      enabled: draft.enabled,
      mode: draft.mode,
      reasoningEffort: draft.reasoningEffort || null,
    };
    if (draft.mode === "subscription") {
      update.subscriptionModel = draft.subscriptionModel;
    } else {
      update.baseUrl = draft.baseUrl;
      update.model = draft.model;
      update.contextWindow = optionalInt(draft.contextWindow);
      update.streamIdleTimeoutSeconds = optionalInt(draft.streamIdleTimeoutSeconds);
      if (draft.clearApiKey) update.apiKey = "";
      else if (draft.apiKey.trim()) update.apiKey = draft.apiKey.trim();
    }
    setSaving(true);
    try {
      const saved = await saveCodexSettings(update);
      setSettings(saved);
      // An endpoint save settles the address; a subscription save did not touch it.
      const suggestion = draft.mode === "endpoint" ? null : suggestedBaseUrl;
      setSuggestedBaseUrl(suggestion);
      setDraft(draftOf(saved, suggestion));
      toast(SAVED_NEXT_WORKER);
    } catch (error) {
      toast(
        `Could not save the Codex worker settings: ${error instanceof Error ? error.message : String(error)}`,
        "bad",
      );
    } finally {
      setSaving(false);
    }
  };

  if (!draft || !settings) {
    return (
      <>
        {status ? (
          <p className="warning small" role="alert">
            <span>{status}</span>
          </p>
        ) : (
          <p className="muted pad">Loading…</p>
        )}
        <div className="pad-x">
          <button type="button" className="button ghost" onClick={() => void load()}>
            Refresh
          </button>
        </div>
      </>
    );
  }

  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const dirty = isDirty(draft, settings, suggestedBaseUrl);
  const note = switchNote(draft, settings);
  const onEndpoint = draft.mode === "endpoint";

  return (
    <>
      <section className="pane-section">
        <p className="pane-section-title">Worker</p>
        <p className="section-copy">
          Agents can hand coding work to a Codex worker (subagent type <code>codex</code>). It runs
          in the agent&apos;s workspace inside the app-server container, with the same access as the
          agent&apos;s own shell.
        </p>
        <div className="pad-x">
          <ToggleRow
            title="Allow Codex workers"
            checked={draft.enabled}
            onChange={(enabled) => set({ enabled })}
          />
        </div>
      </section>

      <section className="pane-section">
        <p className="pane-section-title">Where it runs</p>
        <p className="section-copy">
          {onEndpoint
            ? "It runs on your ChatGPT plan, or on any endpoint that serves the OpenAI Responses API."
            : "It runs on your ChatGPT plan and counts against its usage limits, shared with your own ChatGPT and Codex use. The sign-in stays on the server, where agents cannot read it, but any agent shell can send requests through it while workers are allowed."}
          {!onEndpoint && planIsProvider
            ? " The ChatGPT plan under Providers & models does give agents an access token they can read."
            : null}
        </p>
        <div className="pad-x">
          <label className="field">
            Run on
            <select
              value={draft.mode}
              onChange={(event) => set({ mode: event.target.value as CodexAuthMode })}
            >
              <option value="subscription">ChatGPT subscription</option>
              <option value="endpoint">OpenAI-compatible endpoint</option>
            </select>
          </label>
          {onEndpoint ? null : <ChatGptSignIn place="codex" onLogin={onLogin} />}
        </div>
      </section>

      {onEndpoint ? (
        <section className="pane-section">
          <p className="pane-section-title">Endpoint</p>
          <div className="pad-x">
            <label className="field">
              Endpoint URL
              <input
                value={draft.baseUrl}
                placeholder="http://host:8080/v1"
                autoComplete="off"
                onChange={(event) => set({ baseUrl: event.target.value })}
              />
            </label>

            <label className="field">
              Model
              <input
                value={draft.model}
                placeholder="Model id as the endpoint names it"
                autoComplete="off"
                onChange={(event) => set({ model: event.target.value })}
              />
            </label>

            <label className="field">
              API key
              <input
                type="password"
                value={draft.apiKey}
                disabled={draft.clearApiKey}
                placeholder={settings.hasApiKey ? "Saved — type to replace" : "None (optional)"}
                autoComplete="off"
                onChange={(event) => set({ apiKey: event.target.value })}
              />
            </label>
            {settings.hasApiKey ? (
              <ToggleRow
                title="Remove the saved key"
                checked={draft.clearApiKey}
                onChange={(clearApiKey) => set({ clearApiKey, apiKey: "" })}
              />
            ) : null}
          </div>
        </section>
      ) : null}

      <section className="pane-section">
        <p className="pane-section-title">Model behaviour</p>
        <div className="pad-x">
          {onEndpoint ? null : (
            <label className="field">
              Model
              <input
                value={draft.subscriptionModel}
                placeholder="Codex's default"
                autoComplete="off"
                onChange={(event) => set({ subscriptionModel: event.target.value })}
              />
              <span className="field-help">
                Optional: the full id of a model your plan includes, such as gpt-6-luna.
              </span>
            </label>
          )}

          <label className="field">
            Reasoning effort
            <select
              value={draft.reasoningEffort}
              onChange={(event) =>
                set({ reasoningEffort: event.target.value as Draft["reasoningEffort"] })
              }
            >
              <option value="">Model default</option>
              {REASONING_EFFORTS.map((effort) => (
                <option key={effort} value={effort}>
                  {effort}
                </option>
              ))}
            </select>
          </label>

          {onEndpoint ? (
            <>
              <label className="field">
                Context window (tokens)
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={draft.contextWindow}
                  placeholder="Codex's guess"
                  onChange={(event) => set({ contextWindow: event.target.value })}
                />
                <span className="field-help">
                  Set it for a local model: Codex knows only OpenAI&apos;s, and falls back to a
                  guess.
                </span>
              </label>

              <label className="field">
                Stream idle timeout (seconds)
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={draft.streamIdleTimeoutSeconds}
                  placeholder="300"
                  onChange={(event) => set({ streamIdleTimeoutSeconds: event.target.value })}
                />
                <span className="field-help">
                  How long Codex waits for the next token. Raise it if long prompts are slow to
                  start.
                </span>
              </label>
            </>
          ) : null}

          {/* The whole row is the draft's: nothing differs, so there is nothing to
              offer — a Save that would write what is already stored is a button
              whose press means nothing. */}
          {note ? (
            <p className="pane-status" role="status">
              {note}
            </p>
          ) : null}
          {dirty ? (
            <div className="button-row">
              <button
                type="button"
                className="button"
                disabled={saving}
                onClick={() => void save()}
              >
                {saving ? "Saving…" : "Save"}
              </button>
              {!saving ? <span className="muted small">Unsaved changes</span> : null}
            </div>
          ) : null}
        </div>
      </section>
    </>
  );
}
