import type { ModelsApi } from "../state/use-models.ts";
import { ModelChoices } from "./ModelPicker.tsx";
import { Sheet } from "./Sheet.tsx";

/**
 * Choosing the fallback model (`Settings → Providers & models`).
 *
 * One handle for the whole deployment: it is what an agent is moved onto when the
 * model it was given stops being served, so the list offered here is what is served
 * now — a default nothing serves would turn every later fallback into a no-op that
 * answered success, which is why the BFF refuses one (`bff/src/providers/routes.ts`).
 *
 * It picks; it never saves. The caller owns the write and its answer, because the
 * answer is about agents that moved, not about this handle.
 */
export function DefaultModelSheet({
  models,
  current,
  onPick,
  onClose,
}: {
  models: ModelsApi;
  /** The handle in force; null when none is set yet. */
  current: string | null;
  /** `null` is "no fallback" — the row that clears it. */
  onPick: (handle: string | null) => void;
  onClose: () => void;
}) {
  return (
    <Sheet title="Default model" onClose={onClose}>
      <p className="muted small pad">
        An agent whose model is no longer served is moved onto this one. Pick a model an endpoint
        serves right now.
      </p>
      <ModelChoices
        models={models}
        currentHandle={current}
        emptyLabel={current === null ? undefined : "No fallback"}
        onPick={onPick}
      />
    </Sheet>
  );
}
