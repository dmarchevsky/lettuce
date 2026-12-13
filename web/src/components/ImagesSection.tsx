import { useCallback, useEffect, useState } from "react";
import {
  describeImagesStatus,
  fetchImageModels,
  fetchImagesSettings,
  fetchImagesStatus,
  type ImageGenerationDefaults,
  type ImagesModelsSummary,
  type ImagesServerApi,
  type ImagesSettings,
  type ImagesSettingsUpdate,
  type ImagesStatus,
  type ImagesTestResult,
  saveImagesSettings,
  testImageDraw,
} from "../lib/images.ts";
import { SAVED_NO_AGENT } from "../lib/save-result.ts";
import { ImageLightbox } from "./ImageLightbox.tsx";
import { ToggleRow } from "./MenuRow.tsx";
import { toast } from "./Toast.tsx";

/** What the form holds while it is being edited; the key is typed, never read. */
interface Draft {
  enabled: boolean;
  api: ImagesServerApi;
  baseUrl: string;
  model: string;
  size: string;
  previewSize: string;
  /** Numbers stay strings in the form; blank means "the server's own default". */
  steps: string;
  cfg: string;
  sampler: string;
  scheduler: string;
  /** Seconds, as typed; the save converts to ms. */
  timeoutSec: string;
  /** Write-only: a blank keeps the stored key, `clearApiKey` removes it. */
  apiKey: string;
  clearApiKey: boolean;
}

function defaultsToDraft(
  defaults: ImageGenerationDefaults,
): Pick<Draft, "steps" | "cfg" | "sampler" | "scheduler"> {
  return {
    steps: defaults.steps === null ? "" : String(defaults.steps),
    cfg: defaults.cfg === null ? "" : String(defaults.cfg),
    sampler: defaults.sampler ?? "",
    scheduler: defaults.scheduler ?? "",
  };
}

function draftOf(settings: ImagesSettings): Draft {
  return {
    enabled: settings.enabled,
    api: settings.api,
    baseUrl: settings.baseUrl,
    model: settings.model ?? "",
    size: settings.size ?? "",
    previewSize: settings.previewSize ?? "",
    timeoutSec: String(Math.round(settings.timeoutMs / 1000)),
    ...defaultsToDraft(settings.defaults),
    apiKey: "",
    clearApiKey: false,
  };
}

/** A numeric form field: blank is null, anything unparseable goes to the server as typed. */
function numberOrNull(value: string): number | string | null {
  const text = value.trim();
  if (!text) return null;
  const num = Number(text);
  return Number.isFinite(num) ? num : text;
}

function isDirty(draft: Draft, settings: ImagesSettings): boolean {
  const stored = defaultsToDraft(settings.defaults);
  return (
    draft.enabled !== settings.enabled ||
    draft.api !== settings.api ||
    draft.baseUrl.trim() !== settings.baseUrl ||
    draft.model.trim() !== (settings.model ?? "") ||
    draft.size.trim() !== (settings.size ?? "") ||
    draft.previewSize.trim() !== (settings.previewSize ?? "") ||
    draft.timeoutSec.trim() !== String(Math.round(settings.timeoutMs / 1000)) ||
    draft.steps.trim() !== stored.steps ||
    draft.cfg.trim() !== stored.cfg ||
    draft.sampler !== stored.sampler ||
    draft.scheduler !== stored.scheduler ||
    draft.apiKey.trim() !== "" ||
    draft.clearApiKey
  );
}

/** The one-line hint under the Models card: what this host accepts and defaults to. */
function modelHints(summary: ImagesModelsSummary): string {
  const bits: string[] = [];
  if (summary.samplers.length > 0) bits.push(`Samplers: ${summary.samplers.join(", ")}`);
  if (summary.limits.maxWidth && summary.limits.maxHeight) {
    bits.push(`up to ${summary.limits.maxWidth}x${summary.limits.maxHeight}`);
  }
  if (summary.defaults) {
    const d: string[] = [];
    if (summary.defaults.steps !== null) d.push(`steps ${summary.defaults.steps}`);
    if (summary.defaults.cfg !== null) d.push(`CFG ${summary.defaults.cfg}`);
    if (summary.defaults.sampler) d.push(summary.defaults.sampler);
    if (d.length > 0) bits.push(`server defaults: ${d.join(", ")}`);
  }
  bits.push("fields left blank use the server's own defaults");
  return bits.join(" · ");
}

/**
 * Settings → Image generation: the endpoint every agent's `generate_image` tool
 * draws through (bff/src/images/). The tool is installed as a letta-code mod the
 * BFF writes, so a save applies at once (or as soon as an agent exists). The
 * endpoint is either OpenAI-compatible or a stable-diffusion.cpp server; on the
 * sd.cpp kind this pane also shows what the host hosts (Models card), lets the
 * operator set per-host generation defaults, and previews at a smaller size.
 */
export function ImagesSection() {
  const [settings, setSettings] = useState<ImagesSettings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [status, setStatus] = useState<ImagesStatus | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [test, setTest] = useState<ImagesTestResult | null>(null);
  const [zoom, setZoom] = useState(false);
  const [busy, setBusy] = useState<"save" | "draw" | null>(null);
  const [models, setModels] = useState<ImagesModelsSummary | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelsBusy, setModelsBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const loaded = await fetchImagesSettings();
      setSettings(loaded);
      setDraft(draftOf(loaded));
      setMessage(null);
      return loaded;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      return null;
    }
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await fetchImagesStatus());
    } catch (error) {
      // Status needs a connected app-server; the settings above still render.
      setStatus(null);
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const refreshModels = useCallback(async (baseUrl: string) => {
    if (!baseUrl.trim()) return;
    setModelsBusy(true);
    setModelsError(null);
    try {
      const result = await fetchImageModels();
      setModels(result.summary);
    } catch (error) {
      setModels(null);
      setModelsError(error instanceof Error ? error.message : String(error));
    } finally {
      setModelsBusy(false);
    }
  }, []);

  useEffect(() => {
    void load().then((loaded) => {
      if (loaded?.api === "sd-cpp" && loaded.baseUrl) void refreshModels(loaded.baseUrl);
    });
    void loadStatus();
  }, [load, loadStatus, refreshModels]);

  const save = async () => {
    if (!draft) return;
    const update: ImagesSettingsUpdate = {
      enabled: draft.enabled,
      api: draft.api,
      baseUrl: draft.baseUrl,
      model: draft.model,
      size: draft.size,
      previewSize: draft.previewSize.trim() || null,
      defaults: {
        steps: numberOrNull(draft.steps),
        cfg: numberOrNull(draft.cfg),
        sampler: draft.sampler.trim() || null,
        scheduler: draft.scheduler.trim() || null,
      },
    };
    // An unparseable value is sent as typed so the BFF's own bound message
    // reaches the form, same policy as steps/cfg.
    const secs = Number(draft.timeoutSec.trim());
    if (draft.timeoutSec.trim() && Math.round(secs * 1000) !== (settings?.timeoutMs ?? 0)) {
      update.timeoutMs = Number.isFinite(secs) ? Math.round(secs * 1000) : draft.timeoutSec.trim();
    }
    if (draft.clearApiKey) update.clearApiKey = true;
    else if (draft.apiKey.trim()) update.apiKey = draft.apiKey.trim();
    setBusy("save");
    try {
      const saved = await saveImagesSettings(update);
      setSettings(saved.settings);
      setDraft(draftOf(saved.settings));
      toast(saved.pending ? SAVED_NO_AGENT : "Saved — generate_image is set for every agent");
      setMessage(null);
      await loadStatus();
      if (saved.settings.api === "sd-cpp" && saved.settings.baseUrl) {
        void refreshModels(saved.settings.baseUrl);
      }
    } catch (error) {
      toast(
        `Could not save the image endpoint: ${error instanceof Error ? error.message : String(error)}`,
        "bad",
      );
    } finally {
      setBusy(null);
    }
  };

  const draw = async () => {
    setBusy("draw");
    setTest(null);
    try {
      setTest(await testImageDraw(prompt.trim()));
    } catch (error) {
      setTest({ ok: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  if (!draft || !settings) {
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
            Refresh
          </button>
        </div>
      </>
    );
  }

  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const dirty = isDirty(draft, settings);
  const isSd = draft.api === "sd-cpp";
  const line = status ? describeImagesStatus(status, test) : null;
  const picture = test?.ok ? test.dataUrl : undefined;
  const samplerOptions = Array.from(
    new Set([draft.sampler, ...(models?.samplers ?? [])].filter((name) => name !== "")),
  );
  const schedulerOptions = Array.from(
    new Set([draft.scheduler, ...(models?.schedulers ?? [])].filter((name) => name !== "")),
  );

  return (
    <>
      {/* One line about the tool's state, above the groups like every other
          section's report, plus the mod's own load errors in the same warning
          slot: "not installed yet" and "it refused to load" are the two ends of
          one fact, and two banners stacked read as one long panic. */}
      {line ? (
        <p className="pane-status" role="status">
          {line}
        </p>
      ) : null}
      {status && (!status.modInstalled || status.modErrors.length > 0) ? (
        <p className="warning small" role="alert">
          {!status.modInstalled
            ? "The tool is not installed in the app-server yet — it is written on the BFF's next connection to it."
            : `Loading the tool failed: ${status.modErrors.join("; ")}`}
        </p>
      ) : null}
      {message && settings ? (
        <p className="warning small" role="alert">
          <span>{message}</span>
        </p>
      ) : null}

      <section className="pane-section">
        <p className="pane-section-title">Endpoint</p>
        <p className="section-copy">
          Gives every agent the <code>generate_image</code> tool, in chats, crons and Telegram
          alike; subagents do not get it. Draw with any OpenAI-compatible image server or a
          stable-diffusion.cpp server.
        </p>
        <div className="pad-x">
          <ToggleRow
            title="Native image generation"
            description="generate_image, for every agent"
            checked={draft.enabled}
            disabled={busy !== null}
            onChange={(enabled) => set({ enabled })}
          />

          <label className="field">
            Server type
            <select
              value={draft.api}
              onChange={(event) => set({ api: event.target.value as ImagesServerApi })}
            >
              <option value="openai">
                OpenAI-compatible (POST &lt;url&gt;/images/generations)
              </option>
              <option value="sd-cpp">stable-diffusion.cpp server</option>
            </select>
            <span className="field-help">
              Decides how draws are requested and what the endpoint must speak.
            </span>
          </label>

          <label className="field">
            Endpoint URL
            <input
              value={draft.baseUrl}
              placeholder={isSd ? "http://192.0.2.10:1234" : "http://192.0.2.10:8731/v1"}
              autoComplete="off"
              onChange={(event) => set({ baseUrl: event.target.value })}
            />
            <span className="field-help">
              {isSd
                ? "The server’s address — its model catalog, samplers and generation API are used automatically."
                : "The image server’s API root."}
            </span>
          </label>

          {/* stable-diffusion.cpp servers have no auth; asking for a key here only
              teaches operators to paste nonsense into it. */}
          {!isSd ? (
            <>
              <label className="field">
                API key
                <input
                  type="password"
                  value={draft.apiKey}
                  disabled={draft.clearApiKey}
                  placeholder={settings.hasKey ? "Saved — leave blank to keep" : "None (optional)"}
                  autoComplete="new-password"
                  onChange={(event) => set({ apiKey: event.target.value })}
                />
                <span className="field-help">
                  Sent as a bearer token.
                  {settings.hasKey
                    ? " Saved — type to replace, or clear it below to remove."
                    : " Only servers that ask for one."}
                </span>
              </label>
              {settings.hasKey ? (
                <ToggleRow
                  title="Remove the saved key"
                  checked={draft.clearApiKey}
                  onChange={(clearApiKey) => set({ clearApiKey, apiKey: "" })}
                />
              ) : null}
            </>
          ) : null}
        </div>
      </section>

      {isSd ? (
        <section className="pane-section">
          <p className="pane-section-title">
            Models on this host
            {models ? <span className="count">{models.models.length}</span> : null}
          </p>
          <p className="section-copy">
            Its models, samplers and defaults are read from the host below.
          </p>
          <div className="pad-x">
            {settings.hasKey ? (
              <p className="section-copy">
                A saved API key stays stored for the OpenAI-compatible endpoint; it is never sent to
                a stable-diffusion.cpp server.
              </p>
            ) : null}
            {/* At most one reported line here: while the endpoint is a typed-but-unsaved
                one, the line the group has is the one about the saved host. */}
            {!draft.baseUrl.trim() && draft.baseUrl.trim() === settings.baseUrl ? (
              <p className="pane-status" role="status">
                Set the endpoint URL first — there is nothing to ask.
              </p>
            ) : null}
            {draft.baseUrl.trim() &&
            draft.baseUrl.trim() === settings.baseUrl &&
            models === null &&
            !modelsError ? (
              <p className="pane-status" role="status">
                {modelsBusy ? "Asking the host…" : "No list yet."}
              </p>
            ) : null}
            {modelsError ? (
              <p className="warning small" role="alert">
                <span>{modelsError}</span>
              </p>
            ) : null}
            {models ? (
              <>
                {models.models.length > 0 ? (
                  <ul className="menu-list">
                    {models.models.map((model) => (
                      <li key={model.id}>
                        <button
                          type="button"
                          className="menu-row"
                          aria-current={draft.model === model.id ? "true" : undefined}
                          onClick={() => set({ model: model.id })}
                        >
                          <span className="menu-row-text">
                            <span className="menu-row-title">{model.label}</span>
                            <span className="menu-row-desc">recipe {model.id}</span>
                          </span>
                          {model.current ? (
                            <span className="pill ok">current</span>
                          ) : draft.model === model.id ? (
                            <span className="pill ok">default</span>
                          ) : (
                            <span className="pill">set default</span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {models.error ? (
                  <p className="warning small" role="alert">
                    <span>{models.error}</span>
                  </p>
                ) : null}
                {/* One reported line per group: while the endpoint is still a typed-but-unsaved
                    one, the line the group has already is the one about the saved host. */}
                {draft.baseUrl.trim() === settings.baseUrl ? (
                  <p className="pane-status" role="status">
                    {modelHints(models)}
                  </p>
                ) : null}
              </>
            ) : null}
            <div className="button-row">
              <button
                type="button"
                className="button ghost"
                disabled={
                  modelsBusy || !draft.baseUrl.trim() || draft.baseUrl.trim() !== settings.baseUrl
                }
                onClick={() => void refreshModels(draft.baseUrl)}
              >
                {modelsBusy ? "Asking…" : "Refresh models"}
              </button>
            </div>
            {draft.baseUrl.trim() !== settings.baseUrl ? (
              <p className="pane-status" role="status">
                Save the new endpoint first — the list always comes from the saved host, and it
                reloads on Save.
              </p>
            ) : null}
          </div>
        </section>
      ) : null}

      <section className="pane-section">
        <p className="pane-section-title">Generation defaults</p>
        <div className="pad-x">
          {isSd ? (
            <>
              <label className="field">
                Default model (recipe)
                <input
                  value={draft.model}
                  placeholder="Blank = the server’s current model"
                  autoComplete="off"
                  onChange={(event) => set({ model: event.target.value })}
                />
                <span className="field-help">Used when a call doesn’t name a model.</span>
              </label>

              <label className="field">
                Default size
                <input
                  value={draft.size}
                  placeholder="1024x1024"
                  autoComplete="off"
                  onChange={(event) => set({ size: event.target.value })}
                />
                <span className="field-help">
                  Whatever this server accepts — e.g. 512x512, 1024x1024.
                </span>
              </label>

              <label className="field">
                Steps
                <input
                  value={draft.steps}
                  placeholder="Server default — e.g. 8 for a fast draft"
                  inputMode="numeric"
                  onChange={(event) => set({ steps: event.target.value })}
                />
                <span className="field-help">
                  Blank keeps the server’s value; a set value applies to every draw unless the call
                  overrides it.
                </span>
              </label>

              <label className="field">
                Guidance (CFG)
                <input
                  value={draft.cfg}
                  placeholder="Server default — e.g. 1 for the Qwen Image family, 5–8 for SD-style checkpoints"
                  inputMode="decimal"
                  onChange={(event) => set({ cfg: event.target.value })}
                />
              </label>

              <label className="field">
                Sampler
                <select
                  value={draft.sampler}
                  onChange={(event) => set({ sampler: event.target.value })}
                >
                  <option value="">Server default</option>
                  {samplerOptions.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                Scheduler
                <select
                  value={draft.scheduler}
                  onChange={(event) => set({ scheduler: event.target.value })}
                >
                  <option value="">Server default</option>
                  {schedulerOptions.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            <>
              <label className="field">
                Model
                <input
                  value={draft.model}
                  placeholder="Model id as the server names it, e.g. flux.1-dev"
                  autoComplete="off"
                  onChange={(event) => set({ model: event.target.value })}
                />
              </label>

              <label className="field">
                Default size
                <input
                  value={draft.size}
                  placeholder="1024x1024"
                  autoComplete="off"
                  onChange={(event) => set({ size: event.target.value })}
                />
                <span className="field-help">
                  Whatever this server accepts — e.g. 512x512, 1024x1024.
                </span>
              </label>
            </>
          )}

          <label className="field">
            Request timeout
            <input
              value={draft.timeoutSec}
              placeholder="180"
              inputMode="numeric"
              onChange={(event) => set({ timeoutSec: event.target.value })}
            />
            <span className="field-help">
              Seconds a draw may take before it counts as failed — a big model, a small GPU or a
              cold model load can need 300 and more.
            </span>
          </label>

          {/* The whole row is the draft's: nothing differs, so there is nothing to
              offer — a Save that would write what is already stored is a button
              whose press means nothing (the Codex and Pi sections, and the
              rulebook in `lettuce-ui-conventions`, say the same). */}
          {dirty ? (
            <div className="button-row">
              <button
                type="button"
                className="button"
                disabled={busy !== null}
                onClick={() => void save()}
              >
                {busy === "save" ? "Saving…" : "Save"}
              </button>
              {busy === null ? <span className="muted small">Unsaved changes</span> : null}
            </div>
          ) : null}
        </div>
      </section>

      <section className="pane-section">
        <p className="pane-section-title">Test draw</p>
        <p className="section-copy">Nothing leaves this server except the prompt itself.</p>
        <div className="pad-x">
          {isSd ? (
            <label className="field">
              Preview size
              <input
                value={draft.previewSize}
                placeholder={draft.size.trim() || "768x768"}
                autoComplete="off"
                onChange={(event) => set({ previewSize: event.target.value })}
              />
              <span className="field-help">
                Test draws render smaller on purpose and finish in seconds.
              </span>
            </label>
          ) : null}
          <label className="field">
            Prompt
            <input
              value={prompt}
              placeholder="a flat vector icon of a cloud with a lightning bolt"
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void draw();
              }}
            />
            <span className="field-help">
              The same call agents make
              {isSd ? " — the defaults above, at the preview size." : ", at the default size."}
            </span>
          </label>
          <div className="button-row">
            <button
              type="button"
              className="button"
              disabled={busy !== null}
              onClick={() => void draw()}
            >
              {busy === "draw" ? "Drawing…" : "Draw"}
            </button>
            <button
              type="button"
              className="button ghost"
              disabled={busy !== null}
              onClick={() => void loadStatus()}
            >
              Refresh status
            </button>
          </div>
        </div>
        {test && !test.ok ? (
          <pre className="tool-args pad-x bad">{test.error ?? "The server refused."}</pre>
        ) : null}
        {picture ? (
          <div className="pad-x">
            {test?.params ? (
              <p className="pane-status" role="status">
                Used {test.params}
                {test.size ? ` at ${test.size}` : ""}
                {test.durationSeconds ? ` — ${test.durationSeconds} s` : ""}.
              </p>
            ) : null}
            <div className="msg-images">
              <button
                type="button"
                className="msg-image-thumb"
                onClick={() => setZoom(true)}
                aria-label="View the test draw full size"
              >
                <img src={picture} alt="" loading="lazy" />
              </button>
            </div>
          </div>
        ) : null}
      </section>

      {picture && zoom ? (
        <ImageLightbox src={picture} alt="Test draw" onClose={() => setZoom(false)} />
      ) : null}
    </>
  );
}
