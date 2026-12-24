/**
 * One-line, human-readable summaries of tool calls.
 *
 * The transcript used to pretty-print every tool's raw argument JSON, so a
 * shell command read as `{"command": "git status", "description": "…"}` rather
 * than as the command. That is dense on a desktop and unreadable on a phone,
 * which is the screen this UI is built for.
 *
 * The JSON is never thrown away — `MessageList` still shows it behind the same
 * disclosure — so an unrecognised tool loses nothing by falling through.
 */

export interface ToolSummary {
  /** The line that replaces the tool name on the collapsed row. */
  headline: string;
  /** A short second line, when the tool offers one worth showing. */
  subtitle?: string;
  /** Render the headline as code (a command, a path) rather than prose. */
  mono?: boolean;
}

/** Arguments arrive as a JSON string, and mid-stream that string is truncated. */
export function parseToolArgs(args: string | undefined): Record<string, unknown> | null {
  if (!args) return null;
  try {
    const parsed = JSON.parse(args);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    // Still streaming, so not valid JSON yet. The caller falls back to the name.
    return null;
  }
}

function str(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value : "";
}

/**
 * Shorten a path against the agent's working directory.
 *
 * Every agent's cwd is `/work/<agent-id>`, so an unshortened path spends 45
 * characters on a UUID before it says anything. `$MEMORY_DIR` gets the same
 * treatment because memory lives outside the workspace entirely.
 */
export function shortenPath(path: string, cwd: string | null): string {
  if (!path) return "";
  if (cwd && path.startsWith(`${cwd}/`)) return path.slice(cwd.length + 1);
  const memfs = /^\/data\/local-backend\/memfs\/[^/]+\/memory\/(.*)$/.exec(path);
  if (memfs?.[1]) return `memory/${memfs[1]}`;
  return path;
}

/** How many entries an array-valued argument holds. */
/**
 * The files a launch carries, said as briefly as the line allows.
 *
 * Upstream takes up to 10 paths (`file_paths` on `Handoff`, `Agent` and
 * `SendAgentMessage`) and the point of the row is "which ones", so the names come
 * out shortened the way every other path here is, and a long list is counted rather
 * than spelt out. A call with no `file_paths` says nothing — the row stays as it was.
 */
function carriedFiles(args: Record<string, unknown>, cwd: string | null): string {
  const value = args.file_paths;
  if (!Array.isArray(value)) return "";
  const names = value
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .map((item) => shortenPath(item, cwd).split("/").pop() || item);
  if (names.length === 0) return "";
  const shown = names.slice(0, 3).join(", ");
  const rest = names.length - 3;
  return `${names.length} file${names.length === 1 ? "" : "s"}: ${shown}${rest > 0 ? ` +${rest}` : ""}`;
}

function count(args: Record<string, unknown>, key: string): number | null {
  const value = args[key];
  return Array.isArray(value) ? value.length : null;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * The first thing a script says about itself, for the `CodeMode` row.
 *
 * `CodeMode` takes only `code` — no `description` the way `Bash` does — so without this a script
 * renders as its own raw JSON, which on a phone is a wall of semicolons. A model that opens the
 * body with a `//` comment wrote the sentence this row wants; anything else gets the first real
 * line, and the caller clips it.
 */
function scriptHeadline(code: string): ToolSummary | null {
  for (const raw of code.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const comment = /^\/\/\s*(.*)$/.exec(line);
    if (comment) {
      // A bare `//` divider says nothing, so keep looking for a line that does.
      if (comment[1]) return { headline: comment[1].trim(), mono: false };
      continue;
    }
    return { headline: line, mono: true };
  }
  return null;
}

/**
 * A readable line for one tool call, or null to fall back to the tool name.
 *
 * Tool names span three toolsets upstream (Anthropic, Codex, Gemini), so the
 * snake_case aliases are matched alongside the PascalCase ones rather than
 * assuming the default toolset.
 */
export function summarizeToolCall(
  toolName: string | undefined,
  args: Record<string, unknown> | null,
  cwd: string | null,
): ToolSummary | null {
  if (!toolName || !args) return null;
  const path = (key: string) => shortenPath(str(args, key), cwd);

  switch (toolName) {
    case "Bash":
    case "BashOutput":
    case "exec_command": {
      const command = str(args, "command");
      if (!command) return null;
      const description = str(args, "description");
      return {
        headline: `$ ${command}`,
        mono: true,
        ...(description ? { subtitle: description } : {}),
      };
    }

    case "Read":
    case "ReadFile":
    case "read_file":
    case "read_file_gemini": {
      const file = path("file_path") || path("path") || path("absolute_path");
      if (!file) return null;
      const offset = args.offset;
      const limit = args.limit;
      const range =
        typeof offset === "number" || typeof limit === "number"
          ? ` (from line ${typeof offset === "number" ? offset : 1})`
          : "";
      return { headline: `${file}${range}`, mono: true };
    }

    case "Write":
    case "WriteFile":
    case "write_file": {
      const file = path("file_path") || path("path");
      return file ? { headline: file, mono: true } : null;
    }

    case "Edit":
    case "EditFile":
    case "edit_file":
    case "replace": {
      const file = path("file_path") || path("path");
      return file ? { headline: file, mono: true } : null;
    }

    // Removed upstream in letta-code 0.33 (as was `memory` below); kept so
    // older transcripts still read well.
    case "MultiEdit": {
      const file = path("file_path") || path("path");
      if (!file) return null;
      const edits = count(args, "edits");
      return {
        headline: file,
        mono: true,
        ...(edits === null ? {} : { subtitle: plural(edits, "edit") }),
      };
    }

    case "Grep":
    case "GrepFiles":
    case "grep_files":
    case "search_file_content": {
      const pattern = str(args, "pattern") || str(args, "query");
      if (!pattern) return null;
      const where = path("path") || path("cwd");
      return { headline: where ? `${pattern}  in ${where}` : pattern, mono: true };
    }

    case "Glob":
    case "glob_gemini": {
      const pattern = str(args, "pattern");
      if (!pattern) return null;
      const where = path("path");
      return { headline: where ? `${pattern}  in ${where}` : pattern, mono: true };
    }

    case "LS":
    case "ListDir":
    case "list_dir":
    case "list_directory": {
      const dir = path("path") || path("directory_path");
      return dir ? { headline: dir, mono: true } : null;
    }

    case "TodoWrite": {
      const todos = count(args, "todos");
      return todos === null ? null : { headline: plural(todos, "todo") };
    }

    // letta-code 0.34.7: read-only discovery of deferred memfs-v2 memory. The
    // path is already relative to the memory dir, so it needs no shortening.
    case "Memory": {
      const target = path("path");
      return target ? { headline: target, mono: true } : null;
    }

    case "memory": {
      const command = str(args, "command");
      const file = str(args, "file_path");
      if (!command && !file) return null;
      const reason = str(args, "reason");
      return {
        headline: [command, file].filter(Boolean).join("  "),
        mono: true,
        ...(reason ? { subtitle: reason } : {}),
      };
    }

    case "WatchPR": {
      const url = str(args, "url");
      return url ? { headline: url, mono: true } : null;
    }

    // `CodeMode` runs a script the model wrote; `CodeModeWait` (letta-code 0.34.98) waits on one
    // that yielded its result to the background. Both would otherwise print their argument JSON.
    case "CodeMode": {
      return scriptHeadline(str(args, "code"));
    }

    case "CodeModeWait": {
      const task = str(args, "task_id");
      if (!task) return null;
      return {
        headline: task,
        mono: true,
        ...(args.terminate === true ? { subtitle: "terminating the script" } : {}),
      };
    }

    // letta-code 0.34.113: ask to trust this workspace and enable its project hooks and
    // permissions. The tool takes no arguments (its schema is an empty object), so the
    // object of the line is fixed prose, not an argument.
    case "TrustWorkspace": {
      return { headline: "this workspace", mono: false };
    }

    case "Wake": {
      const action = str(args, "action");
      if (!action) return null;
      const name = str(args, "name");
      const cron = str(args, "cron");
      const at = str(args, "scheduled_at");
      const after = args.after_seconds;
      const when = cron
        ? `cron ${cron} (UTC)`
        : at
          ? `at ${at}`
          : typeof after === "number"
            ? `in ${after} s`
            : "";
      return {
        headline: [action, name || str(args, "id")].filter(Boolean).join("  "),
        ...(when ? { subtitle: when } : {}),
      };
    }

    case "Task":
    case "Agent":
    case "Handoff": {
      // 0.34.103 renamed the launch keys to title/task; the retired pair still
      // draws transcripts stored before the rename.
      const job =
        str(args, "title") || str(args, "task") || str(args, "description") || str(args, "prompt");
      if (!job) return null;
      // A Handoff names its runner with `harness`; the older launchers use subagent_type.
      const subagent = str(args, "harness") || str(args, "subagent_type");
      const carried = carriedFiles(args, cwd);
      const parts = [subagent, carried].filter(Boolean);
      return {
        headline: job,
        ...(parts.length > 0 ? { subtitle: parts.join(" · ") } : {}),
      };
    }

    // A follow-up to a worker you already launched. With no files in it this app has
    // never summarised the call, and it keeps not doing so; the one case worth a
    // line is the steer that is handing something over.
    case "SendAgentMessage": {
      const carried = carriedFiles(args, cwd);
      if (!carried) return null;
      const target = str(args, "agent_id") || str(args, "conversation_id");
      return {
        headline: target ? `→ ${target}` : "worker",
        mono: true,
        subtitle: carried,
      };
    }

    case "MessageChannel": {
      const channel = str(args, "channel") || str(args, "channel_id");
      const message = str(args, "message") || str(args, "text");
      if (!channel && !message) return null;
      return {
        headline: channel ? `→ ${channel}` : "→ channel",
        ...(message ? { subtitle: message } : {}),
      };
    }

    // `fetch_webpage` / `web_search`: the native web tools (bff/src/web-tools/).
    case "fetch_webpage":
    case "WebFetch": {
      const url = str(args, "url");
      return url ? { headline: url, mono: true } : null;
    }

    case "web_search":
    case "WebSearch": {
      const query = str(args, "query");
      return query ? { headline: query } : null;
    }

    // `generate_image`: the native image tool (bff/src/images/). The prompt is
    // the whole story of the call, and it is what the approved card mockup
    // shows beside the tool name.
    case "generate_image": {
      const prompt = str(args, "prompt");
      return prompt ? { headline: prompt } : null;
    }

    case "Skill": {
      const skill = str(args, "skill");
      return skill ? { headline: skill, mono: true } : null;
    }

    default:
      return null;
  }
}
