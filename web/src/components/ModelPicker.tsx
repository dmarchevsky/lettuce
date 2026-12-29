import { useEffect, useState } from "react";
import { errorMessage } from "../lib/errors.ts";
import type { RuntimeScope } from "../lib/protocol.ts";
import { fetchModelStatus, type ModelStatus } from "../lib/provider-registry.ts";
import { groupByProvider } from "../lib/providers.ts";
import { matchesQuery } from "../lib/text-filter.ts";
import type { ToolsetSummary } from "../state/use-conversation.ts";
import {
  type CurrentModel,
  type ModelEntry,
  type ModelsApi,
  type ThinkingLevel,
  useModels,
} from "../state/use-models.ts";
import type { SessionApi } from "../state/use-session.ts";
import { notSetLabel, readThinkingEffort, thinkingLabel } from "../state/use-thinking-level.ts";
import { FilterField } from "./FilterField.tsx";
import { Icon } from "./Icon.tsx";
import { MenuRow } from "./MenuRow.tsx";
import { Sheet } from "./Sheet.tsx";
import { toast } from "./Toast.tsx";

interface Props {
  session: SessionApi;
  scope: RuntimeScope | null;
  /** Lifted to App so the composer button reflects a switch made here. */
  currentModel: CurrentModel;
  /** Live from device status — "auto" or an explicit toolset id. Null until the first status frame. */
  toolsetPreference: string | null;
  availableToolsets: ToolsetSummary[];
  onClose: () => void;
}

/** Past this many models the list gets a filter box; a llama.cpp box serves a handful. */
const FILTER_MIN = 10;

/**
 * Each provider's models narrowed to the query, matched on label and handle, with
 * the group's unfiltered size kept for its heading. A group left empty is dropped.
 */
export function filterGroups(
  groups: readonly { provider: string; models: ModelEntry[] }[],
  query: string,
): { provider: string; models: ModelEntry[]; total: number }[] {
  return groups
    .map(({ provider, models }) => ({
      provider,
      models: models.filter((model) => matchesQuery(`${model.label} ${model.handle}`, query)),
      total: models.length,
    }))
    .filter((group) => group.models.length > 0);
}

/**
 * The model list, shared by the two places a model is chosen: this sheet (a
 * conversation's runtime) and an agent's model field. Both used to have their own
 * list in their own idiom, which made "which endpoint serves this?" unanswerable
 * in one of them.
 *
 * It picks; it never applies. What applying means — an `update_model` for a
 * runtime, a staged draft handle on an agent — belongs to the caller.
 */
export function ModelChoices({
  models,
  currentHandle,
  emptyLabel,
  onPick,
  disabled = false,
  gone = false,
  defaultHandle = null,
  notes = {},
  unavailable,
  suppressUnlistedCurrent = false,
}: {
  /** The live list: loading, availability and empty states come with it. */
  models: ModelsApi;
  /** The handle to mark; null marks nothing (or the `emptyLabel` row). */
  currentHandle: string | null;
  /** When given, a first row that picks `null` — "Unchanged", "Preset default". */
  emptyLabel?: string;
  /** `null` is the `emptyLabel` row's choice. */
  onPick: (handle: string | null) => void;
  disabled?: boolean;
  /**
   * The BFF says this handle is gone: not served, and not merely left out of a
   * connection's picks. The caller asks (`fetchModelStatus`); the list alone cannot
   * tell, because the list the browser is shown is already trimmed by those picks.
   */
  gone?: boolean;
  /** The fallback to offer, when the caller knows one is served. */
  defaultHandle?: string | null;
  /**
   * A row's own sentence, keyed by handle: what the caller knows about that model
   * that its name cannot say ("your provider publishes it; nothing is serving it
   * right now"). The picker's list is one the caller assembled, so this is how a
   * row says where it came from.
   */
  notes?: Record<string, string>;
  /**
   * Handles the caller knows nothing is serving, so their rows cannot be picked. The
   * caller has to say: the list on screen proves nothing on its own, because a model a
   * connection left out of its picks is missing from it and still answers.
   */
  unavailable?: Set<string>;
  /**
   * Do not offer the current handle back as "(not in the list)". The two sheets want
   * opposite things: a conversation whose model vanished should be able to keep its name
   * rather than be moved silently, while a fallback the operator has just excluded must
   * not come back through that row — it is absent from the list on purpose.
   */
  suppressUnlistedCurrent?: boolean;
}) {
  const [query, setQuery] = useState("");
  const list = models.models;
  const served = list.some((model) => model.handle === currentHandle);
  // Counted on the whole list, so the box does not vanish as a query narrows it.
  const filtering = list.length > FILTER_MIN;
  // A Refresh that drops the list to a handful hides the box; its query goes
  // with it, or it would come back pre-filled when the list grows again.
  useEffect(() => {
    if (!filtering) setQuery("");
  }, [filtering]);
  const searching = filtering && query.trim() !== "";
  const groups = filterGroups(groupByProvider(list), filtering ? query : "");
  /**
   * Said only when it is true twice over: the BFF's mirror does not serve the handle
   * and does not have it hidden (`gone`), and the list in front of the user is a
   * served list that has had its chance to arrive. An empty list, a list still on
   * its way, `lookup-failed` or `not-reported` each say nothing about any model —
   * a warning that fires on a healthy model is worse than no warning.
   */
  const unserved =
    gone &&
    currentHandle !== null &&
    !served &&
    models.availability === "filtered" &&
    !models.loading &&
    list.length > 0;
  const fallback =
    unserved && defaultHandle && list.some((model) => model.handle === defaultHandle)
      ? defaultHandle
      : null;
  const labelOf = (handle: string): string =>
    list.find((model) => model.handle === handle)?.label ?? handle;
  const notice =
    models.availability === "lookup-failed"
      ? "Could not reach the provider to check availability — showing the built-in list."
      : models.availability === "not-reported"
        ? "This server does not report model availability — showing the built-in list."
        : null;
  return (
    <>
      {filtering ? (
        <FilterField
          placeholder="Filter models by name…"
          value={query}
          onChange={setQuery}
          pinned
        />
      ) : null}
      {notice ? (
        <p className="warning small" role="status">
          {notice}
        </p>
      ) : null}
      {unserved ? (
        <p className="warning small" role="status">
          <span>
            <strong>{currentHandle}</strong> is no longer served by any endpoint.
          </span>
          {fallback ? (
            <span>
              {" "}
              The default model is <strong>{labelOf(fallback)}</strong>.
            </span>
          ) : null}
        </p>
      ) : null}
      {models.loading ? <p className="muted">Loading models…</p> : null}
      {!models.loading && list.length === 0 ? (
        <p className="muted">
          No models are being served. Connect a provider in Settings, then Refresh.
        </p>
      ) : null}
      {emptyLabel === undefined ? null : (
        <ul className="menu-list">
          <MenuRow
            title={emptyLabel}
            mark="check"
            selected={currentHandle === null}
            disabled={disabled}
            onClick={() => onPick(null)}
          />
        </ul>
      )}
      {/* A handle missing from the list must stay selectable when there is nothing to
          move to: the endpoint may be temporarily not serving it, or it was left out
          of a connection's picks (and still answers). The agent has to be able to
          keep its name rather than be silently moved onto a different model. With a
          default to offer, that offer is the row instead — one tap, one decision. */}
      {currentHandle && !served && !fallback && !suppressUnlistedCurrent ? (
        <ul className="menu-list">
          <MenuRow
            title={`${currentHandle} (not in the list)`}
            mark="check"
            selected
            disabled={disabled}
            onClick={() => onPick(currentHandle)}
          />
        </ul>
      ) : null}
      {fallback ? (
        <ul className="menu-list">
          <MenuRow
            title={`Switch to ${labelOf(fallback)}`}
            description="The default model, for a model that is no longer served"
            mark="check"
            disabled={disabled}
            onClick={() => onPick(fallback)}
          />
        </ul>
      ) : null}
      {searching && groups.length === 0 ? (
        <p className="muted">No model matches “{query.trim()}”.</p>
      ) : null}
      {groups.map(({ provider, models: group, total }) => (
        <section key={provider}>
          <p className="menu-section">
            {provider} · {searching ? `${group.length} of ` : ""}
            {total} {total === 1 ? "model" : "models"}
          </p>
          <ul className="menu-list">
            {group.map((model) => (
              <MenuRow
                key={model.id}
                title={model.label}
                // The handle is "<provider>/<label>" almost always; repeating it
                // under every row said the provider ten times. Kept only when it
                // adds something the title and heading do not.
                description={
                  notes[model.handle] ??
                  (model.handle === `${provider}/${model.label}` ? undefined : model.handle)
                }
                mark="check"
                selected={model.handle === currentHandle}
                disabled={disabled || (unavailable?.has(model.handle) ?? false)}
                onClick={() => onPick(model.handle)}
              />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

/**
 * What the server knows about one handle: whether it is gone (not served and not
 * merely left out of a connection's picks — the browser's list cannot tell those
 * apart, because it is already trimmed by the same picks) and the default it could
 * move to. Every sheet that claims anything about a model's standing asks this; a
 * failed request claims nothing, which is the same answer as not knowing.
 */
export function useModelStatus(handle: string | null): {
  gone: boolean;
  defaultHandle: string | null;
} {
  const [status, setStatus] = useState<ModelStatus | null>(null);
  useEffect(() => {
    if (!handle) {
      setStatus(null);
      return;
    }
    let live = true;
    setStatus(null);
    fetchModelStatus(handle)
      .then((answer) => {
        if (live) setStatus(answer);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [handle]);
  return {
    gone: status !== null && !status.served && !status.hidden,
    defaultHandle: status?.defaultServed ? status.default : null,
  };
}

/** The toolset in force, as its own label — or "Auto" while nothing is chosen. */
export function toolsetLabel(
  preference: string | null,
  toolsets: readonly ToolsetSummary[],
): string {
  return toolsets.find((toolset) => toolset.id === preference)?.label ?? "Auto";
}

/** What `update_model` answers with: the handle it applied, and the settings behind it. */
interface UpdateModelResponse {
  success?: boolean;
  model_handle?: string;
  model_settings?: Record<string, unknown> | null;
  error?: string;
}

/** Applies to the conversation, not the agent, so each thread can differ. */
export function ModelPicker({
  session,
  scope,
  currentModel,
  toolsetPreference,
  availableToolsets,
  onClose,
}: Props) {
  const models = useModels(session);
  const current = currentModel;
  const { gone, defaultHandle } = useModelStatus(current.handle);
  const [busy, setBusy] = useState(false);
  const [thinkingBusy, setThinkingBusy] = useState(false);
  const [toolsetBusy, setToolsetBusy] = useState(false);

  /**
   * The levels the model in force advertises. Empty is not a failure: it means the
   * model has nothing to choose, and the section is then not rendered — the same
   * rule the toolset section follows when no toolsets came back.
   */
  const levels = current.handle
    ? (models.models.find((entry) => entry.handle === current.handle)?.levels ?? [])
    : [];

  const choose = async (handle: string) => {
    if (!scope) return;
    setBusy(true);
    try {
      // `isUpdateModelCommand` requires model_id or model_handle to be a
      // string. A payload without either (the old `{ model: handle }`, or the
      // entry's `updateArgs`) fails the guard, matches no handler, and gets
      // **no response at all** — same silent-hang class as `grep_in_files`
      // with the wrong key. Verified against the local app-server.
      const model = models.models.find((entry) => entry.handle === handle);
      // A switch keeps the level in force when the new model advertises it, and
      // otherwise sends `model.id`, the entry the model starts on by the default
      // thinking effort. Either way the entry names the level: the app-server is told
      // the level by which entry it is given, not by a separate field.
      const level = model?.levels.find((entry) => entry.effort === current.thinking.effort);
      const response = await session.request<UpdateModelResponse>("update_model", {
        runtime: scope,
        // A handle with no entry (served when the list was last refreshed, not
        // now) still goes through by handle alone: an id we do not have would be
        // invented here.
        payload: model
          ? { model_id: level?.modelId ?? model.id, model_handle: model.handle }
          : { model_handle: handle },
      });
      const label = model?.label ?? handle;

      if (response?.success === false) {
        toast(response.error ?? `Could not switch to ${label}`, "bad");
        return;
      }
      current.setHandle(response?.model_handle ?? handle);
      // The toast says what the app-server stored, which after a switch is not
      // necessarily the level that was in force. A model with nothing to choose is
      // named alone, whatever its one entry carries.
      const applied =
        model?.levels.length === 0 ? null : readThinkingEffort(response?.model_settings);
      toast(
        applied ? `Switched to ${label} · ${thinkingLabel(applied)}.` : `Switched to ${label}.`,
      );
      // Re-read rather than keep the guess: the switch rewrote the scope's model
      // settings wholesale, so the level shown has to come back from the server.
      current.refresh();
      onClose();
    } catch (cause) {
      toast(`Could not switch to ${handle}: ${errorMessage(cause)}`, "bad");
    } finally {
      setBusy(false);
    }
  };

  /**
   * A level is picked by naming the catalog entry that carries it — the only shape
   * the app-server reads an effort from for these endpoints. The sheet stays open:
   * the point of the control is trying two levels against the same conversation.
   */
  const chooseLevel = async (level: ThinkingLevel) => {
    if (!scope || !current.handle) return;
    setThinkingBusy(true);
    try {
      const response = await session.request<UpdateModelResponse>("update_model", {
        runtime: scope,
        payload: { model_id: level.modelId, model_handle: current.handle },
      });
      if (response?.success === false) {
        toast(response.error ?? `Could not set thinking to ${thinkingLabel(level.effort)}`, "bad");
        return;
      }
      current.refresh();
      toast(
        `Thinking set to ${thinkingLabel(readThinkingEffort(response?.model_settings) ?? level.effort)}.`,
      );
    } catch (cause) {
      toast(`Could not set the thinking level: ${errorMessage(cause)}`, "bad");
    } finally {
      setThinkingBusy(false);
    }
  };

  const chooseToolset = async (toolset: ToolsetSummary) => {
    if (!scope) return;
    setToolsetBusy(true);
    try {
      const response = await session.request<{ success?: boolean; error?: string }>(
        "update_toolset",
        { runtime: scope, toolset_preference: toolset.id },
      );
      // The picked value reflects back through the next update_device_status
      // frame, same as permission mode — no optimistic local state needed.
      if (response?.success === false) toast(response.error ?? "Could not switch toolset", "bad");
      else toast(`Switched to the ${toolset.label} toolset.`);
    } catch (cause) {
      toast(`Could not switch toolset: ${errorMessage(cause)}`, "bad");
    } finally {
      setToolsetBusy(false);
    }
  };

  return (
    <Sheet
      title="Model"
      onClose={onClose}
      status={models.error}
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
        currentHandle={current.handle}
        gone={gone}
        defaultHandle={defaultHandle}
        onPick={(handle) => {
          // No emptyLabel here, so null never arrives; the guard is the type, not
          // a fourth state.
          if (handle !== null) void choose(handle);
        }}
        disabled={busy}
      />

      {levels.length > 0 ? (
        // Collapsed on open like the toolset below it: the header names the level in
        // force, so the state is readable without expanding anything, and expanding
        // is only for changing it. `Not set` is a real value here — neither this
        // conversation nor its agent stores a level.
        <details className="menu-collapsible">
          <summary>
            <span className="menu-section">Thinking</span>
            <span className="menu-section-value">
              {current.thinking.effort
                ? thinkingLabel(current.thinking.effort)
                : notSetLabel(
                    current.handle,
                    levels.map((level) => level.effort),
                  )}
            </span>
            <Icon name="chevron-right" className="menu-collapsible-mark" />
          </summary>
          <ul className="menu-list">
            {levels.map((level) => (
              <MenuRow
                key={level.effort}
                title={thinkingLabel(level.effort)}
                description={
                  level.effort === "none" ? "Answer without extended thinking" : undefined
                }
                mark="check"
                selected={level.effort === current.thinking.effort}
                disabled={thinkingBusy || busy}
                onClick={() => void chooseLevel(level)}
              />
            ))}
          </ul>
        </details>
      ) : null}

      {availableToolsets.length > 0 ? (
        // Collapsed on every open: the toolset is chosen far less often than the
        // model, and the row's own header names what is in force, so nothing the
        // user needed is hidden behind the disclosure.
        <details className="menu-collapsible">
          <summary>
            <span className="menu-section">Toolset</span>
            <span className="menu-section-value">
              {toolsetLabel(toolsetPreference, availableToolsets)}
            </span>
            <Icon name="chevron-right" className="menu-collapsible-mark" />
          </summary>
          <ul className="menu-list">
            {availableToolsets
              .filter((toolset) => toolset.featured || toolset.id === toolsetPreference)
              .map((toolset) => (
                <MenuRow
                  key={toolset.id}
                  title={toolset.label}
                  description={toolset.description}
                  mark="check"
                  selected={toolset.id === toolsetPreference}
                  disabled={toolsetBusy}
                  onClick={() => void chooseToolset(toolset)}
                />
              ))}
          </ul>
        </details>
      ) : null}
    </Sheet>
  );
}
