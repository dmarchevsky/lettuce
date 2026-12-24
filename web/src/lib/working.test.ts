import { describe, expect, test } from "bun:test";
import type { TranscriptEntry } from "./messages.ts";
import type { QueuedItem } from "./queue-actions.ts";
import type { LiveSubagent } from "./subagents.ts";
import {
  deriveWorking,
  describeTool,
  drainingQueueCount,
  formatElapsed,
  middleEllipsis,
  STALL_AFTER_MS,
} from "./working.ts";

let seq = 0;
function entry(
  partial: Partial<TranscriptEntry> & { kind: TranscriptEntry["kind"] },
): TranscriptEntry {
  seq += 1;
  return {
    id: partial.id ?? `e${seq}`,
    date: "2026-01-01T00:00:00Z",
    seenAt: seq,
    text: "",
    ...partial,
    kind: partial.kind,
  };
}

function queued(paused: boolean): QueuedItem {
  return {
    id: `q${paused}`,
    content: "next thing",
    raw: "next thing",
    clientMessageId: `c${paused}`,
    source: "user",
    paused,
  };
}

const base = {
  processing: true,
  stopping: false,
  cwd: "/work/agent",
  now: 100_000,
  turnStartedAt: 40_000,
  lastActivityAt: 99_000,
};

describe("formatElapsed", () => {
  test("seconds and minutes", () => {
    expect(formatElapsed(42_000)).toBe("0:42");
    expect(formatElapsed(250_000)).toBe("4:10");
    expect(formatElapsed(3_723_000)).toBe("1:02:03");
    expect(formatElapsed(-5)).toBe("0:00");
  });
});

describe("middleEllipsis", () => {
  test("keeps the tail", () => {
    expect(middleEllipsis("short/path.ts", 40)).toBe("short/path.ts");
    expect(middleEllipsis("a".repeat(50), 11)).toBe(`${"a".repeat(5)}…${"a".repeat(5)}`);
  });
});

describe("deriveWorking", () => {
  test("idle means no line", () => {
    expect(deriveWorking({ ...base, processing: false, entries: [], queue: [] })).toBeNull();
  });

  // The delegated-child branch: a running Task/Agent call plus this scope's live
  // snapshots (`lib/subagents.ts`). Snapshots are the only live source of a child's
  // tool calls — they never arrive as transcript frames.
  describe("delegated child activity", () => {
    const task = entry({
      kind: "tool_call",
      toolName: "Task",
      toolArgs: '{"title":"research flights"}',
      toolCallId: "tc_1",
    });
    const child = (over: Partial<LiveSubagent> = {}): LiveSubagent => ({
      status: "running",
      subagentType: "general-purpose",
      description: "research flights",
      toolCalls: [{ name: "Bash", args: '{"command":"bun test bff"}' }],
      progress: [],
      totalTokens: 12_000,
      durationMs: 192_000,
      ...over,
    });

    test("the single running child rides the delegation line", () => {
      const snap = deriveWorking({
        ...base,
        entries: [task],
        queue: [],
        liveSubagents: { s1: child() },
      });
      expect(snap?.verb).toBe("Subagent:");
      expect(snap?.object).toBe("research flights · bun test bff");
      expect(snap?.childTokens).toBe(12_000);
    });

    test("a Handoff grows the child's line the same way", () => {
      const snap = deriveWorking({
        ...base,
        entries: [
          entry({
            kind: "tool_call",
            toolName: "Handoff",
            toolArgs: '{"harness":"codex","title":"research flights"}',
            toolCallId: "tc_1",
          }),
        ],
        queue: [],
        liveSubagents: { s1: child({ subagentType: "codex" }) },
      });
      expect(snap?.verb).toBe("Codex:");
      expect(snap?.object).toBe("research flights · bun test bff");
    });

    test("the exact tool_call_id match wins over another running child", () => {
      const snap = deriveWorking({
        ...base,
        entries: [task],
        queue: [],
        liveSubagents: {
          s1: child({ toolCallId: "tc_other", description: "other" }),
          s2: child({ toolCallId: "tc_1", description: "research flights" }),
        },
      });
      expect(snap?.object).toBe("research flights · bun test bff");
    });

    test("a child between tools says thinking", () => {
      const snap = deriveWorking({
        ...base,
        entries: [task],
        queue: [],
        liveSubagents: { s1: child({ toolCalls: [], totalTokens: 0 }) },
      });
      expect(snap?.object).toBe("research flights · thinking");
      expect(snap?.childTokens).toBeUndefined();
    });

    test("an ambiguous delegation shows no child", () => {
      const snap = deriveWorking({
        ...base,
        entries: [task],
        queue: [],
        liveSubagents: { s1: child(), s2: child() },
      });
      expect(snap?.object).toBe("research flights");
      expect(snap?.childTokens).toBeUndefined();
    });

    test("a running child next to a non-delegating tool is left out", () => {
      const snap = deriveWorking({
        ...base,
        entries: [entry({ kind: "tool_call", toolName: "Bash", toolArgs: '{"command":"make"}' })],
        queue: [],
        liveSubagents: { s1: child() },
      });
      expect(snap?.verb).toBe("Run");
      expect(snap?.childTokens).toBeUndefined();
    });

    test("an idle-waiting turn with one running child shows the child", () => {
      // The real shape: Task returns immediately ("Backgrounded") and the parent's
      // turn spends the wait Thinking — the line has to carry the child there.
      const snap = deriveWorking({
        ...base,
        entries: [],
        queue: [],
        liveSubagents: { s1: child() },
      });
      expect(snap?.state).toBe("thinking");
      expect(snap?.verb).toBe("Subagent:");
      expect(snap?.object).toBe("research flights · bun test bff");
      expect(snap?.childTokens).toBe(12_000);
    });

    test("writing still outranks a running child", () => {
      const snap = deriveWorking({
        ...base,
        entries: [entry({ kind: "assistant", streaming: true, text: "almost done" })],
        queue: [],
        liveSubagents: { s1: child() },
      });
      expect(snap?.state).toBe("writing");
    });

    test("no running child: the line waits for the model", () => {
      const snap = deriveWorking({
        ...base,
        entries: [],
        queue: [],
        liveSubagents: { s1: child({ status: "pending" }) },
      });
      expect(snap?.verb).toBe("Waiting for model");
      expect(snap?.object).toBeUndefined();
    });
  });

  test("a running /compact fills the line with no turn in flight", () => {
    // Nothing streams, no tool runs, usage is the previous turn's: the compact
    // marker alone has to be enough, or the composer looks free while the
    // harness is mid-summary.
    const snap = deriveWorking({
      ...base,
      processing: false,
      compactStartedAt: Date.now() - 42_000,
      entries: [],
      queue: [],
    });
    expect(snap?.state).toBe("compacting");
    expect(snap?.verb).toBe("Compacting");
    expect(snap?.icon).toBeNull();
  });

  test("stopping outranks everything", () => {
    const snap = deriveWorking({
      ...base,
      stopping: true,
      entries: [entry({ kind: "tool_call", toolName: "Bash" })],
      queue: [],
    });
    expect(snap?.state).toBe("stopping");
    expect(snap?.verb).toBe("Stopping…");
  });

  test("bare processing reads as waiting for the model", () => {
    // Nothing arrived yet: no tool, no text. That is prefill until proven
    // otherwise — the old "Thinking" claimed output the model had not started.
    const snap = deriveWorking({ ...base, entries: [], queue: [] });
    expect(snap?.state).toBe("waiting-model");
    expect(snap?.verb).toBe("Waiting for model");
  });

  test("a streaming assistant entry reads as writing", () => {
    const snap = deriveWorking({
      ...base,
      entries: [entry({ kind: "assistant", streaming: true, text: "the answer" })],
      queue: [],
    });
    expect(snap?.state).toBe("writing");
  });

  test("an unanswered tool call is the activity", () => {
    const snap = deriveWorking({
      ...base,
      entries: [
        entry({
          kind: "tool_call",
          toolName: "Read",
          toolCallId: "c1",
          toolArgs: JSON.stringify({ file_path: "/work/agent/docker/compose.yml" }),
        }),
      ],
      queue: [],
    });
    expect(snap?.state).toBe("tool");
    expect(snap?.verb).toBe("Read");
    expect(snap?.object).toBe("docker/compose.yml");
    expect(snap?.icon).toBe("file");
  });

  test("a returned tool call no longer shows; the newest open one wins", () => {
    const snap = deriveWorking({
      ...base,
      entries: [
        entry({
          kind: "tool_call",
          toolName: "Read",
          toolCallId: "c1",
          toolArgs: JSON.stringify({ file_path: "/work/agent/a.ts" }),
        }),
        entry({ kind: "tool_return", toolCallId: "c1" }),
        entry({
          kind: "tool_call",
          toolName: "Bash",
          toolCallId: "c2",
          toolArgs: JSON.stringify({ command: "docker compose build" }),
        }),
      ],
      queue: [],
    });
    expect(snap?.state).toBe("tool");
    expect(snap?.verb).toBe("Run");
    expect(snap?.object).toBe("docker compose build");
  });

  test("a tool call arriving as approval_request is still a tool", () => {
    // The live wire shape: upstream sends every tool call as
    // `approval_request_message`, whether or not it needed approving. A grammar
    // that only knows the history kind `tool_call` is blind to the running
    // tool on a live turn — the exact miss behind "Thinking" during tool calls.
    const snap = deriveWorking({
      ...base,
      entries: [
        entry({
          kind: "approval_request",
          toolName: "Bash",
          toolCallId: "toolu_9",
          toolArgs: JSON.stringify({ command: "sleep 5" }),
        }),
      ],
      queue: [],
    });
    expect(snap?.state).toBe("tool");
    expect(snap?.verb).toBe("Run");
    expect(snap?.object).toBe("sleep 5");
  });

  test("a stale streaming flag on an older entry does not claim the phase", () => {
    // Mid-turn, a streamed entry keeps its `streaming` flag until the turn
    // settles; only the NEWEST entry says what is happening now. A settled
    // tool return after a reasoning block must read as the wait for the next
    // step, not as the reasoning block still thinking.
    const snap = deriveWorking({
      ...base,
      entries: [
        entry({ kind: "reasoning", streaming: true, text: "plan the call" }),
        entry({ kind: "tool_return", toolCallId: "toolu_9", text: "done" }),
      ],
      queue: [],
    });
    expect(snap?.state).toBe("waiting-model");
    // And while that same stale reasoning flag sits under a running tool, the
    // tool wins — the newest entry decides, and "Thinking" may not claim a turn
    // that is busy in Bash.
    const withTool = deriveWorking({
      ...base,
      entries: [
        entry({ kind: "reasoning", streaming: true, text: "plan the call" }),
        entry({
          kind: "approval_request",
          toolName: "Bash",
          toolCallId: "toolu_9",
          toolArgs: JSON.stringify({ command: "make" }),
        }),
      ],
      queue: [],
    });
    expect(withTool?.state).toBe("tool");
  });

  test("subagent tool calls are not this turn's activity", () => {
    const snap = deriveWorking({
      ...base,
      entries: [entry({ kind: "tool_call", toolName: "Bash", subagentId: "s1" })],
      queue: [],
    });
    expect(snap?.state).toBe("waiting-model");
  });

  test("a codex Task names the worker", () => {
    const snap = deriveWorking({
      ...base,
      entries: [
        entry({
          kind: "tool_call",
          toolName: "Task",
          toolCallId: "c1",
          toolArgs: JSON.stringify({ subagent_type: "codex", title: "fix flaky test" }),
        }),
      ],
      queue: [],
    });
    expect(snap?.verb).toBe("Codex:");
    expect(snap?.object).toBe("fix flaky test");
  });

  test("a codex Handoff names the worker too (0.34.90's launcher split)", () => {
    const snap = deriveWorking({
      ...base,
      entries: [
        entry({
          kind: "tool_call",
          toolName: "Handoff",
          toolCallId: "c1",
          toolArgs: JSON.stringify({ harness: "codex", title: "fix flaky test" }),
        }),
      ],
      queue: [],
    });
    expect(snap?.verb).toBe("Codex:");
    expect(snap?.object).toBe("fix flaky test");
  });

  test("a Handoff with no harness is a plain subagent line", () => {
    const snap = deriveWorking({
      ...base,
      entries: [
        entry({
          kind: "tool_call",
          toolName: "Handoff",
          toolCallId: "c1",
          toolArgs: JSON.stringify({ title: "research flights" }),
        }),
      ],
      queue: [],
    });
    expect(snap?.verb).toBe("Subagent:");
    expect(snap?.object).toBe("research flights");
  });

  test("a launch with no title falls back to the task text (0.34.103 keys)", () => {
    const snap = deriveWorking({
      ...base,
      entries: [
        entry({
          kind: "tool_call",
          toolName: "Handoff",
          toolCallId: "c1",
          toolArgs: JSON.stringify({ harness: "codex", task: "rebuild the index" }),
        }),
      ],
      queue: [],
    });
    expect(snap?.verb).toBe("Codex:");
    expect(snap?.object).toBe("rebuild the index");
  });

  test("a stored pre-rename launch still renders (retired description key)", () => {
    const snap = deriveWorking({
      ...base,
      entries: [
        entry({
          kind: "tool_call",
          toolName: "Handoff",
          toolCallId: "c1",
          toolArgs: JSON.stringify({ harness: "codex", description: "fix flaky test" }),
        }),
      ],
      queue: [],
    });
    expect(snap?.verb).toBe("Codex:");
    expect(snap?.object).toBe("fix flaky test");
  });

  test("silence with nothing running is a stall; a running tool never stalls", () => {
    const silent = {
      ...base,
      now: 400_000,
      turnStartedAt: 50_000,
      lastActivityAt: 50_000,
      entries: [],
      queue: [],
    };
    expect(deriveWorking(silent)?.state).toBe("stall");

    const tool = entry({
      kind: "tool_call",
      toolName: "Bash",
      toolCallId: "c1",
      toolArgs: JSON.stringify({ command: "docker compose build app-server" }),
    });
    expect(deriveWorking({ ...silent, entries: [tool] })?.state).toBe("tool");

    const stalled = deriveWorking({
      ...silent,
      entries: [
        entry({ kind: "tool_call", toolName: "web_search", toolCallId: "c9" }),
        entry({ kind: "tool_return", toolCallId: "c9" }),
      ],
    });
    expect(stalled?.state).toBe("stall");
    expect(stalled?.lastSeen).toBe("web_search");
    // The stall branch of `WorkingLine` already draws the warning triangle in
    // the leading slot; an icon here drew it a second time.
    expect(stalled?.icon).toBeNull();
  });

  test("a confirmed model call waits quietly: silence is prefill, not a stall", () => {
    // The witness: the app-server's loop status says this step is a model call.
    // Then any length of silence reads as "Waiting for model", never amber —
    // a cold local prefill legitimately runs minutes with zero frames.
    const prefill = deriveWorking({
      ...base,
      modelCallActive: true,
      now: 400_000,
      turnStartedAt: 50_000,
      lastActivityAt: 50_000,
      entries: [],
      queue: [],
    });
    expect(prefill?.state).toBe("waiting-model");
    expect(prefill?.verb).toBe("Waiting for model");
    // However long it runs. Escalating a healthy prefill to amber was the bug.
    const longPrefill = deriveWorking({
      ...base,
      modelCallActive: true,
      lastActivityAt: 100_000 - 600_000,
      entries: [],
      queue: [],
    });
    expect(longPrefill?.state).toBe("waiting-model");
    // A witnessed step is still a step: a running tool or streaming text keeps
    // its own state — the witness only changes what pure silence means.
    const tool = entry({
      kind: "tool_call",
      toolName: "Bash",
      toolCallId: "c1",
      toolArgs: JSON.stringify({ command: "bun run build" }),
    });
    expect(
      deriveWorking({ ...base, modelCallActive: true, entries: [tool], queue: [] })?.state,
    ).toBe("tool");
    const streamed = entry({ kind: "assistant", streaming: true, text: "hello" });
    expect(
      deriveWorking({
        ...base,
        modelCallActive: true,
        entries: [streamed],
        queue: [],
        now: 400_000,
        turnStartedAt: 50_000,
        lastActivityAt: 50_000,
      })?.state,
    ).toBe("writing");
    // Silence with nothing running waits from the first second, witnessed or
    // not — the witness only decides whether the amber may ever light.
    expect(deriveWorking({ ...base, modelCallActive: true, entries: [], queue: [] })?.state).toBe(
      "waiting-model",
    );
  });

  test("without the witness the stall keeps its amber at the full wait", () => {
    // No loop status seen this turn (or the loop says something else): the
    // amber stall at STALL_AFTER_MS — five minutes now, not the old minute.
    const unconfirmed = deriveWorking({
      ...base,
      modelCallActive: false,
      now: 400_000,
      turnStartedAt: 50_000,
      lastActivityAt: 50_000,
      entries: [],
      queue: [],
    });
    expect(unconfirmed?.state).toBe("stall");
    expect(unconfirmed?.verb).toBe("No activity");
  });

  test("silence with no witness reads Waiting for model from the first second", () => {
    // The old grammar claimed "Thinking" for a prefill and only admitted
    // "Waiting for model" after a minute of suspected stall. A local prefill
    // legitimately runs minutes, so silence with nothing running says what it
    // is immediately, and nothing about it reads as failure.
    const just = deriveWorking({ ...base, modelCallActive: false, entries: [], queue: [] });
    expect(just?.state).toBe("waiting-model");
    expect(just?.verb).toBe("Waiting for model");
  });

  test("amber only after five minutes of unconfirmed silence", () => {
    const four = deriveWorking({
      ...base,
      modelCallActive: false,
      now: 400_000,
      turnStartedAt: 101_001,
      lastActivityAt: 101_001,
      entries: [],
      queue: [],
    });
    expect(four?.state).toBe("waiting-model");
    const five = deriveWorking({
      ...base,
      modelCallActive: false,
      now: STALL_AFTER_MS + 100_000,
      turnStartedAt: 99_999,
      lastActivityAt: 99_999,
      entries: [],
      queue: [],
    });
    expect(five?.state).toBe("stall");
    // A witnessed call never lights the amber, however long it runs.
    expect(
      deriveWorking({
        ...base,
        modelCallActive: true,
        now: 400_000,
        turnStartedAt: 50_000,
        lastActivityAt: 50_000,
        entries: [],
        queue: [],
      })?.state,
    ).toBe("waiting-model");
  });

  test("the stall names the last tool by its live wire kind", () => {
    // "last: <tool>" after the full unconfirmed wait: upstream's tool call is
    // the approval_request kind, so naming the last thing must read both kinds
    // — "last: the model" over a dead Bash call blames the wrong half.
    const stuck = deriveWorking({
      ...base,
      modelCallActive: false,
      now: 400_000,
      turnStartedAt: 50_000,
      lastActivityAt: 50_000,
      entries: [
        entry({
          kind: "approval_request",
          toolName: "web_search",
          toolCallId: "toolu_7",
          toolArgs: "{}",
        }),
        entry({ kind: "tool_return", toolCallId: "toolu_7", text: "done" }),
      ],
      queue: [],
    });
    expect(stuck?.state).toBe("stall");
    expect(stuck?.lastSeen).toBe("web_search");
  });

  test("stopping the stall clock on any recent frame", () => {
    const fresh = deriveWorking({ ...base, entries: [], queue: [], lastActivityAt: 99_999 });
    expect(fresh?.state).toBe("waiting-model");
  });

  test("a send onto an idle conversation does not inherit the idle gap as a stall", () => {
    // The bug: the last frame was the previous turn's, minutes before this
    // send; the stale clock lit `No activity 1:16` the moment the message
    // went out, and only cleared when the model's first token arrived.
    const justSent = deriveWorking({
      ...base,
      lastActivityAt: base.now - 76_000,
      turnStartedAt: base.now - 5_000,
      entries: [],
      queue: [],
    });
    expect(justSent?.state).toBe("waiting-model");
    // And once the full unconfirmed wait really belongs to this turn, the watch
    // lights again.
    const reallyStuck = deriveWorking({
      ...base,
      now: 500_000,
      lastActivityAt: 190_000,
      turnStartedAt: 186_000,
      entries: [],
      queue: [],
    });
    expect(reallyStuck?.state).toBe("stall");
  });
});

describe("drainingQueueCount", () => {
  test("paused items do not count", () => {
    expect(drainingQueueCount([queued(false), queued(true), queued(false)])).toBe(2);
  });
});

describe("describeTool", () => {
  test("reads a CodeMode call as a script", () => {
    const snap = describeTool(
      entry({
        kind: "tool_call",
        toolName: "CodeMode",
        toolArgs: '{"code":"// draft replies for today\'s inbox\\nconst x = 1;"}',
      }),
      null,
    );
    expect(snap.verb).toBe("Script");
    expect(snap.icon).toBe("braces");
    expect(snap.object).toBe("draft replies for today's inbox");
  });

  test("reads a CodeModeWait call as the same kind of work", () => {
    const snap = describeTool(
      entry({ kind: "tool_call", toolName: "CodeModeWait", toolArgs: '{"task_id":"codemode-3"}' }),
      null,
    );
    expect(snap.verb).toBe("Script");
    expect(snap.object).toBe("codemode-3");
    expect(snap.mono).toBe(true);
  });

  test("reads a TrustWorkspace call as one short ask", () => {
    const call = entry({ kind: "tool_call", toolName: "TrustWorkspace", toolArgs: "{}" });
    const snap = describeTool(call, null);
    expect(snap.verb).toBe("Trust");
    expect(snap.icon).toBe("shield");
    expect(snap.object).toBe("this workspace");
    expect(snap.mono).toBeFalsy();
  });
});
