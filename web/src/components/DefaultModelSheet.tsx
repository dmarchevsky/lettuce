import { useMemo } from "react";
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
   * row for, each of those carrying its own sentence. Built once per change of
   * either input, because the rows are what the picker sorts and filters.
   */
  const { list, notes } = useMemo(() => {
    const notes: Record<string, string> = {};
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
      notes[handle] = "Your provider publishes it; nothing is serving it right now.";
    }
    return {
      list: extra.length === 0 ? models : { ...models, models: [...models.models, ...extra] },
      notes,
    };
  }, [models, published]);
  return (
    <Sheet title="Default model" onClose={onClose}>
      <p className="muted small pad">
        An agent whose model is no longer served is moved onto this one. Pick a model your providers
        publish or an endpoint serves.
      </p>
      <ModelChoices
        models={list}
        notes={notes}
        currentHandle={current}
        emptyLabel={current === null ? undefined : "No fallback"}
        onPick={onPick}
      />
    </Sheet>
  );
}
