import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FilterField } from "../components/FilterField.tsx";
import { Icon } from "../components/Icon.tsx";
import { MemoryGraph } from "../components/MemoryGraph.tsx";
import { MenuRow } from "../components/MenuRow.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { Sheet } from "../components/Sheet.tsx";
import { toast } from "../components/Toast.tsx";
import { shortDate } from "../lib/conversation-groups.ts";
import { formatBytes, formatChars } from "../lib/download.ts";
import {
  type DreamScheduleMode,
  type DreamStatus,
  fetchDreamStatus,
  prepareDreamRun,
  setDreamSchedule,
} from "../lib/dream.ts";
import { errorMessage } from "../lib/errors.ts";
import { deriveGraph } from "../lib/memory-graph.ts";
import {
  buildMemoryTree,
  filterMemoryPaths,
  isRowVisible,
  memoryTreeCounts,
  memoryTreeDirs,
} from "../lib/memory-tree.ts";
import { defaultStorage, readStored } from "../lib/storage.ts";
import { ago } from "../lib/timestamps.ts";
import type { SessionApi } from "../state/use-session.ts";

/** Which of the two views the Memory pane opens in, remembered per browser. */
const VIEW_KEY = "lettuce:memory-view";
type MemoryView = "tree" | "graph";

function readView(): MemoryView {
  return readStored(defaultStorage(), VIEW_KEY) === "graph" ? "graph" : "tree";
}

function storeView(view: MemoryView): void {
  try {
    defaultStorage()?.setItem(VIEW_KEY, view);
  } catch {
    // A browser that will not store it is a browser that opens in the tree.
  }
}

interface MemoryEntry {
  relative_path: string;
  is_system: boolean;
  description: string | null;
  content: string;
  /**
   * A text block's length, or an image's bytes. Upstream always sends one
   * (`letta-code src/websocket/listener/commands/memory.ts` sets it from `statSync`
   * or `body.length`), but the frame is read untyped, so a row without a usable
   * number says nothing rather than printing "NaNk chars".
   */
  size?: number;
  /**
   * The files this one links to with `[[wiki links]]`, resolved by upstream to
   * paths that exist (letta-code `websocket/listener/commands/memory.ts`). Only
   * present because the request below asks for it; a link whose target is gone
   * is simply absent, not flagged.
   */
  references?: string[];
}

interface Commit {
  sha: string;
  message: string;
  timestamp: string;
  author_name: string | null;
}

interface Props {
  session: SessionApi;
  agentId: string | null;
}

/** The indent: 14px per level on top of the row's own gutter. */
function depthStyle(depth: number): CSSProperties {
  return { "--d": depth } as CSSProperties;
}

export function MemoryTab({ session, agentId }: Props) {
  const [entries, setEntries] = useState<MemoryEntry[]>([]);
  const [open, setOpen] = useState<MemoryEntry | null>(null);
  const [draft, setDraft] = useState("");
  const [history, setHistory] = useState<Commit[] | null>(null);
  /** Only a failed list — a save result is a toast, and progress is a spinner's job. */
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  /** A failed history read is the sheet's own content, not a toast that leaves. */
  const [historyError, setHistoryError] = useState("");
  const [memfs, setMemfs] = useState<boolean | null>(null);
  /** Which folders are open. Held here rather than derived, so reloading memory —
      which happens every time the agent writes one — does not fold the tree back
      shut under someone reading it. */
  const [openDirs, setOpenDirs] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState("");
  const [view, setView] = useState<MemoryView>(readView);
  const [showUnlinked, setShowUnlinked] = useState(false);
  // ── Dream (memory consolidation). Status, the launch, and the schedule picker.
  const [dream, setDream] = useState<DreamStatus | null>(null);
  const [dreamBusy, setDreamBusy] = useState(false);
  const [dreamError, setDreamError] = useState("");
  const [autoOpen, setAutoOpen] = useState(false);
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoError, setAutoError] = useState<string | null>(null);
  /**
   * The launch is browser-driven (design.md D1): between the accepted
   * `launch_subagent` and the script taking its flock there are a few seconds
   * in which the files still say "idle". This window covers them with an honest
   * "running"; after it the files are the truth again.
   */
  const optimisticRunningUntil = useRef(0);
  const dreamRunning =
    dream?.state === "running" ||
    (dream?.state === "idle" && Date.now() < optimisticRunningUntil.current);

  const load = useCallback(async () => {
    if (!agentId) return;
    setLoading(true);
    try {
      const response = await session.request<{
        entries?: MemoryEntry[];
        success?: boolean;
        error?: string;
        memfs_enabled?: boolean;
      }>("list_memory", { agent_id: agentId, include_references: true });
      if (response?.success === false) {
        setStatus(response.error ?? "Could not list memory");
        return;
      }
      setEntries(response?.entries ?? []);
      setMemfs(response?.memfs_enabled ?? null);
      setStatus("");
    } catch (cause) {
      setStatus(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [agentId, session.request]);

  useEffect(() => {
    if (session.ready && agentId) void load();
  }, [session.ready, agentId, load]);

  // Memory changes as the agent works; refresh when it says so.
  useEffect(
    () =>
      session.onFrame((frame) => {
        if ((frame as { type?: unknown }).type === "memory_updated") void load();
      }),
    [session.onFrame, load],
  );

  // ── Dream status (bff/src/dream): read once, polled only while a run lives.
  const loadDream = useCallback(async () => {
    if (!agentId) return;
    const next = await fetchDreamStatus(agentId);
    if (!next) return;
    if (next.state === "idle" && Date.now() < optimisticRunningUntil.current) {
      setDream({ ...next, state: "running" });
      return;
    }
    if (next.state !== "idle") optimisticRunningUntil.current = 0;
    setDream(next);
  }, [agentId]);

  useEffect(() => {
    if (session.ready && agentId) void loadDream();
  }, [session.ready, agentId, loadDream]);

  useEffect(() => {
    if (!dreamRunning) return;
    const timer = setInterval(() => void loadDream(), 5_000);
    return () => clearInterval(timer);
  }, [dreamRunning, loadDream]);

  /** Prepare → name a fresh run conversation → launch the subagent (design.md D1). */
  const startDream = async () => {
    if (!agentId || dreamBusy) return;
    setDreamBusy(true);
    setDreamError("");
    try {
      const prepared = await prepareDreamRun(agentId);
      const created = await session.request<{ conversation?: { id?: string } }>(
        "conversation_create",
        // The app's one shape for this command: the id rides inside `body`.
        // Flat here, upstream never answers and the request times out.
        { body: { agent_id: agentId } },
      );
      const conversationId = created?.conversation?.id;
      if (!conversationId) throw new Error("could not start the run conversation");
      await session.request("conversation_update", {
        conversation_id: conversationId,
        body: { summary: prepared.description },
      });
      const launched = await session.request<{ success?: boolean; error?: string }>(
        "launch_subagent",
        {
          runtime: { agent_id: agentId, conversation_id: conversationId },
          args: {
            subagent_type: "general-purpose",
            description: prepared.description,
            prompt: prepared.prompt,
          },
        },
      );
      if (launched?.success === false) {
        throw new Error(launched.error ?? "could not start the dream run");
      }
      toast("Dream started — it rewrites memory files from your conversations.");
      optimisticRunningUntil.current = Date.now() + 20_000;
      setDream((current) => ({
        schedule: current?.schedule ?? "off",
        state: "running",
        outcome: current?.outcome ?? null,
      }));
      window.setTimeout(() => void loadDream(), 3_000);
    } catch (cause) {
      setDreamError(`Could not start the dream: ${errorMessage(cause)}`);
    } finally {
      setDreamBusy(false);
    }
  };

  const applyDreamSchedule = async (mode: DreamScheduleMode) => {
    if (!agentId || autoBusy) return;
    setAutoBusy(true);
    try {
      await setDreamSchedule(agentId, mode);
      setDream((current) => ({ ...(current ?? { state: "idle" as const }), schedule: mode }));
      setAutoError(null);
      setAutoOpen(false);
    } catch (cause) {
      setAutoError(errorMessage(cause));
    } finally {
      setAutoBusy(false);
    }
  };

  const dreamLogWhere = dream?.outcome?.carrier === "auto" ? "the dream task under Tasks" : "Runs";
  const autoLabel =
    dream?.schedule === "weekly"
      ? "Auto: Weekly"
      : dream?.schedule === "daily"
        ? "Auto: Daily"
        : dream?.schedule === "custom"
          ? "Auto: Custom"
          : "Auto dream";

  // Upstream sends a flat list of paths; the tree is derived from them. See
  // lib/memory-tree.ts for why no command is needed to get the structure.
  const rows = useMemo(() => buildMemoryTree(entries), [entries]);
  const counts = useMemo(() => memoryTreeCounts(entries), [entries]);
  const dirs = useMemo(() => memoryTreeDirs(rows), [rows]);
  const searching = query.trim() !== "";
  const matches = useMemo(() => filterMemoryPaths(entries, query), [entries, query]);
  const visible = useMemo(
    () => rows.filter((row) => isRowVisible(row, openDirs)),
    [rows, openDirs],
  );
  const allOpen = dirs.length > 0 && dirs.every((dir) => openDirs.has(dir));
  // The same entries, seen as links instead of as folders. Upstream resolves the
  // [[wiki links]] per file, so this is a re-shape of data already on hand.
  const graph = useMemo(() => deriveGraph(entries), [entries]);
  const unlinked = useMemo(() => {
    const linked = new Set(graph.nodes.map((node) => node.path));
    return entries
      .map((entry) => entry.relative_path)
      .filter((path) => !linked.has(path))
      .sort();
  }, [entries, graph]);
  const entryByPath = useMemo(
    () => new Map(entries.map((entry) => [entry.relative_path, entry])),
    [entries],
  );

  const switchView = (next: MemoryView) => {
    setView(next);
    storeView(next);
  };

  /** A node tap opens the same sheet a tree row opens. */
  const openFile = (path: string) => {
    const entry = entryByPath.get(path);
    if (!entry) return;
    setOpen(entry);
    setDraft(entry.content);
    setHistory(null);
  };

  const toggleDir = (path: string) =>
    setOpenDirs((current) => {
      const next = new Set(current);
      if (next.delete(path)) return next;
      next.add(path);
      return next;
    });

  const toggleAll = () => setOpenDirs(allOpen ? new Set() : new Set(dirs));

  const save = async () => {
    if (!agentId || !open) return;
    try {
      const response = await session.request<{ success?: boolean; error?: string }>(
        "write_memory_file",
        { agent_id: agentId, path: open.relative_path, content: draft },
      );
      if (response?.success === false) {
        toast(response.error ?? `Could not save ${open.relative_path}`, "bad");
        return;
      }
      toast(`Saved ${open.relative_path}.`);
      setOpen(null);
      await load();
    } catch (cause) {
      toast(`Could not save ${open.relative_path}: ${errorMessage(cause)}`, "bad");
    }
  };

  const loadHistory = async (path: string) => {
    if (!agentId) return;
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const response = await session.request<{ commits?: Commit[]; error?: string }>(
        "memory_history",
        { agent_id: agentId, file_path: path, limit: 30 },
      );
      setHistory(response?.commits ?? []);
    } catch (cause) {
      setHistoryError(`Could not read the history: ${errorMessage(cause)}`);
    } finally {
      setHistoryLoading(false);
    }
  };

  /** A file row, shared by the tree and by a flat list of matches. */
  const fileRow = (args: {
    key: string;
    name: string;
    entry: MemoryEntry;
    depth: number;
    /** The folder line: nothing inside the tree, the folder in a match list. */
    folder?: string;
  }) => (
    <li key={args.key}>
      <button
        type="button"
        className="row"
        style={depthStyle(args.depth)}
        // The path, not just the name — inside a collapsed tree the folder is the part a
        // screen reader would otherwise never hear. An aria-label replaces the row's whole
        // visible name, so it says everything the eye gets: path, the in-context fact, the
        // description.
        aria-label={[
          args.entry.relative_path,
          args.entry.is_system ? "in context" : "",
          args.entry.description ?? "",
        ]
          .filter(Boolean)
          .join(", ")}
        onClick={() => {
          setOpen(args.entry);
          setDraft(args.entry.content);
          setHistory(null);
        }}
      >
        {/* The slot every row reserves for a chevron: without it a file inside a folder
            starts left of its own folder's name and the indent reads backwards. */}
        <span className="slot" />
        <Icon name={args.entry.is_system ? "settings" : "memory"} />
        <span className="grow-text memory-row-text">
          <span className="memory-row-title">
            <strong>{args.name}</strong>
            {/* The fact a per-row control used to hint at, said once in
                words: a system file is composed into the agent's context
                on every turn. */}
            {args.entry.is_system ? <span className="tag">In context</span> : null}
          </span>
          {/* Inside the tree the folder is already on screen above it; in a match list the
              folder is the only thing telling two same-named files apart. */}
          {args.folder ? <span className="memory-row-path">{args.folder}</span> : null}
          {args.entry.description ? (
            <span className="muted small">{args.entry.description}</span>
          ) : null}
        </span>
        {typeof args.entry.size === "number" && Number.isFinite(args.entry.size) ? (
          <span className="muted small memory-size">
            {/* Upstream reports a text block's length and an image's bytes. */}
            {args.entry.content === "" && args.entry.size > 0
              ? formatBytes(args.entry.size)
              : formatChars(args.entry.size)}
          </span>
        ) : null}
      </button>
    </li>
  );

  if (!agentId) {
    return (
      <div className="pane">
        <p className="muted pad">No agent selected. Pick one from the agent list.</p>
      </div>
    );
  }

  const hasMemory = counts.files > 0;

  return (
    <div className="pane">
      {/* `wrap`, like the Files bar: this bar carries the counts, the unlinked
          switch and the view toggle, which is more than a phone row can hold. */}
      <div className="pane-bar wrap">
        {memfs === false ? <span className="tag">MemFS off</span> : null}
        {hasMemory && view === "graph" ? (
          <>
            <span className="muted small">
              {graph.linked === 0
                ? `0 of ${graph.total} files linked`
                : `${graph.linked} of ${graph.total} files · ${graph.edges.length} ${
                    graph.edges.length === 1 ? "link" : "links"
                  }`}
            </span>
            {unlinked.length > 0 ? (
              <button type="button" className="link" onClick={() => setShowUnlinked((v) => !v)}>
                {showUnlinked ? "Hide unlinked" : "Show unlinked"}
              </button>
            ) : null}
          </>
        ) : hasMemory ? (
          <>
            <span className="muted small">
              {searching
                ? `${matches.length} ${matches.length === 1 ? "match" : "matches"}`
                : `${counts.files} files · ${counts.folders} ${counts.folders === 1 ? "folder" : "folders"}`}
            </span>
            {searching ? (
              <button type="button" className="link" onClick={() => setQuery("")}>
                Clear
              </button>
            ) : (
              <button type="button" className="link" onClick={toggleAll}>
                {allOpen ? "Collapse all" : "Expand all"}
              </button>
            )}
          </>
        ) : null}
        <span className="spacer" />
        {memfs === true || hasMemory ? (
          // The dream verbs and the view switch are one cluster: in a wrapping
          // bar they move to the next row together, never split mid-group.
          <span className="bar-cluster">
            {memfs === true && !dreamRunning ? (
              <button
                type="button"
                className="link"
                disabled={dreamBusy}
                onClick={() => void startDream()}
              >
                {dreamBusy ? "Starting…" : "Run dream"}
              </button>
            ) : null}
            {memfs === true ? (
              <button
                type="button"
                className="link"
                onClick={() => {
                  setAutoError(null);
                  setAutoOpen(true);
                }}
              >
                {autoLabel}
              </button>
            ) : null}
            {hasMemory ? (
              <Segmented
                label="Memory view"
                value={view}
                options={[
                  { value: "tree", label: "Tree" },
                  { value: "graph", label: "Graph" },
                ]}
                onChange={switchView}
              />
            ) : null}
          </span>
        ) : null}
        <span className="spacer" />
        <button
          type="button"
          className="link"
          onClick={() => void load()}
          title="Refresh memory"
          aria-label="Refresh memory"
        >
          <Icon name="refresh" />
        </button>
      </div>

      {dreamError ? (
        <p className="warning small" role="alert">
          <span>{dreamError}</span>
        </p>
      ) : dreamRunning ? (
        <p className="pane-status" role="status">
          Dream running — memory updates when it finishes; the progress is under {dreamLogWhere}.
        </p>
      ) : dream?.state === "completed" && dream.outcome ? (
        <p className="pane-status" role="status">
          Last dream completed{dream.outcome.at ? ` ${ago(dream.outcome.at)}` : ""} — read{" "}
          {dream.outcome.conversations}{" "}
          {dream.outcome.conversations === 1 ? "conversation" : "conversations"}, rewrote{" "}
          {dream.outcome.filesCommitted} memory{" "}
          {dream.outcome.filesCommitted === 1 ? "file" : "files"}. Its log is under {dreamLogWhere}.
        </p>
      ) : dream?.state === "failed" || dream?.state === "stopped" ? (
        <p className="warning small" role="alert">
          <span>
            Dream {dream.state} — {dream.outcome?.error || "the run stopped before writing memory"}.
            Its log is under {dreamLogWhere}.
          </span>
        </p>
      ) : null}

      {status ? (
        <p className="warning small" role="alert">
          <span>{status}</span>
          <button type="button" className="link" onClick={() => void load()}>
            Try again
          </button>
        </p>
      ) : null}

      {hasMemory && view === "graph" ? (
        graph.linked > 0 || showUnlinked ? (
          <MemoryGraph
            graph={graph}
            unlinked={unlinked}
            showUnlinked={showUnlinked}
            openPath={open?.relative_path ?? null}
            onOpen={openFile}
          />
        ) : (
          <div className="pad">
            <p className="muted">No links yet.</p>
            <p className="muted small">
              Files link to each other by writing <code>[[people/ana]]</code>, and the graph draws
              those links — 0 of {graph.total} files are linked. Use the tree until there are more.
            </p>
          </div>
        )
      ) : null}

      {hasMemory && view === "tree" ? (
        <div className="memory-filter">
          <FilterField placeholder="Filter memory…" value={query} onChange={setQuery} />
        </div>
      ) : null}

      {view === "tree" &&
        (searching ? (
          matches.length === 0 ? (
            <p className="muted pad">No memory files match “{query.trim()}”.</p>
          ) : (
            <ul className="list memory-tree">
              {matches.map((match, index) =>
                fileRow({
                  key: `m:${match.path}:${index}`,
                  name: match.name,
                  entry: match.entry,
                  depth: 0,
                  folder: match.parent,
                }),
              )}
            </ul>
          )
        ) : (
          <ul className="list memory-tree">
            {visible.map((row, index) =>
              row.kind === "dir" ? (
                <li key={`d:${row.path}`}>
                  <button
                    type="button"
                    className="row"
                    style={depthStyle(row.depth)}
                    aria-expanded={openDirs.has(row.path)}
                    onClick={() => toggleDir(row.path)}
                  >
                    <Icon
                      name={openDirs.has(row.path) ? "chevron-down" : "chevron-right"}
                      className="chevron"
                    />
                    <Icon name="folder" />
                    <span className="grow-text">
                      <strong>{row.name}</strong>
                    </span>
                    <span className="muted small">{row.count}</span>
                  </button>
                </li>
              ) : (
                fileRow({
                  key: `f:${row.path}:${index}`,
                  name: row.name,
                  entry: row.entry,
                  depth: row.depth,
                })
              ),
            )}
          </ul>
        ))}

      {hasMemory || status || loading ? null : <p className="muted pad">No memory files yet.</p>}

      {open ? (
        <Sheet
          title={open.relative_path}
          fill
          size="spacious"
          onClose={() => setOpen(null)}
          actions={
            <>
              <button type="button" className="button ghost" onClick={() => setOpen(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="button"
                disabled={draft === open.content}
                onClick={() => void save()}
              >
                Save
              </button>
            </>
          }
        >
          {open.is_system ? <p className="muted small">System file — edit with care.</p> : null}

          <textarea
            className="memory-editor"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />

          <button
            type="button"
            className="link"
            onClick={() => void loadHistory(open.relative_path)}
          >
            History
          </button>

          {history ? (
            <ul className="list compact">
              {history.map((commit) => (
                <li key={commit.sha}>
                  <span className="muted small">
                    {shortDate(commit.timestamp)} · {commit.sha.slice(0, 7)}
                  </span>
                  <div>{commit.message}</div>
                </li>
              ))}
              {history.length === 0 ? (
                <li className="muted pad">No history for this file yet.</li>
              ) : null}
            </ul>
          ) : historyLoading ? (
            <p className="muted small">Loading history…</p>
          ) : null}
          {historyError ? (
            <p className="warning small" role="alert">
              <span>{historyError}</span>
              <button
                type="button"
                className="link"
                onClick={() => open && void loadHistory(open.relative_path)}
              >
                Try again
              </button>
            </p>
          ) : null}
        </Sheet>
      ) : null}

      {autoOpen ? (
        <Sheet
          title="Automatic dream"
          size="compact"
          onClose={() => setAutoOpen(false)}
          status={autoError}
        >
          <ul className="menu-list">
            <MenuRow
              mark="check"
              title="Off"
              description="Never consolidate on a schedule"
              selected={(dream?.schedule ?? "off") === "off"}
              disabled={autoBusy}
              onClick={() => void applyDreamSchedule("off")}
            />
            <MenuRow
              mark="check"
              title="Weekly"
              description="Mondays 04:00, as a task under Tasks"
              selected={dream?.schedule === "weekly"}
              disabled={autoBusy}
              onClick={() => void applyDreamSchedule("weekly")}
            />
            <MenuRow
              mark="check"
              title="Daily"
              description="Every day 04:00, as a task under Tasks"
              selected={dream?.schedule === "daily"}
              disabled={autoBusy}
              onClick={() => void applyDreamSchedule("daily")}
            />
          </ul>
        </Sheet>
      ) : null}
    </div>
  );
}
