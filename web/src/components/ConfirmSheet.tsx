import { type ReactNode, useCallback, useRef, useState } from "react";
import { errorMessage } from "../lib/errors.ts";
import { Sheet } from "./Sheet.tsx";

interface ConfirmSheetProps {
  title: string;
  onClose: () => void;
  /** Press of the danger button. A rejected promise is the refusal line. */
  onConfirm: () => unknown;
  /** The body: what is lost, then (quietly) what is not. Free-form so each call site keeps its own sentences. */
  children: ReactNode;
  /** The danger button's label — "Delete" for almost everything, "Discard" where Cancel would read backwards. */
  confirmLabel?: string;
  /** What the danger button says while the action is in flight ("Deleting…"). */
  pendingLabel?: string;
  /** The ghost button's label. Override when "Cancel" would name the wrong thing to cancel. */
  cancelLabel?: string;
  /** The action is in flight: neither button answers and the sheet cannot be dismissed. */
  busy?: boolean;
  /** This confirmation is not pressable yet (an agent's name has to be typed first). */
  disabled?: boolean;
  /** Why the last press was refused. */
  status?: string | null;
}

/**
 * The one confirmation: a compact sheet that asks before something is lost, in
 * the app rather than with `window.confirm` — a native dialog cannot say what
 * survives, cannot show a refusal, and inherits neither our tokens nor our
 * Back/Escape handling.
 *
 * The copy idiom is the one `DeleteConversationSheet` set: an amber `p.warning`
 * line of what is lost, one quiet `p.muted.small` line of what is not, nothing
 * else — a confirmation is read under pressure.
 *
 * Most callers do not render this directly: they take `useConfirmation()` and
 * hand it a `run`, so the sheet's state, its busy line and its refusal all come
 * from here.
 */
export function ConfirmSheet({
  title,
  onClose,
  onConfirm,
  children,
  confirmLabel = "Delete",
  pendingLabel,
  cancelLabel = "Cancel",
  busy = false,
  disabled = false,
  status,
}: ConfirmSheetProps) {
  return (
    <Sheet
      title={title}
      size="compact"
      // While the destructive call is in flight the answer is already given:
      // dismissing here would drop the sheet on an outcome still arriving.
      onClose={busy ? () => undefined : onClose}
      status={status}
      actions={
        <>
          <button type="button" className="button ghost" disabled={busy} onClick={onClose}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className="button danger"
            disabled={busy || disabled}
            onClick={() => void onConfirm()}
          >
            {busy ? (pendingLabel ?? `${confirmLabel}…`) : confirmLabel}
          </button>
        </>
      }
    >
      {children}
    </Sheet>
  );
}

export interface ConfirmationRequest {
  title: string;
  /** What is lost, and (quietly) what survives. */
  body: ReactNode;
  confirmLabel?: string;
  pendingLabel?: string;
  cancelLabel?: string;
  /** The action, run once when the danger button is pressed. A rejection is shown, not swallowed. */
  run: () => unknown;
}

interface Pending extends ConfirmationRequest {
  busy: boolean;
  status: string | null;
}

/**
 * One pending confirmation held in the caller's own state. A call site drops the
 * browser's native dialog — which cannot say what survives, and cannot show a
 * refusal — for `ask({ title, body, run: () => doIt() })`, and renders
 * `{element}` wherever its tree puts a sheet. The request stays in the caller's
 * scope — the secret's key, the task's name — with no context provider and no
 * global sheet to route through. `element` is null while nothing is pending.
 *
 * Pressing the danger button runs `run` once: success closes the sheet, a
 * rejection leaves it open with the reason above the buttons. Cancel closes and
 * runs nothing.
 */
export function useConfirmation(): {
  ask: (request: ConfirmationRequest) => void;
  element: ReactNode;
} {
  const [pending, setPending] = useState<Pending | null>(null);
  // The press handler reads the live request from here: `run` is a closure over
  // the caller's data, and the copy in state is what React last rendered.
  const latest = useRef<Pending | null>(null);

  const ask = useCallback((request: ConfirmationRequest) => {
    const next: Pending = { ...request, busy: false, status: null };
    latest.current = next;
    setPending(next);
  }, []);

  const close = useCallback(() => {
    latest.current = null;
    setPending(null);
  }, []);

  const confirm = useCallback(async () => {
    const current = latest.current;
    // A second press while the first is still in flight answers nothing.
    if (!current || current.busy) return;
    const started: Pending = { ...current, busy: true };
    latest.current = started;
    setPending(started);
    try {
      await current.run();
      close();
    } catch (cause) {
      const failed: Pending = { ...started, busy: false, status: errorMessage(cause) };
      latest.current = failed;
      setPending(failed);
    }
  }, [close]);

  const element = pending ? (
    <ConfirmSheet
      title={pending.title}
      onClose={close}
      onConfirm={confirm}
      confirmLabel={pending.confirmLabel}
      pendingLabel={pending.pendingLabel}
      cancelLabel={pending.cancelLabel}
      busy={pending.busy}
      status={pending.status}
    >
      {pending.body}
    </ConfirmSheet>
  ) : null;

  return { ask, element };
}
