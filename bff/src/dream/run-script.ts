/**
 * Composition of the two fixed per-agent dream files — `prompt.md` and `run.sh` —
 * under the task-logs root: `$TASK_LOG_ROOT/dream/<agent-id>/`.
 *
 * One script, two carriers (design.md D1/D1b): a manual `launch_subagent` run
 * and the per-agent cron task both execute `sh run.sh <carrier>`, so the corpus,
 * the publish rule and the single-flight lock are one thing, twice used. The
 * script is BFF-authored fixed text — nothing user-controlled is interpolated
 * beyond the agent id, which `composeRunScript` validates first.
 *
 * The script itself runs *inside the app-server container* (a carrier's Bash
 * tool executes it there), which is why it is plain `/bin/sh` and reaches the
 * memfs repos through `DREAM_MEMFS`, the same default as the store layout
 * (`/data/local-backend/memfs/<agent-id>/memory`). `DREAM_ROOT` and
 * `DREAM_MEMFS` exist so the colocated test can run the real script against
 * fixture directories; production never sets them.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Same default as `createTaskLogStore` — one root, one tree. */
export const DREAM_ROOT_DEFAULT = "/var/lettuce/task-logs";

/** Corpus cap: newest N of the agent's exported sessions. `DREAM_MAX_SESSIONS` overrides. */
export const DEFAULT_MAX_SESSIONS = 50;

/** An id interpolated into shell text gets a stricter grammar than `isAgentId`. */
const SAFE_AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;

export function dreamDir(root: string, agentId: string): string {
  return join(root, "dream", agentId);
}

export function scriptPath(root: string, agentId: string): string {
  return join(dreamDir(root, agentId), "run.sh");
}

/** The carrier brief both carriers hand the agent: run the script, report its line. */
export function carrierBrief(root: string, agentId: string, carrier: "manual" | "auto"): string {
  const path = scriptPath(root, agentId);
  return (
    `With the Bash tool, run exactly \`sh ${path} ${carrier}\` (it may run up to two hours; ` +
    "use background mode and watch it). When it prints its RESULT line, reply with exactly that line."
  );
}

/** The focused consolidation prompt (adapted from upstream's dream prompt). */
export function composePrompt(): string {
  return `You are consolidating the memory of a self-hosted personal assistant into \`$MEMORY_DIR\`. Its own past conversations are in \`{{corpus}}\`. A future assistant starts from this memory and helps the same person with similar requests. Dream over the corpus: extract durable facts, standing and evolving user preferences, recurring routines, and cross-session lessons (what made attempts succeed or fail), and write them into memory.

Load \`maintaining-core-memory\` and \`maintaining-deferred-memory\` first, then inspect \`{{corpus}}\` and pick the lightest structure that covers the evidence cleanly. If the evidence fits in your context, read and write the memory yourself; do not build a parallel pipeline for a handful of files.

The result:
- \`$MEMORY_DIR/MEMORY.md\` is the root index. Put declarative facts, decisions, and standing user preferences in memory files, and repeatable procedures in skills.
- Memory contains no conversation ids, model names, or one-off session mechanics.
- Capture durable facts, preferences, and procedures with the conditions under which they apply.
- Learn only from \`{{corpus}}\`. Do not search the filesystem for other transcripts, memory, or task material.
- Never write a persona file (no \`persona.md\`, nothing that rewrites the agent's identity). Identity is not yours to write; consolidate memory files only.
- Before you finish, everything must be committed on the current branch of the git repository at \`$MEMORY_DIR\`, and \`git status\` must be clean. Anything left uncommitted is lost.
`;
}

/** The fixed run script for one agent. `agentId` must satisfy `SAFE_AGENT_ID`. */
export function composeRunScript(agentId: string): string {
  if (!SAFE_AGENT_ID.test(agentId)) throw new Error("Not a safe agent id for a run script");
  return `#!/bin/sh
# Lettuce dream run for agent ${agentId} — composed by bff/src/dream/run-script.ts.
# Fixed text: edit the module, never this file; it is rewritten on every prepare.
# Carrier: $1 = manual | auto (recorded in result.json, and it decides nothing else).
set -u

ROOT="\${DREAM_ROOT:-/var/lettuce/task-logs}"
MEMFS="\${DREAM_MEMFS:-/data/local-backend/memfs}"
AGENT_ID="${agentId}"
CARRIER="\${1:-manual}"
MAX_SESSIONS="\${DREAM_MAX_SESSIONS:-50}"

DIR="$ROOT/dream/$AGENT_ID"
# The pid is zero-padded so run directories sort in time order lexically.
RUN="$DIR/runs/$(date -u +%Y%m%dT%H%M%SZ)-$(printf '%06d' $$)"
DREAM_LOG="$RUN/dream.log"

json_clean() { printf '%s' "$1" | tr -d '"\\\\'; }

write_result() {
  # $1 status, $2 conversations, $3 files_committed, optional $4 error
  err="\${4:-}"
  mkdir -p "$RUN"
  if [ -n "$err" ]; then
    printf '{"carrier":"%s","status":"%s","conversations":%s,"files_committed":%s,"error":"%s"}\\n' \\
      "$CARRIER" "$1" "$2" "$3" "$(json_clean "$err")" > "$RUN/result.json"
  else
    printf '{"carrier":"%s","status":"%s","conversations":%s,"files_committed":%s}\\n' \\
      "$CARRIER" "$1" "$2" "$3" > "$RUN/result.json"
  fi
}

fail() {
  trap - EXIT
  reason="$1"
  if [ -f "$DREAM_LOG" ]; then
    last_line="$(tail -n 1 "$DREAM_LOG" | tr -d '\\n')"
    [ -n "$last_line" ] && reason="$reason: $last_line"
  fi
  # The stream-json log's last line can be a huge JSON event; the pane line
  # carries a reason, not a blob.
  reason="$(printf '%s' "$reason" | cut -c1-200)"
  write_result failed 0 0 "$reason"
  echo "RESULT: failed - $reason"
  exit 1
}

# Single flight (design.md D4): one dream per agent, whichever carrier started
# it. The BFF probes this same lock with \`flock -n\`; a crashed run releases the
# lock with the process, so it never sticks "running".
mkdir -p "$DIR" "$RUN"
exec 9>"$DIR/lock" || fail "cannot open the agent lock"
flock -n 9 || { write_result busy 0 0; echo "RESULT: busy - a dream run is already active for this agent"; exit 0; }
# Retention: these run dirs are outside the task-log scanner's pattern (not
# letta-background-*), so nothing else prunes them. A week of evidence is kept.
find "$DIR/runs" -mindepth 1 -maxdepth 1 -type d -mtime +7 -exec rm -rf {} + 2>/dev/null || true
FINISHED=""
trap 'if [ -z "$FINISHED" ]; then fail "dream run stopped before it finished"; fi' EXIT

# 1. Export every local transcript, then keep only this agent's sessions —
#    newest first, capped (design.md D2).
letta trajectories export --source letta-code --out "$RUN/export" >/dev/null || fail "trajectory export failed"
N="$(node - "$RUN/export/manifest.json" "$RUN/export" "$RUN/corpus" "$AGENT_ID" "$MAX_SESSIONS" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const [manifestPath, exportDir, corpusDir, agentId, capRaw] = process.argv.slice(2);
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const cap = Number.parseInt(capRaw, 10) || 50;
const key = (s) => String(s.startedAt || path.basename(String(s.file || "")));
const mine = (manifest.sessions || [])
  .filter((s) => typeof s.id === "string" && s.id.startsWith(agentId + "/"))
  .sort((a, b) => key(b).localeCompare(key(a)));
const picked = mine.slice(0, cap);
if (picked.length === 0) {
  console.error("no transcripts");
  process.exit(1);
}
fs.mkdirSync(corpusDir, { recursive: true });
for (const s of picked) {
  fs.copyFileSync(path.resolve(exportDir, s.file), path.join(corpusDir, path.basename(s.file)));
}
console.log(String(picked.length));
NODE
)" || fail "no transcripts for this agent"
[ -n "$N" ] || fail "no transcripts for this agent"

DST="$MEMFS/$AGENT_ID/memory"
[ -d "$DST/.git" ] || fail "the agent memory repository is missing"
PRE_REV="$(git -C "$DST" rev-parse HEAD)" || fail "cannot read the memory repository"

# 2. Consolidate with the local dream worker. \`role:subagent\` keeps upstream's
#    own hidden rule from listing the scratch agent (design.md D3).
letta dream "$RUN/corpus" --prompt-file "$DIR/prompt.md" --backend local --output-format stream-json --tags role:subagent > "$DREAM_LOG" || fail "letta dream failed"

# The scratch agent's id comes off the init event, never guessed.
INIT_LINE="$(grep -m1 '"subtype"[[:space:]]*:[[:space:]]*"init"' "$DREAM_LOG" || true)"
SCRATCH="$(printf '%s' "$INIT_LINE" | sed -n 's/.*"agent_id"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p')"
[ -n "$SCRATCH" ] || fail "the dream run wrote no init event"

# 3. Publish (design.md D3). Two shapes occur:
#    - the scratch agent materialized its own memfs: its memory is copied in
#      (every file except .git and persona.md — identity is not consolidated), or
#    - the local backend handed the scratch agent this very repo as its memory
#      and the run committed straight here (no scratch directory exists).
#    Either way the run's work is the commit range from PRE_REV to HEAD.
SRC="$MEMFS/$SCRATCH/memory"
if [ -d "$SRC" ]; then
  ( cd "$SRC" && tar cf - --exclude=./.git --exclude=./persona.md . ) | ( cd "$DST" && tar xf - ) \\
    || fail "publishing the memory files failed"
fi

cd "$DST" || fail "cannot enter the memory repository"
# persona.md is never staged, even as a working-tree change: identity is not
# consolidated memory, and a concurrent persona edit must not ride the dream commit.
git add -A -- . ':(exclude)persona.md' || fail "git add failed in the memory repository"
STAGED="$(git diff --cached --name-only | grep -c . || true)"
if [ "\${STAGED:-0}" -gt 0 ]; then
  git -c user.name="lettuce-dream" -c user.email="dream@lettuce.local" \\
    commit -q -m "dream: consolidate $N conversations" || fail "the memory commit failed"
fi
# The count is the whole PRE_REV..HEAD range, so a run that committed under its
# own name counts too; persona is excluded even if the scratch committed one.
FILES="$(git diff --name-only "$PRE_REV" HEAD -- . ':(exclude)persona.md' | grep -c . || true)"
# Staging can never stage persona; a scratch that commits it alone is still
# caught here — identity changed is never a clean completed run.
if git diff --name-only "$PRE_REV" HEAD -- persona.md | grep -q .; then
  fail "the dream run rewrote persona.md — identity is not consolidated memory"
fi
if [ "\${FILES:-0}" -eq 0 ]; then fail "the dream run changed no memory files"; fi

FINISHED=1
write_result completed "$N" "$FILES"
echo "RESULT: completed - $N conversations read, $FILES memory files committed"
exit 0
`;
}

/** Idempotent: both files are rewritten on every call, so a BFF change lands. */
export async function ensureDreamScript(
  root: string,
  agentId: string,
): Promise<{ scriptPath: string; promptPath: string }> {
  const dir = dreamDir(root, agentId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "prompt.md"), composePrompt());
  const script = scriptPath(root, agentId);
  await writeFile(script, composeRunScript(agentId), { mode: 0o755 });
  return { scriptPath: script, promptPath: join(dir, "prompt.md") };
}
