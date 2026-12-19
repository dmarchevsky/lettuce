import type { AskUserQuestionResponse } from "@letta-ai/letta-code/ask-user-question";
import {
  type CSSProperties,
  memo,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { formatBytes } from "../lib/attachments.ts";
import { claudeSessionInTaskText, fetchClaudeRuns } from "../lib/claude.ts";
import { copyText } from "../lib/clipboard.ts";
import { codexThreadInTaskText, fetchCodexRuns } from "../lib/codex.ts";
import { collectFileTokens } from "../lib/file-links.ts";
import { fullSizeSources } from "../lib/generated-images.ts";
import {
  groupTranscript,
  isNarration,
  pendingCompactStartedAt,
  type TranscriptEntry,
  type TranscriptFile,
  type TranscriptItem,
} from "../lib/messages.ts";
import type { QueuedItem } from "../lib/queue-actions.ts";
import { resolveLiveWorkerRun, workerKindOf } from "../lib/run-link.ts";
import type { LiveSubagent } from "../lib/subagents.ts";
import { formatEntryTime, formatEntryTimeFull } from "../lib/timestamps.ts";
import { parseToolArgs, summarizeToolCall } from "../lib/tool-summary.ts";
import type { TurnUsage } from "../lib/usage.ts";
import { formatElapsed, isDelegationTool } from "../lib/working.ts";
import { type FileLinks, useFileLinks } from "../state/use-file-links.ts";
import type { SessionApi } from "../state/use-session.ts";
import { ChannelSendCard } from "./ChannelSendCard.tsx";
import { ClaudeRunSheet } from "./ClaudeRunSheet.tsx";
import { CodexRunSheet } from "./CodexRunSheet.tsx";
import { Icon } from "./Icon.tsx";
import { ImageStrip } from "./ImageStrip.tsx";
import { LiveActivityLine } from "./LiveActivityLine.tsx";
import { Markdown } from "./Markdown.tsx";
import { PiRunCard } from "./PiRunCard.tsx";
import { QuestionCard } from "./QuestionCard.tsx";
import { SubagentTranscriptSheet } from "./SubagentTranscriptSheet.tsx";
import { toast } from "./Toast.tsx";

interface Props {
  entries: TranscriptEntry[];
  processing: boolean;
  /** History for this conversation is in flight: say so instead of "no messages". */
  historyLoading?: boolean;
  /**
   * Only the newest messages are loaded; older ones are a click away. The wall row
   * is what keeps a partial transcript from reading as a complete one.
   */
  historyPartial?: boolean;
  /** An older page is on its way, so the wall shows its busy state. */
  historyLoadingOlder?: boolean;
  /**
   * Older messages exist but the cursor stopped answering, so the wall says the
   * older end did not answer rather than offering a button that fetches the same
   * page again forever.
   */
  historyStalled?: boolean;
  /** How many messages were fetched; what the wall counts out. */
  historyLoaded?: number;
  /** Bumped once per older page landed — what the scroll anchor is held on. */
  olderPages?: number;
  /** Fetch the next page of older messages. */
  onLoadOlder?: () => void;
  session: SessionApi;
  /** The runtime's working directory, used to shorten paths in tool summaries. */
  cwd: string | null;
  /** Open a workspace file the agent linked, in the app's file viewer. */
  onOpenFile: (path: string) => void;
  /**
   * Open a remote-pi session the transcript dispatched, in the pane. The card
   * hands back the session it learned from the run's facts, so a caller holding
   * only a run id still lands on the whole session.
   */
  onOpenPiRun: (runId: string, session: string | null) => void;
  /** Label entries with their time; toggled in the filter sheet. */
  showTimestamps: boolean;
  /**
   * Compact (the default): a live run stays folded to its single activity
   * line; off, it streams one step per row as before. The Filter sheet's one
   * Display switch.
   */
  compactSteps: boolean;
  /** A stop was accepted but the turn has not ended yet. */
  stopping: boolean;
  /** --- The live line's clocks and metrics; see `LiveActivityLine.tsx`. --- */
  turnStartedAt: number | null;
  lastActivityAt: number | null;
  usage: TurnUsage | null;
  /** The turn's patient witness; see `modelCallActive` in `lib/working.ts`. */
  modelCallActive: boolean;
  /** The queued items the line's `queue +N` echo counts. */
  queue: readonly QueuedItem[];
  /** Stop the live turn — the amber stall's one affordance. */
  onAbort: () => void;
  /** "Edit" on your last message: put its text back in the composer. Stable. */
  onEditMessage: (text: string) => void;
  /**
   * Send an undelivered message again, under the id it already went out under — so the app-server's own
   * de-dupe decides whether it runs. Wired to `use-conversation`'s `resendMessage`; the row only offers it
   * for an entry the BFF said was not delivered.
   */
  onResendMessage?: (clientMessageId: string) => void;
  /** Send an AskUserQuestion answer (or dismissal) as an ordinary user message. */
  onAnswerQuestion: (response: AskUserQuestionResponse) => void;
  /** This scope's live subagent snapshots; what makes a running Task row openable. */
  liveSubagents?: Record<string, LiveSubagent>;
  /** Scopes the runs listings that worker links resolve against. */
  agentId?: string | null;
  /** Stop a running child (`subagent_stop`); resolves to an error string or null. */
  onStopSubagent?: (agentId: string) => Promise<string | null>;
  /**
   * The agent's own colour, resolved once by the caller with `resolveAvatar`.
   *
   * `--agent` is declared at the root and set per-agent by exactly one surface —
   * the nav rail — so every other consumer of it (this transcript's answer rail,
   * the agent's name, the narration rule) rendered the default green whatever the
   * user had picked, two colours for one agent. Passing it here makes the
   * transcript read the same choice the avatar already shows.
   */
  agentTint?: string | null;
}

const KIND_LABEL: Record<string, string> = {
  user: "You",
  assistant: "Agent",
  reasoning: "Thinking",
  tool_call: "Tool",
  tool_return: "Result",
  system: "System",
  task: "Task",
  // Every tool call arrives as an `approval_request_message`, whether or not it
  // needed approving — the real prompt is the ApprovalSheet, driven by
  // `control_request`. Labelling these "Approval" implied a decision that was
  // never asked for, so they read as what they are.
  approval_request: "Tool",
  approval_response: "Approval",
  event: "Event",
  notice: "",
};

/** Pretty-print JSON tool arguments, falling back to the raw string mid-stream. */
function formatArgs(args: string | undefined): string {
  if (!args) return "";
  try {
    return JSON.stringify(JSON.parse(args), null, 2);
  } catch {
    return args;
  }
}

/** First non-blank line of a string, trimmed — the one-line preview. */
function firstLine(text: string | undefined): string {
  if (!text) return "";
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

/** A narration line as plain text for a one-line heading: no markdown marks. */
function plainLine(text: string): string {
  return firstLine(text)
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, "$1$2")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
}

/** Clip to n characters with an ellipsis. */
function clip(text: string, n: number): string {
  return text.length > n ? `${text.slice(0, n)}…` : text;
}

/**
 * The file pills a message carried. The tooltip is the workspace path — the thing
 * worth reading when you are working out which file the agent was handed — and the
 * pill stays short so a long name breaks mid-string instead of pushing the bubble
 * wide.
 */
function FilePills({ files }: { files: TranscriptFile[] }) {
  return (
    <div className="msg-files">
      {files.map((file, index) => (
        // The same file can legitimately appear twice in one message's list.
        // biome-ignore lint/suspicious/noArrayIndexKey: a message may carry the same file twice
        <span
          className="file-pill"
          key={`${index}:${file.path}`}
          title={`${file.path} · in your workspace`}
        >
          <Icon name="file" />
          <span className="name">{file.name}</span>
          <span className="bytes">{formatBytes(file.bytes)}</span>
        </span>
      ))}
    </div>
  );
}

export function MessageList({
  entries,
  processing,
  historyLoading,
  historyPartial,
  historyLoadingOlder,
  historyStalled,
  historyLoaded,
  olderPages = 0,
  onLoadOlder,
  session,
  cwd,
  onOpenFile,
  onOpenPiRun,
  showTimestamps,
  compactSteps,
  stopping,
  turnStartedAt,
  lastActivityAt,
  usage,
  modelCallActive,
  queue,
  onAbort,
  onEditMessage,
  onResendMessage,
  onAnswerQuestion,
  liveSubagents,
  agentId,
  onStopSubagent,
  agentTint,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const fileLinks = useFileLinks(session, cwd);
  // Auto-scroll only while the reader is at the bottom, so scrolling up to read
  // history is not yanked away by an incoming token.
  const [stuck, setStuck] = useState(true);
  const stuckRef = useRef(true);
  stuckRef.current = stuck;

  // `entries` and `processing` are the trigger, not inputs: new content is what
  // should move the view, and where to put it is read from the DOM.
  //
  // One scroll decision, because the two cannot be ordered: holding the reader's
  // position when an older page lands has to happen before the stick-to-bottom
  // decision, and a second effect gets there only after they have been dragged to
  // the bottom. And the row to hold is measured at the click — by the time the page
  // lands nothing is left recording where the reader was, and a hold worked out from
  // what the list grew by is a guess that shows as a visible jump.
  const holdRef = useRef<{ id: string; top: number }[]>([]);
  /** `holdRef` ids are entry ids; the wall row is held by this one instead. */
  const WALL_ANCHOR = "\u0000wall";
  const olderSeenRef = useRef(olderPages);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the deps say when to scroll, not what to read; `olderPages` is the event the held row belongs to
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const grew = olderPages !== olderSeenRef.current;
    olderSeenRef.current = olderPages;
    // Consumed only by the page it was measured for: a streamed token arriving while
    // the older page is in flight must not be what throws the measurement away, or
    // the hold is silently gone when the rows actually land.
    const wanted = grew ? holdRef.current : [];
    if (grew) holdRef.current = [];
    const box = container.getBoundingClientRect();
    for (const hold of wanted) {
      const el = container.querySelector<HTMLElement>(
        hold.id === WALL_ANCHOR ? ".history-wall" : `[data-entry="${CSS.escape(hold.id)}"]`,
      );
      if (!el) continue;
      container.scrollTop += el.getBoundingClientRect().top - box.top - hold.top;
      return;
    }
    if (stuckRef.current) container.scrollTop = container.scrollHeight;
  }, [entries, processing]);

  /**
   * Press the wall: remember what the reader is looking at, then ask for the older
   * page that lands above it. The click is the only moment that still knows — by the
   * time the page lands nothing records where they were, and a hold worked out from
   * what the list grew by is a guess that shows as a jump.
   *
   * Two anchors, in order: the wall itself, because the reader pressed it and the
   * older messages should appear just under it rather than far above the viewport;
   * then the first row with an element of its own, because the older page that
   * completes a transcript is also the one that takes the wall away. A top with
   * nothing holdable (a collapsed steps run) leaves the list to just grow.
   */
  const loadOlderPressed = () => {
    const container = containerRef.current;
    holdRef.current = [];
    if (container) {
      const top = container.getBoundingClientRect().top;
      const wall = container.querySelector<HTMLElement>(".history-wall");
      if (wall && wall.getBoundingClientRect().bottom > top) {
        holdRef.current.push({ id: WALL_ANCHOR, top: wall.getBoundingClientRect().top - top });
      }
      const row = Array.from(container.querySelectorAll<HTMLElement>("[data-entry]")).find(
        (el) => el.getBoundingClientRect().bottom > top,
      );
      if (row) {
        holdRef.current.push({
          id: row.dataset.entry as string,
          top: row.getBoundingClientRect().top - top,
        });
      }
    }
    onLoadOlder?.();
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onScroll = () => {
      const distance = container.scrollHeight - container.scrollTop - container.clientHeight;
      setStuck(distance < 80);
    };
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => container.removeEventListener("scroll", onScroll);
  }, []);

  // Index every tool return by its call id, and note which returns get folded
  // into a call so the standalone entry is dropped from the list.
  //
  // Memoised on `entries`: these two passes are O(n) over the whole transcript,
  // and the list re-renders on every streamed token. Rebuilding them each time
  // also produced fresh Map/Set identities per render, which would defeat the
  // memo on the rows below for no reason.
  const { returnByCall, pairedReturnIds } = useMemo(() => {
    const byCall = new Map<string, TranscriptEntry>();
    for (const entry of entries) {
      if (entry.kind === "tool_return" && entry.toolCallId && !byCall.has(entry.toolCallId)) {
        byCall.set(entry.toolCallId, entry);
      }
    }
    const paired = new Set<string>();
    for (const entry of entries) {
      if ((entry.kind === "tool_call" || entry.kind === "approval_request") && entry.toolCallId) {
        const match = byCall.get(entry.toolCallId);
        if (match) paired.add(match.id);
      }
    }
    return { returnByCall: byCall, pairedReturnIds: paired };
  }, [entries]);

  // An AskUserQuestion answer is a task notification, and the question card
  // renders it read-only right where the question was asked — so its raw Task
  // card is redundant the moment a card for that tool call is on screen.
  const answersByCall = useMemo(() => {
    const answers = new Map<string, AskUserQuestionResponse>();
    const calls = new Set<string>();
    for (const entry of entries) {
      if (entry.kind === "question" && entry.toolCallId) calls.add(entry.toolCallId);
      if (entry.questionResponse)
        answers.set(entry.questionResponse.toolCallId, entry.questionResponse);
    }
    return { answers, calls };
  }, [entries]);

  // Paired returns render inside their call, so they leave the list before
  // grouping — otherwise a Bash call would count as two steps. Answered
  // questions drop their raw notification the same way.
  const items = useMemo(
    () =>
      groupTranscript(
        entries.filter(
          (entry) =>
            !(entry.kind === "tool_return" && entry.toolCallId && pairedReturnIds.has(entry.id)) &&
            !(entry.questionResponse && answersByCall.calls.has(entry.questionResponse.toolCallId)),
        ),
      ),
    [entries, pairedReturnIds, answersByCall],
  );

  // Steps fold once the turn is done. Only an explicit tap is remembered, so a
  // run that was open while live closes by itself when the answer lands.
  const [openSteps, setOpenSteps] = useState<ReadonlyMap<string, boolean>>(new Map());
  // Every run after your last message is live — not just the last item. A
  // promoted card (a channel send, a pending question) splits a turn into two
  // runs, and treating only the final item as live folded the first one up while
  // the agent was still working. Upstream tells agents to send a channel message
  // mid-turn on purpose, so a card in the middle of a run is the normal case.
  const liveStepsIds = useMemo(() => {
    const ids = new Set<string>();
    if (!processing) return ids;
    let lastUser = -1;
    items.forEach((item, i) => {
      if (item.kind === "message" && item.entry.kind === "user" && !item.entry.reminder) {
        lastUser = i;
      }
    });
    for (let i = lastUser + 1; i < items.length; i++) {
      const item = items[i];
      if (item?.kind === "steps") ids.add(item.id);
    }
    return ids;
  }, [items, processing]);
  const toggleSteps = (id: string, open: boolean) =>
    setOpenSteps((current) => new Map(current).set(id, !open));

  // The newest live run carries the activity line in compact mode: the fold
  // exists by then, so the line rides its head rather than repeating as a row.
  const liveStepsHost = useMemo(() => {
    let id: string | null = null;
    for (const item of items) {
      if (item.kind === "steps" && liveStepsIds.has(item.id)) id = item.id;
    }
    return id;
  }, [items, liveStepsIds]);

  /**
   * When a `/compact` began, or null when none is running. This is also the
   * only thing that can notice a compaction that never reported back: a
   * compaction renders no frames to an idle transcript, so the clock ticks
   * while a marker is held and the line unwinds itself once
   * `pendingCompactStartedAt` refuses an expired one.
   */
  const compactStartedAt = pendingCompactStartedAt(entries);
  const [, tickCompacting] = useState(0);
  useEffect(() => {
    if (compactStartedAt === null || processing) return;
    const timer = setInterval(() => tickCompacting((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [compactStartedAt, processing]);

  const liveLine =
    processing || compactStartedAt !== null ? (
      <LiveActivityLine
        entries={entries}
        queue={queue}
        cwd={cwd}
        stopping={stopping}
        turnStartedAt={turnStartedAt}
        lastActivityAt={lastActivityAt}
        compactStartedAt={compactStartedAt}
        usage={usage}
        modelCallActive={modelCallActive}
        liveSubagents={liveSubagents ?? {}}
        onAbort={onAbort}
      />
    ) : null;

  // Only your latest message offers Edit: it is the one a resend replaces in
  // spirit, and an Edit on something older would read as rewriting history.
  const lastUserId = useMemo(() => {
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (entry?.kind === "user" && !entry.reminder) return entry.id;
    }
    return null;
  }, [entries]);

  // The scope's live snapshots, and the running ones indexed by the call that
  // spawned them — resolved per row in `renderEntry` so non-live rows stay memoised.
  const liveWorkers = liveSubagents ? Object.values(liveSubagents) : [];
  const liveByCall = new Map<string, { id: string; child: LiveSubagent }>();
  for (const [id, s] of Object.entries(liveSubagents ?? {})) {
    if (s.status === "running" && s.toolCallId) liveByCall.set(s.toolCallId, { id, child: s });
  }

  const renderEntry = (entry: TranscriptEntry, inRun = false) => {
    // Resolve each row's own live child HERE, once per frame: a row without a
    // live child must receive a stable null, or every snapshot frame would
    // re-render — and re-parse the markdown of — the whole transcript.
    const liveEntry =
      entry.kind === "tool_call" && entry.toolCallId && isDelegationTool(entry.toolName)
        ? liveByCall.get(entry.toolCallId)
        : undefined;
    const liveChild = liveEntry?.child ?? null;
    return (
      <MessageItem
        key={entry.id}
        entry={entry}
        narration={inRun && isNarration(entry)}
        retn={
          (entry.kind === "tool_call" || entry.kind === "approval_request") && entry.toolCallId
            ? (returnByCall.get(entry.toolCallId) ?? null)
            : null
        }
        answer={
          entry.kind === "question" && entry.toolCallId
            ? (answersByCall.answers.get(entry.toolCallId) ?? null)
            : null
        }
        onAnswerQuestion={onAnswerQuestion}
        cwd={cwd}
        fileLinks={fileLinks}
        onOpenFile={onOpenFile}
        onOpenPiRun={onOpenPiRun}
        showTimestamps={showTimestamps}
        onEdit={entry.id === lastUserId ? onEditMessage : undefined}
        onResend={entry.delivery ? onResendMessage : undefined}
        liveChild={liveChild}
        liveSubagentId={liveEntry?.id}
        liveWorkers={liveChild ? liveWorkers : undefined}
        agentId={agentId}
        onStopSubagent={onStopSubagent}
      />
    );
  };

  return (
    <div className="messages-wrap">
      <div
        className="messages"
        ref={containerRef}
        // One --agent value for the whole conversation, so the rails, the name
        // and the narration agree with the avatar in the header.
        style={agentTint ? ({ "--agent": agentTint } as CSSProperties) : undefined}
      >
        {entries.length === 0 && !processing ? (
          <p className="muted empty">
            {/* A conversation that is still fetching its history is not an empty
                one; the old wording told the user to type into a transcript
                that was about to fill. */}
            {historyLoading ? "Loading conversation…" : "No messages yet. Say something below."}
          </p>
        ) : null}

        {historyPartial && !historyLoading ? (
          // The floor stopped the read, so say so where the missing messages would
          // have been — a transcript that is only partly loaded must not read as a
          // conversation that started here.
          <div className="history-wall">
            <span className="history-wall-note">
              {historyStalled
                ? "Some older messages could not be loaded"
                : `Showing the newest ${historyLoaded?.toLocaleString() ?? "loaded"} messages`}
            </span>
            {historyStalled ? null : historyLoadingOlder ? (
              <span className="pill history-wall-busy">Loading older messages…</span>
            ) : (
              <button type="button" className="pill as-button" onClick={loadOlderPressed}>
                Load older messages
              </button>
            )}
          </div>
        ) : null}

        {items.map((item) => {
          if (item.kind !== "steps") return renderEntry(item.entry);
          const isLive = liveStepsIds.has(item.id);
          // Compact, the live run stays closed — its head *is* the activity
          // line, and the step rows stay hidden until you tap. Extended, it
          // streams open, one step per row, as it always did.
          const open = openSteps.get(item.id) ?? (isLive && !compactSteps);
          const isHost = isLive && compactSteps && item.id === liveStepsHost;
          return (
            <StepsGroup
              key={`steps:${item.id}`}
              item={item}
              open={open}
              onToggle={() => toggleSteps(item.id, open)}
              showTimestamps={showTimestamps}
              live={isHost}
              head={isHost ? liveLine : undefined}
            >
              {open ? item.entries.map((entry) => renderEntry(entry, true)) : null}
            </StepsGroup>
          );
        })}

        {/* The turn runs but has produced no steps fold yet — just after a
            send, or a `/compact`, the one thing the harness does with no turn
            in flight: the line is its own tail row until a fold appears to
            carry it. */}
        {liveLine && liveStepsHost === null ? (
          <div className="steps live solo">
            <div className="steps-head">{liveLine}</div>
          </div>
        ) : null}
      </div>

      {!stuck ? (
        <button
          type="button"
          className="jump"
          onClick={() => {
            setStuck(true);
            const container = containerRef.current;
            if (container) container.scrollTop = container.scrollHeight;
          }}
        >
          <Icon name="arrow-down" /> Latest
        </button>
      ) : null}
    </div>
  );
}

/**
 * Memoised. A streamed token re-renders the list, and without this every
 * message in a long conversation would re-parse its markdown per token.
 * `sortedEntries` shallow-copies the still-streaming entries so the one row
 * that is actually changing has a new identity and does re-render.
 */
const MessageItem = memo(function MessageItem({
  entry,
  retn,
  answer = null,
  onAnswerQuestion,
  cwd,
  fileLinks,
  onOpenFile,
  onOpenPiRun,
  showTimestamps,
  onEdit,
  onResend,
  narration = false,
  liveChild: liveChildProp,
  liveSubagentId,
  liveWorkers,
  agentId,
  onStopSubagent,
}: {
  entry: TranscriptEntry;
  /** For a tool call: its matching return, folded into the same block. */
  retn?: TranscriptEntry | null;
  /** For a question card: the answer already in the transcript, if any. */
  answer?: AskUserQuestionResponse | null;
  onAnswerQuestion: (response: AskUserQuestionResponse) => void;
  cwd: string | null;
  fileLinks: FileLinks;
  onOpenFile: (path: string) => void;
  onOpenPiRun: (runId: string, session: string | null) => void;
  showTimestamps: boolean;
  /** Set only on your latest message. */
  onEdit?: (text: string) => void;
  /**
   * Set only on a message the BFF said was not delivered — this row's note is what offers the resend.
   * Undefined for every other row, so an undelivered state can never be rendered without its way out.
   */
  onResend?: (clientMessageId: string) => void;
  /** The agent's text between steps: a caption inside the run, not a bubble. */
  narration?: boolean;
  /** The running child this very call delegated to, resolved by the parent — null for every
   * row without one, so an unrelated row never re-renders on a snapshot frame. */
  liveChild?: LiveSubagent | null;
  /** The snapshot's own id in the scope's live list — what `subagent_stop` addresses. */
  liveSubagentId?: string;
  /** The scope's live snapshots — only passed alongside a live child, for the link rules. */
  liveWorkers?: readonly LiveSubagent[];
  agentId?: string | null;
  onStopSubagent?: (agentId: string) => Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const [codexOpen, setCodexOpen] = useState(false);
  const [claudeOpen, setClaudeOpen] = useState(false);
  // Which viewer this row's `live transcript` opened, if any.
  const [liveSheet, setLiveSheet] = useState<
    | { kind: "subagent" }
    | { kind: "codex"; threadId: string }
    | { kind: "claude"; sessionId: string }
    | null
  >(null);
  const label = KIND_LABEL[entry.kind] ?? entry.kind;

  // Look up every filename this entry mentions so `Markdown` can link the real
  // ones. Skipped while the bubble is still streaming — a half-typed name would
  // just fill the miss cache.
  const { note } = fileLinks;
  // A tool's own answer is where the filename of a picture it drew is written
  // ("Saved to generated/x-1.png"), so the folded return is scanned too: that
  // sentence is what `lib/generated-images.ts` reads to offer the full file.
  const scan = entry.streaming
    ? ""
    : entry.kind === "tool_call"
      ? `${entry.text}\n${retn?.text ?? ""}`
      : entry.text;
  useEffect(() => {
    if (!scan) return;
    const tokens = collectFileTokens(scan);
    if (tokens.length > 0) note(tokens);
  }, [scan, note]);

  const md = (text: string) => (
    <Markdown
      text={text}
      cwd={cwd}
      resolve={fileLinks.resolve}
      onOpenFile={onOpenFile}
      streaming={Boolean(entry.streaming)}
    />
  );

  if (narration) {
    return (
      <div className="entry narration">
        <div className="bubble narration">{md(entry.text)}</div>
        {showTimestamps ? <EntryTime date={entry.date} /> : null}
      </div>
    );
  }

  if (entry.kind === "notice") {
    return (
      <div className={`entry notice ${entry.level ?? "info"}${entry.dim ? " dim" : ""}`}>
        <pre>{entry.text}</pre>
        {/* The provider's raw payload, kept reachable but out of the way — it
            names the real fault often enough to be worth one tap. */}
        {entry.detail ? (
          <>
            <button type="button" className="tool-head" onClick={() => setOpen((v) => !v)}>
              <span className="tag">Details</span>
              <Icon name={open ? "chevron-down" : "chevron-right"} className="chevron" />
            </button>
            {open ? <pre className="tool-args">{entry.detail}</pre> : null}
          </>
        ) : null}
      </div>
    );
  }

  if (entry.kind === "pi_run" && entry.piRunId) {
    return <PiRunCard runId={entry.piRunId} onOpenSession={onOpenPiRun} />;
  }

  if (entry.kind === "channel_send" && entry.channelSend) {
    return (
      <ChannelSendCard send={entry.channelSend} date={entry.date} showTimestamps={showTimestamps} />
    );
  }

  if (entry.kind === "question" && entry.question) {
    return <QuestionCard receipt={entry.question} response={answer} onSubmit={onAnswerQuestion} />;
  }

  if (entry.kind === "tool_call" || entry.kind === "approval_request") {
    const args = formatArgs(entry.toolArgs);
    // Mid-stream the argument JSON is truncated and unparseable, so the summary
    // is absent until the call is whole; the raw args carry the preview until then.
    const summary = summarizeToolCall(entry.toolName, parseToolArgs(entry.toolArgs), cwd);
    // The question's real UI is the card below the fold; the step itself is
    // just the machine record, so the receipt JSON stays out of the preview.
    const askedQuestion = entry.toolName === "AskUserQuestion";
    const inPreview = askedQuestion
      ? "Questions posted — answer on the card"
      : summary?.headline || firstLine(entry.toolArgs);
    // `retn` is the folded return; null means it has not arrived yet.
    const status = retn?.status ?? null;
    const outText = retn?.text ?? "";
    // Pictures a tool drew ride the return, and they are the one part of the
    // result the person came to look at — so they render outside the fold.
    const pictures = retn?.images ?? [];
    const stderr = retn?.stderr?.join("\n") ?? "";
    const showStderr = stderr.length > 0 && !outText.includes(stderr);
    const outPreview = askedQuestion
      ? ""
      : firstLine(outText) || (showStderr ? firstLine(stderr) : "");
    const hasBody = Boolean(args) || Boolean(outText) || showStderr || pictures.length > 0;
    // The running child this very call delegated to — exact `tool_call_id` match
    // only, so a row never borrows another child's log. While it runs, the row
    // gains the same event log the Tasks row opens.
    const liveChild = liveChildProp;
    const openLiveChild = async () => {
      if (!liveChild) return;
      const kind = workerKindOf(liveChild.subagentType);
      if (!kind) {
        setLiveSheet({ kind: "subagent" });
        return;
      }
      // Workers link to their run file, which carries no id until completion —
      // resolve it now, and honestly: ambiguous or missing means say so, never guess.
      if (!agentId) {
        toast("Open a conversation first — runs are listed per agent.", "warn");
        return;
      }
      // The fetch is click-time, so the listing cannot predate this worker.
      try {
        if (kind === "codex") {
          const page = await fetchCodexRuns(10, agentId);
          const run = resolveLiveWorkerRun(
            liveChild,
            liveWorkers ?? [liveChild],
            page.runs,
            Date.now(),
            "codex",
          );
          if (!run) {
            toast("No running Codex run matches this worker — the Runs tab has them all.", "warn");
            return;
          }
          setLiveSheet({ kind: "codex", threadId: run.threadId });
        } else {
          const page = await fetchClaudeRuns(10, agentId);
          const run = resolveLiveWorkerRun(
            liveChild,
            liveWorkers ?? [liveChild],
            page.runs,
            Date.now(),
            "claude",
          );
          if (!run) {
            toast(
              "No running Claude session matches this worker — the Runs tab has them all.",
              "warn",
            );
            return;
          }
          setLiveSheet({ kind: "claude", sessionId: run.sessionId });
        }
      } catch {
        toast("Could not look up the running run.", "bad");
      }
    };
    return (
      <div className={`entry tool${status === "error" ? " error" : ""}`}>
        <button
          type="button"
          className="tool-head"
          onClick={() => setOpen((v) => !v)}
          disabled={!hasBody}
        >
          <code>{entry.toolName ?? "…"}</code>
          {inPreview ? (
            <span className={`grow-text summary${(summary?.mono ?? true) ? " mono" : ""}`}>
              {clip(inPreview, 200)}
            </span>
          ) : null}
          {status === "error" ? <span className="tag bad">error</span> : null}
          {hasBody ? (
            <Icon name={open ? "chevron-down" : "chevron-right"} className="chevron" />
          ) : null}
        </button>
        {summary?.subtitle ? <p className="tool-subtitle">{summary.subtitle}</p> : null}
        {pictures.length > 0 ? (
          // Always visible, above the Out rail: a drawing buried behind the
          // disclosure is a drawing nobody sees. Same treatment and the same
          // full-screen preview a picture you attached yourself gets, plus the
          // file it was drawn from when the tool's answer names one.
          <ImageStrip
            images={pictures}
            fullSize={fullSizeSources(outText, pictures.length, fileLinks.resolve)}
          />
        ) : null}
        {open ? (
          <div className="rail">
            {args ? <span className="rail-label">In</span> : null}
            {args ? <pre className="tool-args">{args}</pre> : null}
            {outText || showStderr ? <span className="rail-label">Out</span> : null}
            {outText ? <pre className="tool-args">{outText}</pre> : null}
            {showStderr ? <pre className="tool-args stderr">{stderr}</pre> : null}
            {!retn ? <span className="tool-peek">Running…</span> : null}
          </div>
        ) : outPreview ? (
          <div className="rail peek">
            <span className="rail-label">Out</span>
            <span className="tool-peek">{clip(outPreview, 200)}</span>
          </div>
        ) : !retn ? (
          <div className="rail peek">
            <span className="tool-peek">Running…</span>
          </div>
        ) : null}
        {liveChild ? (
          <button type="button" className="link small pad-x" onClick={() => void openLiveChild()}>
            live transcript
          </button>
        ) : null}
        {liveSheet?.kind === "subagent" && liveChild ? (
          <SubagentTranscriptSheet
            subagent={liveChild}
            cwd={cwd}
            onClose={() => setLiveSheet(null)}
            // Same rule as the Tasks sheet: no stamped agent id, nothing to stop.
            onStop={
              liveChild.agentId && onStopSubagent && liveSubagentId
                ? () => {
                    void onStopSubagent(liveSubagentId).then(
                      (error) => error && toast(error, "warn"),
                    );
                  }
                : undefined
            }
          />
        ) : liveSheet?.kind === "codex" ? (
          <CodexRunSheet threadId={liveSheet.threadId} onClose={() => setLiveSheet(null)} />
        ) : liveSheet?.kind === "claude" ? (
          <ClaudeRunSheet sessionId={liveSheet.sessionId} onClose={() => setLiveSheet(null)} />
        ) : null}
      </div>
    );
  }

  if (entry.kind === "tool_return") {
    // stdout and stderr arrive separately on the running snapshot but not on
    // the canonical frame that replaces it, so `text` is the reliable body and
    // the streams are only shown when they add something it does not carry.
    const stderr = entry.stderr?.join("\n") ?? "";
    const showStderr = stderr.length > 0 && !entry.text.includes(stderr);
    const long = entry.text.length > 400;
    const shown = open || !long ? entry.text : `${entry.text.slice(0, 400)}…`;
    return (
      <div className={`entry tool_return ${entry.status ?? "success"}`}>
        <button type="button" className="tool-head" onClick={() => setOpen((v) => !v)}>
          <span className="tag">{label}</span>
          {entry.toolName ? <code>{entry.toolName}</code> : null}
          {entry.status === "error" ? <span className="tag bad">error</span> : null}
          {long ? (
            <Icon name={open ? "chevron-down" : "chevron-right"} className="chevron" />
          ) : null}
        </button>
        {shown || showStderr ? (
          <div className="rail">
            <span className="rail-label">Out</span>
            {shown ? <pre className="tool-args">{shown}</pre> : null}
            {showStderr ? <pre className="tool-args stderr">{stderr}</pre> : null}
          </div>
        ) : null}
      </div>
    );
  }

  if (entry.kind === "reasoning") {
    return (
      <div className="entry reasoning">
        <button type="button" className="tool-head" onClick={() => setOpen((v) => !v)}>
          <span className="step-name">Thinking</span>
          <Icon name={open ? "chevron-down" : "chevron-right"} className="chevron" />
        </button>
        {open ? <div className="bubble thinking">{md(entry.text)}</div> : null}
      </div>
    );
  }

  if (entry.kind === "task") {
    // Header always readable — what finished and whether it worked — with the
    // result body (genuine markdown) behind the same disclosure tool output uses.
    const hasResult = entry.text.trim().length > 0;
    // A promoted row IS the tool's result (the wrapper was parsed into it), so it
    // shows everything: no disclosure, and the tool's own name where the generic
    // "Task" tag and the summary that repeats it used to sit.
    const promoted = entry.promoted === true;
    const pictures = entry.images ?? [];
    // A Codex worker's report is only its last message; the run itself —
    // every command and its output — is in Codex's rollout (CodexRunSheet).
    const codexThread = codexThreadInTaskText(entry.text);
    // Same for a Claude Code worker, whose transcript Claude Code keeps itself.
    const claudeSession = claudeSessionInTaskText(entry.text);
    return (
      <div className="entry task">
        <button
          type="button"
          className="tool-head"
          onClick={() => setOpen((v) => !v)}
          disabled={!hasResult || promoted}
        >
          <Icon name={pictures.length > 0 ? "image" : "task"} />
          {entry.toolName ? <code>{entry.toolName}</code> : <span className="tag">Task</span>}
          {entry.status ? (
            <span className={`tag${entry.status === "error" ? " bad" : " ok-tag"}`}>
              {entry.status === "error" ? "failed" : "completed"}
            </span>
          ) : null}
          {entry.durationMs !== undefined ? (
            // How long the tool ran in the background — the wait this row is
            // explaining, and free on the wire (`<usage>duration_ms`).
            <span className="duration">{formatElapsed(entry.durationMs)}</span>
          ) : null}
          <span className="grow-text">{entry.title ?? ""}</span>
          {hasResult && !promoted ? (
            <Icon name={open ? "chevron-down" : "chevron-right"} className="chevron" />
          ) : null}
        </button>
        {pictures.length > 0 ? (
          // The drawing is why the tool was called, so it is never behind a
          // disclosure — same strip and full-screen preview a picture you
          // attached yourself gets, plus the file it was drawn from when the
          // tool's answer names one.
          <ImageStrip
            images={pictures}
            fullSize={fullSizeSources(entry.text, pictures.length, fileLinks.resolve)}
          />
        ) : null}
        {hasResult && (promoted || open) ? (
          <div className="bubble task-result">{md(entry.text)}</div>
        ) : null}
        {codexThread ? (
          <button type="button" className="link small pad-x" onClick={() => setCodexOpen(true)}>
            Show Codex run
          </button>
        ) : null}
        {codexThread && codexOpen ? (
          <CodexRunSheet threadId={codexThread} onClose={() => setCodexOpen(false)} />
        ) : null}
        {claudeSession ? (
          <button type="button" className="link small pad-x" onClick={() => setClaudeOpen(true)}>
            Show Claude run
          </button>
        ) : null}
        {claudeSession && claudeOpen ? (
          <ClaudeRunSheet sessionId={claudeSession} onClose={() => setClaudeOpen(false)} />
        ) : null}
      </div>
    );
  }

  if (entry.reminder) {
    // Machine payload, not prose: shown verbatim rather than through Markdown,
    // which would swallow the tags and the paragraph after them.
    return (
      <div className="entry system reminder">
        <button type="button" className="tool-head" onClick={() => setOpen((v) => !v)}>
          <span className="step-name">System reminder</span>
          <Icon name={open ? "chevron-down" : "chevron-right"} className="chevron" />
        </button>
        {open ? <pre className="tool-args">{entry.text}</pre> : null}
      </div>
    );
  }

  // A subagent's reply is a step, not the answer; it keeps the plain label.
  const who = entry.kind === "user" ? "You" : entry.subagentId ? "Subagent" : label;
  // The note is the entry's own state, so the row's class carries it too: that is what turns the
  // user rail red (never sent) or amber (outcome unknown) without a second element.
  const undelivered = entry.kind === "user" && entry.delivery ? entry.delivery : null;
  return (
    <div
      className={`entry ${entry.kind}${entry.subagentId ? " subagent" : ""}${
        undelivered ? ` undelivered ${undelivered === "uncertain" ? "uncertain" : "failed"}` : ""
      }`}
      data-entry={entry.id}
    >
      <div className="role">
        <span className="who">{who}</span>
        {/* Arrived from Telegram/Slack rather than typed here — still you. */}
        {entry.channel ? <span className="role-tag">via {entry.channel}</span> : null}
        {/* Sent with a JSON-schema constraint on the reply. Client-side only: the
            wire never carries it back, so it is absent on reloaded history. */}
        {entry.structured ? <span className="role-tag">structured</span> : null}
        {showTimestamps ? <EntryTime date={entry.date} /> : null}
        <span className="msg-actions">
          <CopyButton text={entry.text} />
          {onEdit ? (
            <button
              type="button"
              className="msg-action"
              onClick={() => onEdit(entry.text)}
              title="Edit and send again"
              aria-label="Edit and send again"
            >
              <Icon name="edit" />
            </button>
          ) : null}
        </span>
      </div>
      {entry.images && entry.images.length > 0 ? (
        // Thumbnails above the text; tap opens the full image in the app.
        // A data: URL cannot be navigated to (browsers refuse top-level
        // `data:` from a click), so the preview lives in this entry.
        <ImageStrip images={entry.images} />
      ) : null}
      {entry.files && entry.files.length > 0 ? <FilePills files={entry.files} /> : null}
      {/* An image-only (or file-only) message has no text bubble to draw; the
          thumbnails and the pills are the message. */}
      {entry.text.trim() || (!entry.images?.length && !entry.files?.length) ? (
        <div className={`bubble ${entry.kind}`}>{md(entry.text)}</div>
      ) : null}
      {/* Undelivered: the state belongs under the message it describes, scrolls with it, and offers the
          one action that is safe here — a resend under the same client_message_id, which the app-server
          de-dupes. Live-session only: history never carried an undelivered message, so a reload shows
          neither the echo nor this note. */}
      {undelivered && onResend ? (
        <button
          type="button"
          className="delivery-note"
          title={DELIVERY_WORDING[undelivered]}
          onClick={() => onResend(entry.id)}
        >
          <Icon name="warning" />
          <span>{DELIVERY_WORDING[undelivered]}</span>
          <span className="delivery-action">Send again</span>
        </button>
      ) : null}
    </div>
  );
});

/**
 * What each delivery state says, in the bubble's own voice — shown as the note and repeated as the
 * tooltip, because there is nothing second-level to reveal: the state is the whole story.
 */
const DELIVERY_WORDING: Record<"unsent" | "uncertain" | "refused", string> = {
  unsent: "Not sent — it never reached the app-server",
  uncertain: "Delivery unconfirmed — the connection dropped before it answered",
  // The opposite of `unsent`: something answered, and what it said was no — the app-server itself, or
  // this BFF's own bound before the message left. Nothing ran either way, and the reason is in the
  // error line above, so the note only has to say the message is not in, without naming who said no.
  refused: "Not accepted — it never became a turn",
};

/** A message's time: short in the header, the full date and time on hover. */
function EntryTime({ date }: { date: string }) {
  const short = formatEntryTime(date);
  if (!short) return null;
  return (
    <time dateTime={date} title={formatEntryTimeFull(date)}>
      {short}
    </time>
  );
}

/**
 * A run of the agent's work between two messages, folded to one line:
 * "▸ 11 steps · Thinking ×6 · Bash ×5". Open, it shows every step as before.
 *
 * `live` marks the run carrying the activity line as its head: the counts give
 * way to it, and the chevron does too — the pulsing dots already say that more
 * is coming. That head cannot itself be the toggle: the amber face carries a
 * Stop of its own, and a button may not nest one. So the live head is a plain
 * row with a stretched toggle button behind the line (CSS makes the click
 * reach it through the line and re-enables the Stop alone).
 */
function StepsGroup({
  item,
  open,
  onToggle,
  showTimestamps,
  live = false,
  head,
  children,
}: {
  item: Extract<TranscriptItem, { kind: "steps" }>;
  open: boolean;
  onToggle: () => void;
  showTimestamps: boolean;
  live?: boolean;
  head?: ReactNode;
  children: ReactNode;
}) {
  const total = item.steps;
  const summary = item.counts
    .map(([label, count]) => (count > 1 ? `${label} ×${count}` : label))
    .join(" · ");
  const counts = (
    <>
      <span className="steps-count">
        {total} step{total === 1 ? "" : "s"}
      </span>
      {summary ? <span className="steps-summary">· {summary}</span> : null}
    </>
  );
  const headline = item.headline ? plainLine(item.headline) : "";
  const headRow = head ? (
    // The live head: a row, not a button — see the component's note.
    <div className="steps-head">
      <button
        type="button"
        className="steps-fold"
        aria-expanded={open}
        aria-label={open ? "Hide this run's steps" : "Show this run's steps"}
        onClick={onToggle}
      />
      {head}
      {showTimestamps ? <EntryTime date={item.date} /> : null}
    </div>
  ) : (
    <button type="button" className="steps-head" aria-expanded={open} onClick={onToggle}>
      <>
        <Icon name={open ? "chevron-down" : "chevron-right"} className="chevron" />
        {headline ? (
          // The turn's latest narration names the run; the counts go under it.
          <span className="steps-stack">
            <span className="steps-headline">{headline}</span>
            <span className="steps-line">{counts}</span>
          </span>
        ) : (
          counts
        )}
      </>
      {showTimestamps ? <EntryTime date={item.date} /> : null}
    </button>
  );
  return (
    <div
      className={`steps${open ? " open" : ""}${headline ? " headed" : ""}${live ? " live" : ""}`}
    >
      {headRow}
      {children}
    </div>
  );
}

/** Copies a message's raw text; the icon turns into a tick for a moment. */
function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 1500);
    return () => clearTimeout(timer);
  }, [state]);
  const label = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy";
  return (
    <button
      type="button"
      className={`msg-action${state === "copied" ? " ok" : state === "failed" ? " bad" : ""}`}
      onClick={() => void copyText(text).then((ok) => setState(ok ? "copied" : "failed"))}
      title={label}
      aria-label={label}
    >
      <Icon name={state === "copied" ? "check" : "copy"} />
    </button>
  );
}
