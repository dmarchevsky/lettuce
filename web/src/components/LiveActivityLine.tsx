import { useEffect, useRef, useState } from "react";
import type { TranscriptEntry } from "../lib/messages.ts";
import type { QueuedItem } from "../lib/queue-actions.ts";
import type { LiveSubagent } from "../lib/subagents.ts";
import { formatTokens, type TurnUsage } from "../lib/usage.ts";
import {
  createSpeedStore,
  deriveWorking,
  drainingQueueCount,
  formatElapsed,
  sampleSpeed,
  streamingChars,
} from "../lib/working.ts";
import { Icon, type IconName } from "./Icon.tsx";

interface Props {
  entries: readonly TranscriptEntry[];
  queue: readonly QueuedItem[];
  cwd: string | null;
  stopping: boolean;
  turnStartedAt: number | null;
  lastActivityAt: number | null;
  /** When a running `/compact` began; null when none is. See `lib/working.ts`. */
  compactStartedAt: number | null;
  usage: TurnUsage | null;
  /**
   * The app-server says this turn is inside a model call right now; see
   * `modelCallActive` in `lib/working.ts`. Renders the neutral waiting face.
   */
  modelCallActive: boolean;
  /** This scope's live subagent snapshots; see `lib/working.ts`. */
  liveSubagents: Record<string, LiveSubagent>;
  onAbort: () => void;
}

/** Names this component can draw; the working map stays free of Icon imports. */
const KNOWN_ICONS = new Set<string>([
  "file",
  "edit",
  "terminal",
  "search",
  "globe",
  "folder",
  "task",
  "model",
  "memory",
  "history",
  "chats",
  "branch",
  "warning",
]);

/** One parameter in the right-hand cluster; `wide` survives only ≥701px. */
interface Metric {
  key: string;
  text: string;
  wide?: boolean;
}

/** The phone/desktop split, as one media query — see the wide-metric note. */
function useIsNarrow(): boolean {
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 700px)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 700px)");
    const onChange = () => setNarrow(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

/**
 * The transcript's live activity line: what the agent is doing, how long it has
 * been at it, and how fast it is going. One grammar for every phase —
 * `lib/working.ts` derives the state and words it; this only renders the
 * slots and ticks the clock once a second so the elapsed moves even when no
 * frame arrives.
 *
 * It is the head of the live steps fold (see `MessageList.tsx`), or a
 * standalone row at the transcript's end when the turn has produced no fold
 * yet — and `/compact` always takes that path, the one thing the harness does
 * with no turn in flight.
 *
 * The right-hand cluster rides the right edge at every width; a metric is
 * dropped narrow→wide in a fixed order (step count and the queue echo are
 * desktop-only) so the phone line stays `activity · tok/s · elapsed`.
 */
export function LiveActivityLine({
  entries,
  queue,
  cwd,
  stopping,
  turnStartedAt,
  lastActivityAt,
  compactStartedAt,
  usage,
  modelCallActive,
  liveSubagents,
  onAbort,
}: Props) {
  const [now, setNow] = useState(() => Date.now());
  const speedStoreRef = useRef(createSpeedStore());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const narrow = useIsNarrow();

  const snap = deriveWorking({
    processing: true,
    stopping,
    entries,
    queue,
    cwd,
    now,
    turnStartedAt,
    lastActivityAt,
    compactStartedAt,
    modelCallActive,
    liveSubagents,
  });
  if (!snap) return null;

  const generating = snap.state === "thinking" || snap.state === "writing";
  const speed = generating
    ? sampleSpeed(speedStoreRef.current, streamingChars(entries), true)
    : null;
  // A compaction owns its own clock: no turn is in flight, so the turn's would
  // be the previous turn's start. Every other phase shows the whole turn's
  // elapsed — including "Waiting for model", where the honest number is how
  // long this turn has been running, not how long the last frame was.
  const elapsed = formatElapsed(
    snap.state === "compacting" ? now - (compactStartedAt ?? now) : now - (turnStartedAt ?? now),
  );
  const queued = drainingQueueCount(queue);

  const metrics: Metric[] = [];
  if (generating && speed !== null)
    metrics.push({ key: "rate", text: `${Math.round(speed)} tok/s` });
  if (generating && usage && usage.completionTokens >= 100) {
    metrics.push({ key: "tok", text: `+${formatTokens(usage.completionTokens)} tok`, wide: true });
  }
  // A compaction is not a step of this turn, and the usage on screen is the
  // previous turn's — its step count would be a coincidence.
  if (snap.state !== "thinking" && snap.state !== "compacting" && usage && usage.steps > 1) {
    metrics.push({ key: "step", text: `step ${usage.steps}`, wide: true });
  }
  // A delegated child's own tokens; the turn's usage belongs to the parent only.
  if (snap.childTokens) {
    metrics.push({ key: "child", text: `${formatTokens(snap.childTokens)} tok`, wide: true });
  }
  if (queued > 0) metrics.push({ key: "queue", text: `queue +${queued}`, wide: true });
  const visible = narrow ? metrics.filter((m) => !m.wide) : metrics;

  return (
    <div
      className={`working-line state-${snap.state}${snap.state === "stall" ? " warn" : ""}`}
      role="status"
    >
      {snap.state === "stall" ? (
        <span className="wl-glyph" aria-hidden="true">
          <Icon name="warning" />
        </span>
      ) : (
        <span
          className={`working-dots${snap.state === "stopping" ? " still" : ""}`}
          aria-hidden="true"
        >
          <i />
          <i />
          <i />
        </span>
      )}
      {/* Fixed slot: the text starts in the same place with or without an icon. */}
      <span className="wl-ico" aria-hidden="true">
        {snap.icon && KNOWN_ICONS.has(snap.icon) ? <Icon name={snap.icon as IconName} /> : null}
      </span>
      {snap.state === "stall" ? (
        <span className="wl-act">
          No activity {formatElapsed(now - Math.max(lastActivityAt ?? 0, turnStartedAt ?? 0))}
          <span className="wl-sep"> · </span>last: {snap.lastSeen}
        </span>
      ) : (
        <span className="wl-act">
          {snap.verb}
          {snap.object ? (
            <>
              {" "}
              <span className={`wl-obj${snap.mono ? " mono" : ""}`}>{snap.object}</span>
            </>
          ) : null}
        </span>
      )}
      {snap.state === "stall" ? (
        <button type="button" className="wl-stop" onClick={onAbort}>
          Stop
        </button>
      ) : (
        <span className="wl-right">
          {visible.map((m) => (
            <span key={m.key} className="wl-stat">
              <span className="wl-sep">· </span>
              {m.text}
            </span>
          ))}
          {snap.state !== "stopping" ? (
            <span className="wl-stat">
              <span className="wl-sep">· </span>
              {elapsed}
            </span>
          ) : null}
        </span>
      )}
    </div>
  );
}
