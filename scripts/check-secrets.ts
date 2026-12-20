/**
 * A fake credential that reads real fails CI's gitleaks job only after the PR
 * opens — once that stalled a release for ~15 minutes (r88) because nothing in
 * `bun run verify` ran an equivalent scan locally. Two paths, in order of
 * fidelity:
 *
 * 1. **gitleaks, when the binary is installed.** It scans exactly what CI
 *    scans for a change — `origin/main..HEAD` — with the repo's own
 *    `.gitleaks.toml`, so the local verdict matches the remote one. A missing
 *    `origin/main` ref is skipped, not failed (fresh clones, shallow CI trees).
 * 2. **An entropy scan over test fixtures, always.** Test files are where fake
 *    credentials get invented. A line naming a secret (`token`, `secret`,
 *    `api_key`, `password`, `credential`, case-insensitive) whose quoted value
 *    is ≥16 chars of credential alphabet with Shannon entropy ≥ 4.0 is flagged
 *    unless it carries an obvious-fake marker (`fake`, `throwaway`, `sample`,
 *    `test`, …), appears in `.gitleaks.toml`'s own allowlist (the committed
 *    fakes CI already tolerates, matched per value by prefix so a truncation
 *    cannot hide a longer match), or ends with `check-secrets: allow`. The
 *    credential-name test is line-local by design: a name on one line and the
 *    value on the next is a known, accepted hole of a grep-level heuristic.
 *
 * Values are reported masked — running this gate must not paste a real secret
 * into a log, exactly like `check-prod-info`.
 *
 * Usage: bun scripts/check-secrets.ts
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;

const KEY_MARKERS = /token|secret|api[_-]?key|passwor|credential/i;
const FAKE_MARKERS =
  /(fake|throwaway|sample|example|dummy|placeholder|invalid|demo|changeme|lorem|test|fixture|xyz|abc|0123456789|password|token|secret|key|xxxx)/i;
const VALUE = /["'`]([A-Za-z0-9+/=_.-]{16,})["'`]/g;
const MIN_ENTROPY = 4.0;

function shannon(value: string): number {
  const counts = new Map<string, number>();
  for (const c of value) counts.set(c, (counts.get(c) ?? 0) + 1);
  let ent = 0;
  for (const n of counts.values()) {
    const p = n / value.length;
    ent -= p * Math.log2(p);
  }
  return ent;
}

/** The strings CI's gitleaks already allowlists, read from .gitleaks.toml. */
function loadAllowlist(): string[] {
  try {
    const toml = readFileSync(join(ROOT, ".gitleaks.toml"), "utf8");
    return [...toml.matchAll(/'''([^']+)'''/g)].map((m) => m[1]!).filter((s) => s.length > 8);
  } catch {
    return [];
  }
}

function trackedFilesMatching(re: RegExp): string[] {
  const result = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: ROOT });
  if (result.exitCode !== 0) {
    console.error("git ls-files failed — is this a git checkout?");
    process.exit(1);
  }
  return result.stdout
    .toString()
    .split("\0")
    .filter((f) => f.length > 0 && re.test(f));
}

/** Test code and fixtures — where invented credentials live. */
const TEST_FILE = /(\.test\.[cm]?[jt]sx?|(^|\/)tests?\/|(^|\/)fixtures\/)/;

export interface SecretFinding {
  file: string;
  line: number;
  masked: string;
}

/** The fixture scan over already-read file contents (exported for tests/). */
export function scanFixture(file: string, text: string, allowlist: string[]): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    if (!KEY_MARKERS.test(line)) continue;
    if (line.includes("check-secrets: allow")) continue;
    for (const m of line.matchAll(VALUE)) {
      const value = m[1]!;
      if (FAKE_MARKERS.test(value)) continue;
      // Per-value, never per-line: an allowlisted fake elsewhere on the line
      // must not hide a fresh high-entropy one next to it (a review caught
      // exactly that). Prefix both ways so a truncation cannot hide a longer
      // committed fake.
      if (allowlist.some((a) => value.includes(a) || a.includes(value) || a.startsWith(value)))
        continue;
      if (shannon(value) < MIN_ENTROPY) continue;
      findings.push({
        file,
        line: index + 1,
        masked: `${value.slice(0, 4)}*** (${value.length} chars, entropy ${shannon(value).toFixed(2)})`,
      });
    }
  }
  return findings;
}

function runGitleaks(): boolean {
  let version: { exitCode: number };
  try {
    version = Bun.spawnSync(["gitleaks", "version"], { stdout: "ignore", stderr: "ignore" });
  } catch {
    return false; // not on PATH — Bun throws ENOENT
  }
  if (version.exitCode !== 0) return false;
  const range = Bun.spawnSync(["git", "rev-parse", "--verify", "origin/main"], { cwd: ROOT });
  if (range.exitCode !== 0) {
    console.log("  (gitleaks present but origin/main is unknown — running the fixture scan only)");
    return false;
  }
  console.log("running gitleaks over origin/main..HEAD (same rules as CI)…");
  const scan = Bun.spawnSync(
    [
      "gitleaks",
      "detect",
      "--source",
      ".",
      "-c",
      ".gitleaks.toml",
      "--log-opts",
      "origin/main..HEAD",
      "--redact",
      "--exit-code",
      "1",
      "--no-banner",
    ],
    { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
  );
  if (scan.exitCode !== 0) {
    console.error(new TextDecoder().decode(scan.stderr));
    console.error(
      "\n  CI gitleaks will fail the same way at PR open. Fix the fixture\n" +
        "  (low-entropy fake) or extend .gitleaks.toml — never commit a real value.\n",
    );
    process.exit(1);
  }
  return true;
}

if (import.meta.main) {
  const gitleaksRan = runGitleaks();

  let findings: SecretFinding[] = [];
  if (!gitleaksRan) {
    const allowlist = loadAllowlist();
    let scanned = 0;
    for (const file of trackedFilesMatching(TEST_FILE)) {
      let text: string;
      try {
        text = readFileSync(join(ROOT, file), "utf8");
      } catch {
        continue;
      }
      scanned++;
      findings = findings.concat(scanFixture(file, text, allowlist));
    }
    if (findings.length > 0) {
      console.error(
        `\n✗ check-secrets found ${findings.length} high-entropy credential-like value(s) in test fixtures:\n`,
      );
      for (const f of findings) console.error(`  - ${f.file}:${f.line}: ${f.masked}`);
      console.error(
        "\n  CI gitleaks (generic-api-key) will fail on these at PR open. Use a\n" +
          "  low-entropy fake (short, with a marker word), or a trailing\n" +
          "  `check-secrets: allow` comment on a proven-fake line whose name the\n" +
          "  generic rule would still catch.\n",
      );
      process.exit(1);
    }
    console.log(
      `✓ secrets check green — gitleaks absent, ${scanned} fixture files scanned ` +
        `against ${allowlist.length} allowlisted fake(s)`,
    );
  } else {
    console.log("✓ secrets check green — gitleaks scanned the branch clean");
  }
}
