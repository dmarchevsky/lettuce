import { useEffect, useMemo, useState } from "react";
import { fetchModelStatus } from "../lib/provider-registry.ts";
import type { ModelEntry, ModelsApi } from "../state/use-models.ts";
import { ModelChoices } from "./ModelPicker.tsx";
import { Sheet } from "./Sheet.tsx";

/** One model a provider publishes, which may or may not be served right now. */
export interface PublishedModel {
  prefix: string;
  /** The model id as the provider publishes it (the handle's model segment). */
  model: string;
}

/**
 * Choosing the fallback model (`Settings → Providers & models`).
 *
 * One handle for the whole deployment: it is what an agent is moved onto when the
 * model it was given stops being served. Two things qualify a handle — an endpoint
 * serving it now, and a provider publishing it while nothing is connected to it — and
 * the second is what you have when you set a default on the way to wiring a provider
 * up, so both are listed, each saying which it is. A handle neither says is refused
 * by the BFF (`bff/src/providers/routes.ts`): a fallback that answers nothing is
 * worse than no fallback.
 *
 * It picks; it never saves. The caller owns the write and its answer, because the
 * answer is about agents that moved, not about this handle.
 */
export function DefaultModelSheet({
  models,
  published,
  current,
  onPick,
  onClose,
}: {
  models: ModelsApi;
  /** What the operator's providers publish, from the same load as the list. */
  published: PublishedModel[];
  /** The handle in force; null when none is set yet. */
  current: string | null;
  /** `null` is "no fallback" — the row that clears it. */
  onPick: (handle: string | null) => void;
  onClose: () => void;
}) {
  /**
   * The served list plus anything a provider publishes that the served list has no
   * row for. Built once per change of either input, because the rows are what the
   * picker sorts and filters.
   */
  const extras = useMemo(() => {
    const seen = new Set(models.models.map((model) => model.handle));
    const extra: ModelEntry[] = [];
    for (const entry of published) {
      const handle = `${entry.prefix}/${entry.model}`;
      if (seen.has(handle)) continue;
      seen.add(handle);
      extra.push({
        id: handle,
        handle,
        label: entry.model,
        description: "",
        reasoningEffort: null,
        levels: [],
      });
    }
    return extra;
  }, [models, published]);

  /**
   * Of those extras, the ones no endpoint answers — which is the whole reason a
   * fallback exists, so a handle that is merely published is not enough to pick. The
   * BFF is asked per handle (the served list in the browser cannot tell an unpublished
   * model from one a connection merely left out of its picks). While an answer is out,
   * or after one fails, the row stays pickable: refusing a model on a failed probe is
   * worse than letting a dead one through, and the pane says so when the default dies.
   */
  const [dead, setDead] = useState<Set<string> | null>(null);
  const keys = extras.map((entry) => entry.handle).join("\n");
  useEffect(() => {
    const handles = keys === "" ? [] : keys.split("\n");
    if (handles.length === 0) {
      setDead(new Set());
      return;
    }
    let live = true;
    setDead(null);
    void Promise.all(
      handles.map(async (handle) => {
        try {
          const status = await fetchModelStatus(handle);
          return status.served || status.hidden ? null : handle;
        } catch {
          return null; // no answer is not an answer about this model
        }
      }),
    ).then((answers) => {
      if (live) setDead(new Set(answers.filter((h): h is string => h !== null)));
    });
    return () => {
      live = false;
    };
  }, [keys]);

  const notes = useMemo(() => {
    const notes: Record<string, string> = {};
    for (const entry of extras) {
      notes[entry.handle] =
        dead === null
          ? "your provider publishes it"
          : dead.has(entry.handle)
            ? "nothing is serving it right now, so it cannot be the fallback yet"
            : "your provider publishes it and an endpoint answers it";
    }
    return notes;
  }, [extras, dead]);

  const list = extras.length === 0 ? models : { ...models, models: [...models.models, ...extras] };

  return (
    <Sheet title="Default model" onClose={onClose}>
      <p className="muted small pad">
        An agent whose model is no longer served is moved onto this one. It has to be a model an
        endpoint answers now.
      </p>
      <ModelChoices
        models={list}
        notes={notes}
        unavailable={dead ?? undefined}
        currentHandle={current}
        emptyLabel={current === null ? undefined : "No fallback"}
        onPick={onPick}
      />
    </Sheet>
  );
}
