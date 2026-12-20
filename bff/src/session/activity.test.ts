import { describe, expect, test } from "bun:test";
import type { WsProtocolMessage } from "@letta-ai/letta-code/app-server-protocol";
import { ActivityTracker } from "./activity.ts";

const scope = { agent_id: "agent-1", conversation_id: "conv-1" };

function status(isProcessing: boolean, runtime: unknown = scope): WsProtocolMessage {
  return {
    type: "update_device_status",
    runtime,
    device_status: { is_processing: isProcessing },
  } as unknown as WsProtocolMessage;
}

function finished(runtime: unknown = scope): WsProtocolMessage {
  return { type: "turn_finished", runtime, turn_id: "t", stop_reason: "end_turn" } as never;
}

/** A tracker whose clock the test advances by hand, so start times are exact. */
function trackerAt(start: number): { tracker: ActivityTracker; advance: (ms: number) => void } {
  let t = start;
  return {
    tracker: new ActivityTracker(() => t),
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("ActivityTracker", () => {
  test("a processing status marks the scope active, and reports the change once", () => {
    const { tracker } = trackerAt(1000);
    expect(tracker.observe(status(true))).toBe(true);
    expect(tracker.observe(status(true))).toBe(false);
    expect(tracker.snapshot()).toEqual([{ ...scope, started_at: 1000 }]);
  });

  test("an idle status or turn_finished clears it", () => {
    const { tracker } = trackerAt(1000);
    tracker.observe(status(true));
    expect(tracker.observe(status(false))).toBe(true);
    expect(tracker.snapshot()).toEqual([]);

    tracker.observe(status(true));
    expect(tracker.observe(finished())).toBe(true);
    expect(tracker.snapshot()).toEqual([]);
  });

  test("scopes are tracked independently", () => {
    const { tracker } = trackerAt(1000);
    const other = { agent_id: "agent-2", conversation_id: "conv-9" };
    tracker.observe(status(true));
    tracker.observe(status(true, other));
    tracker.observe(finished());
    expect(tracker.snapshot()).toEqual([{ ...other, started_at: 1000 }]);
  });

  test("unscoped and unrelated frames are ignored", () => {
    const { tracker } = trackerAt(1000);
    expect(tracker.observe(status(true, null))).toBe(false);
    expect(tracker.observe({ type: "update_queue", runtime: scope } as never)).toBe(false);
    expect(tracker.snapshot()).toEqual([]);
  });

  test("clear reports whether anything was dropped", () => {
    const { tracker } = trackerAt(1000);
    expect(tracker.clear()).toBe(false);
    tracker.observe(status(true));
    expect(tracker.clear()).toBe(true);
    expect(tracker.snapshot()).toEqual([]);
  });
});

describe("the turn's start time", () => {
  test("a scope that turns processing carries a start time", () => {
    const { tracker } = trackerAt(5_000);
    tracker.observe(status(true));
    expect(tracker.snapshot()[0]?.started_at).toBe(5_000);
  });

  test("the start survives later frames and drops when the turn ends", () => {
    const { tracker, advance } = trackerAt(5_000);
    tracker.observe(status(true));
    const start = tracker.snapshot()[0]?.started_at;
    // The queue seam re-asserts processing mid-turn; the first flip owns the clock.
    advance(60_000);
    tracker.observe(status(true));
    expect(tracker.snapshot()[0]?.started_at).toBe(start);
    // A queued follow-up's own turn: idle first (or a finish), then processing again.
    tracker.observe(finished());
    tracker.observe(status(true));
    expect(tracker.snapshot()[0]?.started_at).not.toBe(start);
  });
});

describe("dropping a scope", () => {
  test("a scope the app-server reports as processing is active", () => {
    const { tracker } = trackerAt(1000);
    expect(tracker.observe(status(true))).toBe(true);
    expect(tracker.snapshot()).toEqual([{ ...scope, started_at: 1000 }]);
    // A device with this conversation closed still sees it: the set is the whole app-server's,
    // which is why the delete refusal can see a cron or Telegram turn nobody has open.
    expect(tracker.forget("agent-1::conv-1")).toBe(true);
    expect(tracker.snapshot()).toEqual([]);
    expect(tracker.forget("agent-1::conv-1")).toBe(false);
  });
});
