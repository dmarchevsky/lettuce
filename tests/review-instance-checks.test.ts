import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * `scripts/review-instance-checks.sh` guards the two ways a review instance silently
 * damages the machine or itself: a profile that starts a second bot poller on live
 * credentials, and a host port someone else already listens on — a taken port does not
 * fail the deploy loudly, it fails midway and leaves containers that boot on retry with
 * no bindings (`flow verify` then waits 180 s for a healthy bff nobody can reach).
 * Same testing shape as `agent-app-pin.test.ts`: source the file, call the function.
 */
const CHECKS = join(import.meta.dir, "..", "scripts", "review-instance-checks.sh");
const dir = mkdtempSync(join(tmpdir(), "review-instance-checks-"));

function collisions(
  listening: string,
  bff: number,
  lo: number,
  hi: number,
): { ok: boolean; out: string } {
  const joined = Bun.spawnSync({
    cmd: [
      "bash",
      "-c",
      'source "$1"; printf "%s\\n" "$2" | instance_port_collisions "$3" "$4" "$5"',
      "check",
      CHECKS,
      listening,
      String(bff),
      String(lo),
      String(hi),
    ],
  });
  return { ok: joined.exitCode === 0, out: joined.stdout.toString() };
}

function accountsPresent(dataDir: string): boolean {
  const proc = Bun.spawnSync({
    cmd: ["bash", "-c", 'source "$1"; channel_accounts_present "$2"', "check", CHECKS, dataDir],
  });
  return proc.exitCode === 0;
}

function writeAccounts(dataDir: string, channel: string, body: string): void {
  const dirPath = join(dataDir, "letta-home", "channels", channel);
  mkdirSync(dirPath, { recursive: true });
  writeFileSync(join(dirPath, "accounts.json"), body);
}

describe("a review instance's host-port pre-check", () => {
  test("a free host passes", () => {
    const r = collisions("22\n8080\n3550", 8092, 3200, 3299);
    expect(r.ok).toBe(true);
    expect(r.out).toBe("");
  });

  test("the bff port counts even outside the agent-app block", () => {
    const r = collisions("8092", 8092, 3200, 3299);
    expect(r.ok).toBe(false);
    expect(r.out).toContain("bff port 8092");
  });

  test("every port of the derived agent-app block counts", () => {
    // The r155 shape: a sibling instance pins 3100–3199 while a new one sits at 8092.
    const r = collisions("8099\n3100", 8092, 3100, 3199);
    expect(r.ok).toBe(false);
    expect(r.out).toContain("agent-app host port 3100");
  });

  test("the block edges are inside the block", () => {
    expect(collisions("3299", 8092, 3200, 3299).ok).toBe(false);
    expect(collisions("3200", 8092, 3200, 3299).ok).toBe(false);
    expect(collisions("3300", 8092, 3200, 3299).ok).toBe(true);
  });

  test("noise that is not a port line is ignored", () => {
    expect(collisions("\nabc\n:99\n", 8092, 3200, 3299).ok).toBe(true);
  });
});

describe("the telegram refusal's condition — the instance's own channel store", () => {
  test("no store at all means nothing to steal", () => {
    const d = mkdtempSync(join(dir, "empty-"));
    expect(accountsPresent(d)).toBe(false);
  });

  test("an empty accounts list is still unconfigured", () => {
    const d = mkdtempSync(join(dir, "none-"));
    writeAccounts(d, "telegram", '{"accounts": []}\n');
    expect(accountsPresent(d)).toBe(false);
  });

  test("one configured account in any channel stops the profile", () => {
    for (const channel of ["telegram", "slack", "whatsapp"]) {
      const d = mkdtempSync(join(dir, `one-${channel}-`));
      writeAccounts(d, channel, '{"accounts": [{"channel": "x", "accountId": "a"}]}');
      expect(accountsPresent(d)).toBe(true);
    }
  });

  test("an unparseable store counts as configured — refusing is the safe side of a guess", () => {
    const d = mkdtempSync(join(dir, "junk-"));
    writeAccounts(d, "telegram", "{not json");
    expect(accountsPresent(d)).toBe(true);
  });

  test("accounts under a non-channel directory do not count", () => {
    const d = mkdtempSync(join(dir, "wrong-place-"));
    mkdirSync(join(d, "letta-home", "channels"), { recursive: true });
    writeFileSync(
      join(d, "letta-home", "channels", "accounts.json"),
      '{"accounts":[{"accountId":"a"}]}',
    );
    expect(accountsPresent(d)).toBe(false);
  });
});
