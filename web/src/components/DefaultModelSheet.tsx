import { useEffect, useMemo, useState } from "react";
import { fetchServedHandles } from "../lib/provider-registry.ts";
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
 * model it was given stops being served. What makes a handle pickable here is that an
 * endpoint answers it *now* — a provider publishing it is not enough, because the
 * fallback has to be alive at the moment it is needed, which is the whole reason it was
 * chosen. A handle no endpoint answers is still listed, saying that nothing is serving
 * it and that it cannot be picked yet: greyed out without a reason reads as a bug, and
 * the reason has to be seen before the choice, not after. (The BFF's own save rule is
 * looser on purpose — `bff/src/providers/routes.ts` accepts a published handle too,
 * because the API is not the only door and a handle can be named from a script.)
 *
 * It picks; it never saves. The caller owns the write and its answer, because the
 * answer is about agents that moved, not about this handle.
 */
export function DefaultModelSheet({
  models,
  published,
  heldBack,
  current,
  onPick,
  onClose,
}: {
  models: ModelsApi;
  /** What the operator's providers publish, from the same load as the list. */
  published: PublishedModel[];
  /**
   * Handles the operator left unticked on one of their providers (`store.ts`
   * `heldBack`). They are not listed at all: an endpoint still answering for the id is
   * not them asking for it back, and the fallback is not where a model they excluded
   * slips in through the back.
   */
  heldBack: string[];
  /** The handle in force; null when none is set yet. */
  current: string | null;
  /** `null` is "no fallback" — the row that clears it. */
  onPick: (handle: string | null) => void;
  onClose: () => void;
}) {
  const held = useMemo(() => new Set(heldBack), [heldBack]);

  /**
   * The served list plus anything a provider publishes that the served list has no
   * row for, with everything left out on a provider gone from both. Built once per
   * change of the inputs, because the rows are what the picker sorts and filters.
   */
  const extras = useMemo(() => {
    const seen = new Set(models.models.map((model) => model.handle));
    const extra: ModelEntry[] = [];
    for (const entry of published) {
      const handle = `${entry.prefix}/${entry.model}`;
      if (seen.has(handle) || held.has(handle)) continue;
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
  }, [models, published, held]);

  /**
   * Of those extras, the ones no endpoint answers. The BFF says, in one request for the
   * whole list, because the browser's served list cannot tell an unpublished model from
   * one a connection merely left out of its picks — and the answer is only allowed to
   * *open* rows, never close them: while it is out every added row is held back, or a
   * click in that gap would set a default nothing answers, which is the thing this sheet
   * exists to prevent. A request that fails opens everything instead: claiming a live
   * model is dead on a missing answer is the worse error, and the pane says so when a
   * default set later turns out dead.
   */
  const [probe, setProbe] = useState<{ answered: boolean; dead: Set<string> }>({
    answered: false,
    dead: new Set(),
  });
  const keys = extras.map((entry) => entry.handle).join("\n");
  useEffect(() => {
    const handles = keys === "" ? [] : keys.split("\n");
    if (handles.length === 0) {
      setProbe({ answered: true, dead: new Set() });
      return;
    }
    let live = true;
    setProbe({ answered: false, dead: new Set(handles) });
    fetchServedHandles(handles)
      .then((served) => {
        if (live)
          setProbe({ answered: true, dead: new Set(handles.filter((h) => !served.has(h))) });
      })
      .catch(() => {
        if (live) setProbe({ answered: true, dead: new Set() });
      });
    return () => {
      live = false;
    };
  }, [keys]);

  /**
   * What an added row says, understated on purpose when the news is good: "an endpoint
   * answers it" would be a claim about an endpoint nothing probed, because the BFF also
   * counts a handle a connection still lists among its picks. Bad news it can state, and
   * acts on.
   */
  const notes = useMemo(() => {
    const notes: Record<string, string> = {};
    for (const entry of extras) {
      notes[entry.handle] = !probe.answered
        ? "checking whether an endpoint answers it\u2026"
        : probe.dead.has(entry.handle)
          ? "nothing is serving it right now, so it cannot be the fallback yet"
          : "your provider publishes it";
    }
    return notes;
  }, [extras, probe]);

  const list: ModelsApi =
    held.size === 0 && extras.length === 0
      ? models
      : {
          ...models,
          models: [...models.models.filter((model) => !held.has(model.handle)), ...extras],
        };

  return (
    <Sheet title="Default model" onClose={onClose}>
      <p className="muted small pad">
        An agent whose model is no longer served is moved onto this one, so it lists the models your
        providers offer and an endpoint answers now.
      </p>
      <ModelChoices
        models={list}
        notes={notes}
        unavailable={probe.dead}
        // What is not in this list was left out on purpose, so the row that hands back
        // "the handle you had, though it is not here" has nothing to hand back.
        suppressUnlistedCurrent
        currentHandle={current}
        emptyLabel={current === null ? undefined : "No fallback"}
        onPick={onPick}
      />
    </Sheet>
  );
}
