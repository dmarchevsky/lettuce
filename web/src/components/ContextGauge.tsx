import { useState } from "react";
import type { ContextAccounting } from "../lib/context-size.ts";
import { contextGauge, formatTokens, gaugeWidth, percentOf, type TurnUsage } from "../lib/usage.ts";
import type { ContextLimit } from "../state/use-context-limit.ts";
import { MIN_CONTEXT_LIMIT, parseContextLimit } from "../state/use-context-limit.ts";
import { Icon } from "./Icon.tsx";
import { Sheet } from "./Sheet.tsx";

/**
 * How full the conversation's context is, in the top bar: "25k / 225k" over a
 * thin bar, amber from 80%. The denominator is the point the conversation
 * compacts at, not the window letta-code is given: the gauge answers "how close
 * am I to compacting", and the space above that point belongs to the summary and
 * to the reply in flight. With no usage reported yet (a fresh load, or a bff
 * restart before any turn) it shows the denominator alone — "— / 225k" over an
 * empty bar — because the gauge is also the way into the Context sheet.
 */
export function ContextGauge({
  usage,
  limit,
  accounting,
  onOpen,
}: {
  usage: TurnUsage | null;
  limit: ContextLimit | null;
  accounting: ContextAccounting | null;
  onOpen: () => void;
}) {
  if (!limit) return null;
  const full = accounting?.compactAt || limit.tokens;
  const used = usage?.contextTokens;
  const gauge = used !== undefined ? contextGauge(used, full) : null;
  return (
    <button
      type="button"
      className={`ctx-gauge${gauge?.over ? " over" : gauge?.warn ? " warn" : ""}`}
      onClick={onOpen}
      aria-label={
        gauge && used !== undefined
          ? gauge.over
            ? `Context: ${used.toLocaleString()} of ${full.toLocaleString()} tokens, ${gauge.overBy.toLocaleString()} past the point this conversation compacts, ${gauge.percent}% full`
            : `Context: ${used.toLocaleString()} of ${full.toLocaleString()} tokens before this conversation compacts, ${gauge.percent}% full`
          : `This conversation compacts at ${full.toLocaleString()} tokens — no usage reported yet`
      }
      title={
        gauge
          ? gauge.over
            ? `${gauge.percent}% — past the point where the conversation compacts`
            : `${gauge.percent}% of the room before the conversation compacts`
          : "No usage reported yet"
      }
    >
      <span className="ctx-gauge-label">{gauge ? gauge.label : `— / ${formatTokens(full)}`}</span>
      <span className="ctx-bar" aria-hidden="true">
        <i style={{ width: `${gauge ? gaugeWidth(gauge) : 0}%` }} />
      </span>
    </button>
  );
}

const PRESETS = [
  { label: "256k", tokens: 262_144 },
  { label: "128k", tokens: 131_072 },
  { label: "64k", tokens: 65_536 },
];

const SOURCE_LABEL: Record<ContextAccounting["source"], string> = {
  typed: "set by you",
  declared: "automatic",
  default: "letta-code default",
};

/**
 * The gauge's details: how full the context is, what the last turn cost, and the
 * one number that decides when the conversation compacts — the size of the
 * context the model server gives a request. Tap it to set your own; leave it
 * alone and the declaration in Settings → Models decides it.
 */
export function ContextSheet({
  usage,
  limit,
  accounting,
  processing,
  onSetSize,
  onSaved,
  onClose,
}: {
  usage: TurnUsage | null;
  limit: ContextLimit | null;
  accounting: ContextAccounting | null;
  processing: boolean;
  onSetSize: (
    tokens: number | null,
    scope: "agent" | "conversation",
  ) => Promise<{ output: string; written: boolean }>;
  /** Re-reads the limit and the accounting after a save. */
  onSaved: () => void;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [reset, setReset] = useState(false);
  const [scope, setScope] = useState<"conversation" | "agent">("agent");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);

  const full = accounting?.compactAt || limit?.tokens || 0;
  const used = usage?.contextTokens;
  const gauge = used !== undefined && full ? contextGauge(used, full) : null;

  const startEditing = () => {
    setText(accounting ? accounting.context.toLocaleString() : "");
    setReset(false);
    // Open on the scope that owns the number on screen. A conversation carrying
    // its own window ignores the agent's size completely, so defaulting to the
    // agent here meant the obvious save changed nothing the sheet shows — and
    // "no matter what I set" is exactly what that looks like from the chair.
    setScope(
      accounting && (accounting.conversationOwnsWindow || accounting.typed.conversation !== null)
        ? "conversation"
        : "agent",
    );
    setMessage(null);
    setEditing(true);
  };

  const parsed = reset ? null : parseContextLimit(text);
  const invalid =
    !reset &&
    (parsed === null
      ? "Enter a number of tokens, e.g. 262144 or 256k"
      : parsed < MIN_CONTEXT_LIMIT
        ? `At least ${MIN_CONTEXT_LIMIT.toLocaleString()} tokens`
        : null);

  const save = async () => {
    if (invalid) return;
    setBusy(true);
    setMessage(null);
    try {
      const saved = await onSetSize(reset ? null : parsed, scope);
      onSaved();
      // A stored size whose window never landed changed nothing, so it is a
      // failure in the sheet's own words — not a green line quoting app-server text.
      setMessage({
        tone: saved.written ? "ok" : "bad",
        text: saved.output || (saved.written ? "Context size updated" : "The window was not set"),
      });
      if (saved.written) setEditing(false);
    } catch (error) {
      setMessage({ tone: "bad", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  /** The scope "Use automatic" would clear: a conversation's own override wins. */
  const typedScope: "agent" | "conversation" =
    accounting && accounting.typed.conversation !== null ? "conversation" : "agent";

  /**
   * The scope a **Fix the window** press writes: the one whose size is on screen,
   * falling back to the one that owns the window. Writing the agent's window while
   * reading a conversation's own changes nothing it can see, which is the mistake
   * this whole sheet exists to make visible instead of fatal.
   */
  const fixScope: "agent" | "conversation" =
    accounting === null
      ? "agent"
      : accounting.conversationOwnsWindow || accounting.typed.conversation !== null
        ? "conversation"
        : (accounting.typedScope ?? "agent");

  /** One write of the displayed size, for either verb on either mismatch line.
   *
   * When the size is the model's declaration this records that same number as
   * yours — the label changes, the value does not, and **Use automatic** puts it
   * back — because the only write this sheet has is the one that stores a size. */
  const refixWindow = () => {
    if (!accounting) return;
    setBusy(true);
    void onSetSize(accounting.context, fixScope)
      .then((saved) => {
        onSaved();
        setMessage(
          saved.written
            ? { tone: "ok", text: "The window now matches these numbers" }
            : { tone: "bad", text: saved.output || "The window was not set" },
        );
      })
      .catch((error: unknown) =>
        setMessage({
          tone: "bad",
          text: error instanceof Error ? error.message : String(error),
        }),
      )
      .finally(() => setBusy(false));
  };

  return (
    <Sheet title="Context" size="compact" onClose={onClose}>
      {gauge && used !== undefined ? (
        <>
          <div className="ctx-big">
            <span>
              <b>{used.toLocaleString()}</b> of {full.toLocaleString()}
              {gauge.over ? (
                <span className="over"> · {gauge.overBy.toLocaleString()} over</span>
              ) : null}
            </span>
            <span className={gauge.over ? "over" : gauge.warn ? "warn" : ""}>
              {gauge.percent}% to compacting
            </span>
          </div>
          <div
            className={`ctx-bar big${gauge.over ? " over" : gauge.warn ? " warn" : ""}`}
            aria-hidden="true"
          >
            <i style={{ width: `${gaugeWidth(gauge)}%` }} />
          </div>
        </>
      ) : null}
      <p className="menu-intro">
        The conversation compacts itself when it fills up. The gauge measures that much room.
      </p>

      {usage ? (
        <>
          <p className="menu-section">{processing ? "This turn so far" : "Last turn"}</p>
          <ul className="kv-list">
            <li>
              <span>Prompt</span>
              <span>
                {usage.lastPromptTokens.toLocaleString()} <small>· last call</small>
              </span>
            </li>
            {usage.cacheReported ? (
              <li>
                <span>Cache hit</span>
                <span>
                  {usage.lastCachedTokens.toLocaleString()}{" "}
                  <small>
                    · {percentOf(usage.lastCachedTokens, usage.lastPromptTokens)}% of prompt
                  </small>
                </span>
              </li>
            ) : null}
            <li>
              <span>Generated</span>
              <span>
                {usage.completionTokens.toLocaleString()}
                {usage.reasoningTokens > 0 ? (
                  <small> · {usage.reasoningTokens.toLocaleString()} thinking</small>
                ) : null}
              </span>
            </li>
            <li>
              <span>Model calls (steps)</span>
              <span>{usage.steps}</span>
            </li>
            <li>
              <span>Input processed</span>
              <span>
                {usage.promptTokens.toLocaleString()}{" "}
                <small>· {usage.cacheReported ? "evaluated, all calls" : "all calls"}</small>
              </span>
            </li>
            {usage.cacheReported ? (
              <li>
                <span>From cache</span>
                <span>
                  {usage.cachedTokens.toLocaleString()} <small>· all calls</small>
                </span>
              </li>
            ) : null}
          </ul>
        </>
      ) : null}

      {accounting ? (
        <p className="menu-section">{editing ? "Context size" : "Compaction"}</p>
      ) : null}

      {accounting && !editing ? (
        <>
          <ul className="kv-list">
            <li>
              <button type="button" className="kv-tap" onClick={startEditing}>
                <span>
                  Context size <b>{accounting.context.toLocaleString()}</b>
                </span>
                <span>
                  <small>{SOURCE_LABEL[accounting.source]}</small>
                  <Icon name="chevron-right" />
                </span>
              </button>
            </li>
            {accounting.maxOutput ? (
              <li>
                <span>Max output</span>
                <span>
                  {accounting.maxOutput.toLocaleString()} <small>· promised per request</small>
                </span>
              </li>
            ) : null}
            <li>
              <span>Compacts at</span>
              <span>
                {accounting.compactAt.toLocaleString()}{" "}
                <small>
                  · context − {(accounting.context - accounting.compactAt).toLocaleString()}
                </small>
              </span>
            </li>
          </ul>
          {accounting.mismatch?.armedLate ? (
            /* The one state this sheet used to be unable to admit: every number it
               prints is right, and the window the engine is using is not the one
               they imply, so the conversation gets an error where it should get a
               summary. One verb, and it is the same write the sizer does. */
            <p className="ctx-hint warn">
              {accounting.typedScope === "conversation"
                ? "This conversation carries its own size"
                : "This size is set for the agent"}
              , so the server refuses a request at {accounting.mismatch.refusedAt.toLocaleString()}{" "}
              and compacts only at {accounting.mismatch.engineAt.toLocaleString()} — after the
              refusal:{" "}
              <button type="button" className="link" disabled={busy} onClick={refixWindow}>
                Fix the window
              </button>
            </p>
          ) : accounting.mismatch ? (
            /* The other direction. It used to be said with no verb on the grounds that
               a window this far short of the wall was usually chosen — sometimes true,
               and useless as an excuse for all of them: after a model switch this is
               exactly what a conversation carries, and there was no way to say "take
               the new model's room" short of retyping a number that was already right. */
            <p className="ctx-hint">
              Its window compacts at {accounting.mismatch.engineAt.toLocaleString()}, before{" "}
              {accounting.compactAt.toLocaleString()}, so it gives up context sooner than it has to:{" "}
              <button type="button" className="link" disabled={busy} onClick={refixWindow}>
                Fix the window
              </button>
            </p>
          ) : accounting.source === "typed" && accounting.automatic ? (
            <p className="ctx-hint">
              You set this; Settings → Models declares{" "}
              {accounting.automatic.context.toLocaleString()}:{" "}
              <button
                type="button"
                className="link"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void onSetSize(null, typedScope)
                    .then(() => {
                      onSaved();
                      setMessage({ tone: "ok", text: "Back to the declared size" });
                    })
                    .catch((error: unknown) =>
                      setMessage({
                        tone: "bad",
                        text: error instanceof Error ? error.message : String(error),
                      }),
                    )
                    .finally(() => setBusy(false));
                }}
              >
                Use automatic
              </button>
            </p>
          ) : accounting.source === "declared" ? (
            <p className="ctx-hint">
              Tap the size to tell Lettuce what your server gives each request instead (llama.cpp:
              n_ctx per slot) — compacting stays ahead of the refusal either way.
            </p>
          ) : (
            <p className="ctx-hint">
              Nothing is declared for this model, so the window is letta-code&apos;s default and the
              reserve is its own. Declaring the size in Settings → Models would let Lettuce take the
              output budget into account.
            </p>
          )}
        </>
      ) : null}

      {accounting && editing ? (
        <div className="limit-edit">
          <input
            type="text"
            inputMode="numeric"
            value={
              reset && accounting.automatic
                ? `${accounting.automatic.context.toLocaleString()} (automatic)`
                : text
            }
            onChange={(event) => {
              setReset(false);
              setText(event.target.value);
            }}
            aria-label="Context size in tokens"
          />
          <div className="limit-presets">
            {accounting.automatic ? (
              <button
                key="automatic"
                type="button"
                className={`limit-preset${reset ? " on" : ""}`}
                onClick={() => setReset(true)}
              >
                Automatic ({formatTokens(accounting.automatic.context)})
              </button>
            ) : null}
            {PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className={`limit-preset${!reset && parsed === preset.tokens ? " on" : ""}`}
                onClick={() => {
                  setReset(false);
                  setText(preset.tokens.toLocaleString());
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
          {/* Say which scope owns the number before offering the choice of scopes:
              the two are not always the same, and a save in the wrong one looks
              exactly like a save that was ignored. */}
          <p className="ctx-hint">
            {accounting.conversationOwnsWindow
              ? "This conversation carries its own window, so it is the one a save moves."
              : `This conversation follows the ${accounting.typedScope === "agent" ? "agent's" : "model's"} size, so a save here is what it gets.`}
          </p>
          <ul className="menu-list">
            <li>
              <button
                type="button"
                className={`menu-row${scope === "conversation" ? " selected" : ""}`}
                onClick={() => setScope("conversation")}
                aria-pressed={scope === "conversation"}
              >
                <span className="menu-row-text">
                  <span className="menu-row-title">This conversation only</span>
                </span>
                {scope === "conversation" ? <Icon name="check" className="menu-row-check" /> : null}
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`menu-row${scope === "agent" ? " selected" : ""}`}
                onClick={() => setScope("agent")}
                aria-pressed={scope === "agent"}
              >
                <span className="menu-row-text">
                  <span className="menu-row-title">All of this agent&apos;s conversations</span>
                </span>
                {scope === "agent" ? <Icon name="check" className="menu-row-check" /> : null}
              </button>
            </li>
          </ul>
          <p className="limit-warning">
            Set this to the context your server actually gives one request (llama.cpp: n_ctx per
            slot). Too high and requests fail instead of compacting.
          </p>
          {invalid ? <p className="small bad">{invalid}</p> : null}
          {message?.tone === "bad" ? <p className="small bad">{message.text}</p> : null}
          <div className="limit-actions">
            <button
              type="button"
              className="button ghost"
              onClick={() => setEditing(false)}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button"
              onClick={() => void save()}
              disabled={busy || invalid !== null}
            >
              {busy ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      ) : null}

      {message && (!editing || message.tone === "ok") && !invalid ? (
        <p className={`small ${message.tone === "ok" ? "ok" : "bad"} ctx-message`}>
          {message.text}
        </p>
      ) : null}
    </Sheet>
  );
}
