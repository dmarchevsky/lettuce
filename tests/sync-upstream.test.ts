/**
 * `scripts/sync-upstream.sh` argument parsing and the flow-dir checkout guard (r41).
 *
 * The script's sibling default once resolved inside `.dev-flow/<slug>/` from a
 * flow worktree and silently cloned a second multi-hundred-MB copy of upstream
 * there. These tests prove the two lines of defense offline: the guard refuses
 * any checkout path under a `.dev-flow/` tree (even one the operator exported),
 * and the usage checks refuse a malformed command before the script can reach
 * the clone. No network, no real sibling checkout, nothing applied.
 */
import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = join(ROOT, "scripts/sync-upstream.sh");

/**
 * A throwaway dir made OUTSIDE any .dev-flow/ tree. `bun run verify` points
 * TMPDIR at the flow's own tmp dir (under .dev-flow/), so the default guard
 * tests must not inherit it: aim at the OS temp dir itself. (A path that merely
 * contains ".dev-flow", like bun's own ~/.bun install dir, does not trip the
 * guard — only a real `/.dev-flow/` segment does.)
 */
function outsideScratch(): string {
  const osTmp = process.platform === "win32" ? tmpdir() : "/tmp";
  return mkdtempSync(join(osTmp, "lettuce-sync-test-"));
}

/**
 * Run the script as if it lived in its own git repo at `<tmp>/repo`, so the
 * resolved default never points at the real sibling checkout. `cwd` defaults
 * inside a `.dev-flow/` path to wear a flow worktree's clothes.
 */
function run(args: string[], opts: { lettadir?: string; cwd?: string } = {}) {
  const tmp = outsideScratch();
  try {
    const repo = join(tmp, "repo");
    mkdirSync(join(repo, "scripts"), { recursive: true });
    cpSync(SCRIPT, join(repo, "scripts/sync-upstream.sh"));
    const probe = Bun.spawnSync({
      cmd: ["git", "init", "-q", repo],
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(probe.exitCode).toBe(0);
    const cwd = opts.cwd ?? join(tmp, ".dev-flow", "x", "worktree");
    mkdirSync(cwd, { recursive: true });
    const r = Bun.spawnSync({
      cmd: ["bash", join(repo, "scripts/sync-upstream.sh"), ...args],
      cwd,
      env: { ...process.env, LETTA_CODE_DIR: opts.lettadir ?? "" },
      stdout: "pipe",
      stderr: "pipe",
    });
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

test("a bare non-tag argument is refused before anything is touched", () => {
  const r = run([]);
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("Usage:");
  const bad = run(["main"]);
  expect(bad.code).not.toBe(0);
  expect(bad.err).toContain("Usage:");
});

test("--report without exactly one tag is refused", () => {
  const noTag = run(["--report"]);
  expect(noTag.code).not.toBe(0);
  expect(noTag.err).toContain("--report");
  const twoTags = run(["--report", "v1.2.3", "v1.2.4"]);
  expect(twoTags.code).not.toBe(0);
  expect(twoTags.err).toContain("--report");
});

test("a checkout under .dev-flow/ is refused even when exported (r41)", () => {
  const r = run(["v1.2.3"], { lettadir: "/tmp/fake/.dev-flow/some-slug/letta-code" });
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("Refusing to use a letta-code checkout under .dev-flow/");
});

test("a RELATIVE checkout under .dev-flow/ is refused too (guard normalizes)", () => {
  // The cwd here is inside .dev-flow/, so the relative path resolves into the
  // flow tree — the raw-string guard once let exactly this through.
  const r = run(["v1.2.3"], { lettadir: ".dev-flow/sneaky/letta-code" });
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("Refusing to use a letta-code checkout under .dev-flow/");
  expect(r.err).toContain(".dev-flow/sneaky/letta-code");
});

test("a valid tag outside .dev-flow/ passes the guard and the arg checks", () => {
  // --report never clones, so with no local checkout the next line the script
  // reaches is the checkout check — proof the guard and validation did not stop it.
  const r = run(["--report", "v1.2.3"]);
  expect(r.err).not.toContain("Refusing");
  expect(r.err).not.toContain("Usage:");
  expect(r.err).toContain("No local checkout");
});
