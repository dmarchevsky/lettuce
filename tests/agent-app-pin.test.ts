import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * `scripts/agent-app-pin.sh` decides which agent-app ports a review instance publishes,
 * and its mistakes are silent in the worst direction: a pin it fails to read is not
 * ignored, it is overridden by the value the script then exports, so a flow that asked
 * for ten ports gets the hundred it did not ask for — published, unauthenticated. So the
 * spellings Compose itself accepts are each asserted here, and so is every way a pin can
 * be wrong that must end in a refusal instead of a wider block.
 */
const dir = mkdtempSync(join(tmpdir(), "agent-app-pin-"));

function block(contents: string, offset = 1): { ok: boolean; out: string } {
  const file = join(dir, `env-${Math.random().toString(36).slice(2)}`);
  writeFileSync(file, contents);
  const proc = Bun.spawnSync({
    cmd: [
      "bash",
      "-c",
      'source "$1"; agent_app_block "$2" "$3"',
      "pin",
      join(import.meta.dir, "..", "scripts", "agent-app-pin.sh"),
      file,
      String(offset),
    ],
  });
  return { ok: proc.exitCode === 0, out: proc.stdout.toString().trim() + proc.stderr.toString() };
}

describe("a review instance's agent-app block", () => {
  test("with nothing pinned it is the instance's own slice of the default range", () => {
    expect(block("").out).toBe("3000-3099 3100-3199");
    // Instance N sits at 3000+N*100, beside the machine's own block.
    expect(block("", 3).out).toBe("3000-3099 3300-3399");
  });

  test("a narrow pin narrows both sides together", () => {
    expect(block("AGENT_APP_PORTS=3000-3009\n").out).toBe("3000-3009 3100-3109");
    expect(block("AGENT_APP_PORTS=4100-4119\n", 2).out).toBe("4100-4119 3200-3219");
    expect(block("AGENT_APP_PORTS=3005\n").out).toBe("3005-3005 3100-3100");
  });

  test("it is read the way Compose reads the same line", () => {
    // Every one of these is a value Compose would use. Read wrong, the script would
    // export its own default over the top of it: the pin silently becoming a hundred
    // published ports is the whole reason this file is separate from its caller.
    // Compose allows no spaces around `=`, so every spelling here is one it accepts;
    // an oddity it does not accept is not a pin, and the default is the honest answer.
    for (const line of [
      "AGENT_APP_PORTS=3000-3099",
      "export AGENT_APP_PORTS=3000-3099",
      'AGENT_APP_PORTS="3000-3099"',
      "AGENT_APP_PORTS='3000-3099'",
      "AGENT_APP_PORTS=3000-3099 # the machine's everyday block",
      "AGENT_APP_PORTS=3000-3099\r",
    ]) {
      expect(block(`${line}\n`).out).toBe("3000-3099 3100-3199");
    }
    // Last occurrence wins, and a commented-out one is not a pin at all.
    expect(block("# AGENT_APP_PORTS=4000-4009\nAGENT_APP_PORTS=4100-4119\n").out).toBe(
      "4100-4119 3100-3119",
    );
    expect(block("# AGENT_APP_PORTS=4000-4009\n").out).toBe("3000-3099 3100-3199");
  });

  test("the host side may be pinned along with it", () => {
    expect(block("AGENT_APP_PORTS=3000-3009\nAGENT_APPS_HOST_PORTS=3000-3009\n").out).toBe(
      "3000-3009 3000-3009",
    );
    // …at whatever numbers, since pinning the host side is saying "I know what I am
    // doing": this flow's instance takes the machine's own numbers outright.
    expect(block("AGENT_APP_PORTS=3000-3009\nAGENT_APPS_HOST_PORTS=3000-3009\n").out).toBe(
      "3000-3009 3000-3009",
    );
  });

  test("a block wider than the instance's slice is refused", () => {
    const wide = block("AGENT_APP_PORTS=3000-3200\n");
    expect(wide.ok).toBe(false);
    expect(wide.out).toContain("own slice is 100 ports");
    // Inverted and out-of-ports are refused naming the variable, not arithmetic noise.
    const inverted = block("AGENT_APP_PORTS=3009-3000\n");
    expect(inverted.ok).toBe(false);
    expect(inverted.out).toContain('AGENT_APP_PORTS is "3009-3000"');
    for (const junk of ["nonsense", "3000-abc", "3000-3009-3011", "-"]) {
      const bad = block(`AGENT_APP_PORTS=${junk}\n`);
      expect(bad.ok).toBe(false);
      expect(bad.out).toContain("AGENT_APP_PORTS");
    }
  });

  test("two sides of different lengths are refused, because nothing else before the BFF would", () => {
    const mismatch = block("AGENT_APP_PORTS=3000-3009\nAGENT_APPS_HOST_PORTS=4000-4099\n");
    expect(mismatch.ok).toBe(false);
    expect(mismatch.out).toContain("same length");
  });
});
