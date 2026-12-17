/**
 * The composed run script executed for real, in a temp tree, against a stub
 * `letta` on PATH: the export filter, the dream flags, the publish/commit rule
 * and the lock are proven by running `run.sh`, not by reading its text — so
 * removing a guard line from the script turns this file red.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { composeRunScript, ensureDreamScript } from "./run-script.ts";

const AGENT = "agent-A";

const suite = mkdtempSync(join(tmpdir(), "dream-script-"));

/** One fresh pair of (task-logs root, memfs root) per test — runs must not share state. */
function freshDirs(name: string): { root: string; memfs: string; path: string } {
  const dir = join(suite, name);
  const root = join(dir, "task-logs");
  const memfs = join(dir, "memfs");
  mkdirSync(root, { recursive: true });
  mkdirSync(join(memfs, AGENT, "memory"), { recursive: true });
  git(["init", "-q", join(memfs, AGENT, "memory")]);
  writeFileSync(join(memfs, AGENT, "memory", "persona.md"), "the original persona bytes\n");
  writeFileSync(join(memfs, AGENT, "memory", "old.md"), "an old memory file\n");
  git(["-C", join(memfs, AGENT, "memory"), "add", "-A"]);
  git([
    "-C",
    join(memfs, AGENT, "memory"),
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@lettuce.local",
    "commit",
    "-qm",
    "seed",
  ]);
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "letta"), LETTA_STUB, { mode: 0o755 });
  return { root, memfs, path: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}` };
}

function git(args: string[]): string {
  try {
    return execFileSync("git", args, { encoding: "utf8" });
  } catch (error) {
    throw new Error(`git ${args.join(" ")}: ${String(error)}`);
  }
}

/**
 * The stub stands in for both `letta` verbs the script calls. Export writes a
 * manifest with sessions for agents A and B (B newest of all, so a filter bug
 * cannot hide behind ordering); dream prints the init event and builds a
 * scratch memory repo of its own — persona included, so the publish rule has
 * something to refuse.
 */
const LETTA_STUB = `#!/bin/sh
if [ "$1" = trajectories ]; then
  out=""
  prev=""
  for a in "$@"; do
    [ "$prev" = "--out" ] && out="$a"
    prev="$a"
  done
  mkdir -p "$out/letta-code"
  printf '[{"role":"user","content":"a-one"}]' > "$out/letta-code/20250101T100000Z_aaa.json"
  printf '[{"role":"user","content":"a-two"}]' > "$out/letta-code/20250102T100000Z_bbb.json"
  printf '[{"role":"user","content":"b-other"}]' > "$out/letta-code/20250103T100000Z_ccc.json"
  cat > "$out/manifest.json" <<'MAN'
{"version":1,"sessions":[
 {"source":"letta-code","id":"agent-A/conv1","file":"letta-code/20250101T100000Z_aaa.json","startedAt":"2025-01-01T10:00:00Z"},
 {"source":"letta-code","id":"agent-A/conv2","file":"letta-code/20250102T100000Z_bbb.json","startedAt":"2025-01-02T10:00:00Z"},
 {"source":"letta-code","id":"agent-B/conv9","file":"letta-code/20250103T100000Z_ccc.json","startedAt":"2025-01-03T10:00:00Z"}
]}
MAN
  echo "exported 3 session(s)"
  exit 0
fi
if [ "$1" = dream ]; then
  corpus="$2"
  files=0
  for f in "$corpus"/*.json; do [ -f "$f" ] && files=$((files+1)); done
  echo "dream over $files file(s) args: $*"
  echo '{"type":"system","subtype":"init","agent_id":"agent-local-scratch"}'
  if [ -n "$DREAM_STUB_NOOP" ]; then
    exit 0
  fi
  if [ -n "$DREAM_STUB_DIRECT" ]; then
    # The local-backend shape: the scratch agent's memory IS the target repo,
    # so the run commits straight there and no scratch directory is made.
    mem="$DREAM_MEMFS/agent-A/memory"
    printf 'directly consolidated\n' > "$mem/facts.md"
    printf 'direct root index\n' > "$mem/MEMORY.md"
    [ "$DREAM_STUB_PERSONA" = 1 ] && printf 'rewritten identity\n' > "$mem/persona.md"
    git -C "$mem" add -A
    git -C "$mem" -c user.name=Muggy -c user.email=m@lettuce.local commit -qm "memory(dream): direct consolidation"
    exit 0
  fi
  mem="$DREAM_MEMFS/agent-local-scratch/memory"
  mkdir -p "$mem/topics"
  git init -q "$mem"
  printf 'scratch persona must never be published\\n' > "$mem/persona.md"
  printf 'consolidated facts\\n' > "$mem/facts.md"
  printf 'root index\\n' > "$mem/MEMORY.md"
  printf 'topic notes\\n' > "$mem/topics/x.md"
  git -C "$mem" add -A
  git -C "$mem" -c user.name=s -c user.email=s@lettuce.local commit -qm scratch
  exit 0
fi
echo "stub letta: unhandled: $*" >&2
exit 1
`;

async function runScript(
  dirs: { root: string; memfs: string; path: string },
  extra: Record<string, string> = {},
): Promise<{
  code: number | null;
  stdout: string;
}> {
  const { scriptPath } = await ensureDreamScript(dirs.root, AGENT);
  const proc = Bun.spawn(["sh", scriptPath, "manual"], {
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      DREAM_ROOT: dirs.root,
      DREAM_MEMFS: dirs.memfs,
      PATH: dirs.path,
      HOME: suite,
      ...extra,
    },
  });
  const code = await proc.exited;
  return { code, stdout: await new Response(proc.stdout).text() };
}

function runDirs(root: string): string[] {
  const dir = join(root, "dream", AGENT, "runs");
  if (!existsSync(dir)) return [];
  return readdirSorted(dir);
}

function readdirSorted(dir: string): string[] {
  return readdirSync(dir).sort();
}

function newestResult(root: string): Record<string, unknown> {
  const dirs = runDirs(root);
  const last = dirs[dirs.length - 1];
  if (!last) throw new Error("no run directories");
  return JSON.parse(readFileSync(join(root, "dream", AGENT, "runs", last, "result.json"), "utf8"));
}

let completed: { root: string; memfs: string; path: string };

beforeAll(async () => {
  // One full successful run backs three of the four tests.
  completed = freshDirs("completed");
  const run = await runScript(completed);
  expect([run.code, run.stdout]).toEqual([0, expect.stringContaining("RESULT: completed")]);
  expect(run.stdout).toContain("RESULT: completed");
});

afterAll(() => {
  rmSync(suite, { recursive: true, force: true });
});

describe("dream run script", () => {
  test("export step keeps only this agent's sessions", () => {
    const dirs = runDirs(completed.root);
    const last = dirs[dirs.length - 1];
    if (!last) throw new Error("the run wrote no run directory");
    const corpus = join(completed.root, "dream", AGENT, "runs", last, "corpus");
    const files = readdirSorted(corpus);
    expect(files.length).toBe(2);
    const bodies = files.map((f) => readFileSync(join(corpus, f), "utf8")).join("");
    expect(bodies).toContain("a-one");
    expect(bodies).toContain("a-two");
    expect(bodies).not.toContain("b-other");
  });

  test("dream command carries the role:subagent tag", () => {
    const script = composeRunScript(AGENT);
    expect(script).toContain('letta dream "$RUN/corpus"');
    expect(script).toContain("--prompt-file");
    expect(script).toContain("--tags role:subagent");
    // The publish step is what the tag protects: the scratch agent stays hidden.
    expect(script).toContain("persona.md");
  });

  test("the commit never stages persona; retention bounds the run dirs", () => {
    const script = composeRunScript(AGENT);
    // A concurrent persona edit must not ride the dream commit.
    expect(script).toContain("git add -A -- . ':(exclude)persona.md'");
    // The failure reason reaches the pane line, so it is bounded.
    expect(script).toContain("cut -c1-200");
    // Nothing else prunes dream run dirs — the script keeps a week of them.
    expect(script).toContain("-mtime +7 -exec rm -rf {} +");
    // Zero-padded pid: run dirs sort in time order lexically.
    expect(script).toContain("printf '%06d' $$");
  });

  test("publish commits memory files and never touches persona.md", () => {
    const memory = join(completed.memfs, AGENT, "memory");
    expect(readFileSync(join(memory, "persona.md"), "utf8")).toBe("the original persona bytes\n");
    expect(readFileSync(join(memory, "facts.md"), "utf8")).toBe("consolidated facts\n");
    expect(readFileSync(join(memory, "topics", "x.md"), "utf8")).toBe("topic notes\n");
    const subject = git(["-C", memory, "log", "-1", "--format=%s"]).trim();
    expect(subject).toBe("dream: consolidate 2 conversations");
    expect(git(["-C", memory, "status", "--porcelain"]).trim()).toBe("");
    const result = newestResult(completed.root);
    expect(result).toMatchObject({
      carrier: "manual",
      status: "completed",
      conversations: 2,
      files_committed: 3,
    });
  });

  test("an edited persona.md stays out of the commit and dirty for its owner", async () => {
    // The behavior proof behind the pathspec: persona dirty when the dream runs.
    const dirs = freshDirs("dirty-persona");
    const memory = join(dirs.memfs, AGENT, "memory");
    writeFileSync(join(memory, "persona.md"), "an edit someone else owns\n");
    const run = await runScript(dirs);
    expect(run.stdout).toContain("RESULT: completed");
    expect(readFileSync(join(memory, "persona.md"), "utf8")).toBe("an edit someone else owns\n");
    const committed = git(["-C", memory, "show", "--name-only", "--format=", "HEAD"]);
    expect(committed).toContain("facts.md");
    expect(committed).not.toContain("persona.md");
    // Only that edit is left dirty — nothing else rode the dream commit.
    expect(git(["-C", memory, "status", "--porcelain"]).trimEnd()).toBe(" M persona.md");
  });

  test("a dream that commits straight into the agent repo counts as completed", async () => {
    // The local-backend shape the operator's run proved: the scratch agent's
    // memory IS the agent's repo; there is no separate scratch directory.
    const dirs = freshDirs("direct-commit");
    const run = await runScript(dirs, { DREAM_STUB_DIRECT: "1" });
    expect(run.stdout).toContain("RESULT: completed");
    const memory = join(dirs.memfs, AGENT, "memory");
    expect(readFileSync(join(memory, "facts.md"), "utf8")).toBe("directly consolidated\n");
    expect(readFileSync(join(memory, "persona.md"), "utf8")).toBe("the original persona bytes\n");
    // Exactly the stub's commit above the seed — the script adds no second one.
    const subjects = git(["-C", memory, "log", "--format=%s"]).trim().split("\n");
    expect(subjects).toEqual(["memory(dream): direct consolidation", "seed"]);
    expect(git(["-C", memory, "status", "--porcelain"]).trim()).toBe("");
    expect(newestResult(dirs.root)).toMatchObject({
      status: "completed",
      conversations: 2,
      files_committed: 2,
    });
  });

  test("a run that changes no memory fails instead of completing empty", async () => {
    const dirs = freshDirs("noop-run");
    const run = await runScript(dirs, { DREAM_STUB_NOOP: "1" });
    expect(run.stdout).toContain("RESULT: failed - the dream run changed no memory files");
    expect(newestResult(dirs.root)).toMatchObject({
      status: "failed",
      error: expect.stringContaining("changed no memory files"),
    });
  });

  test("a scratch that rewrites persona.md fails the run", async () => {
    // Staging can never stage persona; this proves the commit-range check
    // catches a scratch that commits identity on its own.
    const dirs = freshDirs("persona-touched");
    const run = await runScript(dirs, { DREAM_STUB_DIRECT: "1", DREAM_STUB_PERSONA: "1" });
    expect(run.stdout).toContain("RESULT: failed - the dream run rewrote persona.md");
    expect(newestResult(dirs.root)).toMatchObject({
      status: "failed",
      error: expect.stringContaining("persona.md"),
    });
  });

  test("a second concurrent script run exits busy", async () => {
    const dirs = freshDirs("busy");
    const { scriptPath } = await ensureDreamScript(dirs.root, AGENT);
    const lock = join(dirs.root, "dream", AGENT, "lock");
    const holder = Bun.spawn(["flock", "-n", lock, "-c", "sleep 5"]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const proc = Bun.spawn(["sh", scriptPath, "auto"], {
      stdout: "pipe",
      env: { ...process.env, DREAM_ROOT: dirs.root, DREAM_MEMFS: dirs.memfs, PATH: dirs.path },
    });
    const stdout = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    expect(stdout).toContain("RESULT: busy");
    expect(newestResult(dirs.root)).toMatchObject({ status: "busy", carrier: "auto" });
    // The busy run changed nothing in the memory repo — no commit after the seed.
    const memory = join(dirs.memfs, AGENT, "memory");
    expect(git(["-C", memory, "log", "--format=%s"]).trim()).toBe("seed");
    holder.kill();
  });
});
