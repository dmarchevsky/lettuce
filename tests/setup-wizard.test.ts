/**
 * The setup wizard's contract, driven the way a scripted run drives it.
 *
 * `scripts/setup.sh` is the only thing between a fresh host and a `docker/.env`
 * the BFF will boot on, so what matters is not the prose on screen but the file
 * it writes and the answers it refuses. The `SETUP_*` presets make every run
 * deterministic — the same code path the operator walks, minus the waiting —
 * and `--out` keeps the repo's own (gitignored, possibly live) `docker/.env`
 * completely out of it.
 */
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SETUP = join(ROOT, "scripts/setup.sh");
const UPDATE = join(ROOT, "scripts/update.sh");
const UI_LIB = join(ROOT, "scripts/lib/ui.sh");

/** Names the wizard is allowed to put in a file (compose reads anything else by hand). */
const KNOWN_KEYS = new Set([
  "PUBLIC_ORIGIN",
  "SESSION_SECRET",
  "LETTA_STATE_DIR",
  "ACCESS",
  "SIGNIN",
  "BFF_BIND",
  "BFF_PORT",
  "ALLOWED_USERS",
  "COMPOSE_PROFILES",
  "TZ",
  "LETTA_IMAGE_NS",
  "CLOUDFLARE_TUNNEL_TOKEN",
  "CF_ACCESS_TEAM_DOMAIN",
  "CF_ACCESS_AUD",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "PUSH_VAPID_PUBLIC_KEY",
  "PUSH_VAPID_PRIVATE_KEY",
  "PUSH_VAPID_CONTACT_EMAIL",
  "AGENT_APP_HOST",
]);

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function runWizard(args: string[], presets: Record<string, string>): Run {
  const env: Record<string, string> = { ...process.env } as Record<string, string>;
  for (const [k, v] of Object.entries(presets)) env[`SETUP_${k}`] = v;
  const r = spawnSync("/usr/bin/env", ["bash", SETUP, "-y", "--no-color", ...args], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });
  return { code: r.status ?? -1, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

function runWizardRaw(args: string[], presets: Record<string, string> = {}): Run {
  const env: Record<string, string> = { ...process.env } as Record<string, string>;
  for (const [k, v] of Object.entries(presets)) env[`SETUP_${k}`] = v;
  const r = spawnSync("/usr/bin/env", ["bash", SETUP, "--no-color", ...args], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });
  return { code: r.status ?? -1, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

/** Parse the generated file the way compose would: KEY=value lines only. */
function parseEnv(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

const scratch: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "lettuce-setup-"));
  scratch.push(d);
  return d;
}
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true });
});

test("the local path writes a minimal, valid env", () => {
  const d = tmp();
  const out = join(d, "docker/.env");
  const r = runWizard(["--out", out], { TARGET: "local", STATE_DIR: join(d, "state") });
  expect(r.code).toBe(0);
  expect(existsSync(out)).toBe(true);

  const env = parseEnv(out);
  // Every generated name is one compose actually forwards.
  for (const key of Object.keys(env)) expect(KNOWN_KEYS.has(key)).toBe(true);
  expect(env.SESSION_SECRET).toMatch(/^[0-9a-f]{64}$/);
  expect(env.LETTA_STATE_DIR).toBe(join(d, "state"));
  expect(env.PUBLIC_ORIGIN).toBe("http://localhost:8090");
  expect(env.ACCESS).toBe("lan");
  expect(env.SIGNIN).toBe("password");
  expect(env.BFF_BIND).toBe("127.0.0.1");
  expect("COMPOSE_PROFILES" in env).toBe(true);
  // The traps the file must warn about even when it does not set them.
  const raw = readFileSync(out, "utf8");
  expect(raw).toContain("Do NOT add LETTA_CODE_VERSION");
  // 0600, because it holds the signing secret.
  expect(statSync(out).mode & 0o777).toBe(0o600);
});

test("the tunnel path sets both axes and the Access trio", () => {
  const d = tmp();
  const out = join(d, "docker/.env");
  const r = runWizard(["--out", out], {
    TARGET: "tunnel",
    STATE_DIR: join(d, "state"),
    TUNNEL_HOST: "app.example.com",
    SIGNIN: "cf-access",
    CF_TUNNEL_TOKEN: "tunnel-token-value",
    CF_TEAM: "acme",
    CF_AUD: "aud-tag",
    ALLOWED_USERS: "you@example.com",
    FEATURES: "search,telegram",
  });
  expect(r.code).toBe(0);
  const env = parseEnv(out);
  expect(env.PUBLIC_ORIGIN).toBe("https://app.example.com");
  expect(env.ACCESS).toBe("cloudflared");
  expect(env.SIGNIN).toBe("cf-access");
  // The tunnel reaches the BFF over Docker's network; a wide published port is a second door.
  expect(env.BFF_BIND).toBe("127.0.0.1");
  expect(env.CLOUDFLARE_TUNNEL_TOKEN).toBe("tunnel-token-value");
  expect(env.CF_ACCESS_TEAM_DOMAIN).toBe("acme");
  expect(env.CF_ACCESS_AUD).toBe("aud-tag");
  expect(env.COMPOSE_PROFILES!.split(/[ ,]/)).toContain("cloudflared");
  expect(env.COMPOSE_PROFILES).toContain("telegram");
});

test("refuses the combinations the BFF refuses at boot", () => {
  const d = tmp();
  // SIGNIN=none with a wide bind (the LAN path): never offered, never written.
  const none = runWizard(["--out", join(d, "a/.env")], {
    TARGET: "net",
    STATE_DIR: join(d, "state"),
    SIGNIN: "none",
  });
  expect(none.code).not.toBe(0);
  expect(existsSync(join(d, "a/.env"))).toBe(false);

  // A relative state dir is the classic state-loss trap; a preset that fails
  // its own rule dies instead of re-asking forever.
  const rel = runWizard(["--out", join(d, "b/.env")], {
    TARGET: "local",
    STATE_DIR: "relative/path",
  });
  expect(rel.code).not.toBe(0);
  expect(rel.stderr + rel.stdout).toContain("absolute");
  expect(existsSync(join(d, "b/.env"))).toBe(false);

  // cf-access without the Access trio.
  const cf = runWizard(["--out", join(d, "c/.env")], {
    TARGET: "tunnel",
    STATE_DIR: join(d, "state"),
    TUNNEL_HOST: "app.example.com",
    SIGNIN: "cf-access",
    CF_TUNNEL_TOKEN: "tok",
  });
  expect(cf.code).not.toBe(0);
  expect(existsSync(join(d, "c/.env"))).toBe(false);
});

test("secrets are never echoed — only masked", () => {
  const d = tmp();
  const secret = "super-secret-client-value";
  const r = runWizard(["--out", join(d, "docker/.env")], {
    TARGET: "net",
    STATE_DIR: join(d, "state"),
    SIGNIN: "google",
    ALLOWED_USERS: "you@example.com",
    GOOGLE_CLIENT_ID: "client-id-value",
    GOOGLE_CLIENT_SECRET: secret,
  });
  expect(r.code).toBe(0);
  expect(parseEnv(join(d, "docker/.env")).GOOGLE_CLIENT_SECRET).toBe(secret);
  // The value reached the file but never the terminal.
  expect(r.stdout).not.toContain(secret);
  expect(r.stderr).not.toContain(secret);
  expect(r.stderr + r.stdout).toContain("client-id-value"); // the public half is fine
});

test("re-running backs the old file up instead of clobbering it", () => {
  const d = tmp();
  const out = join(d, "docker/.env");
  expect(runWizard(["--out", out], { TARGET: "local", STATE_DIR: join(d, "state") }).code).toBe(0);
  const first = readFileSync(out, "utf8");
  const second = runWizard(["--out", out], { TARGET: "local", STATE_DIR: join(d, "state") });
  expect(second.code).toBe(0);
  const backups = readdirSync(dirname(out)).filter((f) => f.startsWith(".env.bak."));
  expect(backups.length).toBe(1);
  expect(readFileSync(join(dirname(out), backups[0]!), "utf8")).toBe(first);
  // The kept secret survives as the default, not a fresh random one.
  expect(parseEnv(out).SESSION_SECRET).toBe(
    parseEnv(join(dirname(out), backups[0]!)).SESSION_SECRET,
  );
});

test("--check reads a live-style file without repeating its secrets", () => {
  const d = tmp();
  const good = join(d, "good/.env");
  expect(runWizard(["--out", good], { TARGET: "local", STATE_DIR: join(d, "state") }).code).toBe(0);
  const ok = spawnSync("/usr/bin/env", ["bash", SETUP, "--check", "--no-color", "--out", good], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  expect(ok.status).toBe(0);

  // A file with the four classic mistakes: exit 1, and the values masked.
  const bad = join(d, "bad/.env");
  mkdirSync(join(d, "bad"), { recursive: true });
  const signing = "shortsecret";
  writeFileSync(
    bad,
    [
      "SESSION_SECRET=" + signing,
      "LETTA_STATE_DIR=relative",
      "SIGNIN=none",
      "BFF_BIND=0.0.0.0",
      "LETTA_IMAGE_TAG=v0.1.0-letta_0.0.1",
      "COMPOSE_PROFILES=",
    ].join("\n"),
  );
  const check = spawnSync("/usr/bin/env", ["bash", SETUP, "--check", "--no-color", "--out", bad], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  expect(check.status).toBe(1);
  const text = check.stdout.toString() + check.stderr.toString();
  expect(text).toContain("LETTA_IMAGE_TAG");
  expect(text).toContain("SIGNIN=none");
  expect(text).not.toContain(signing);
});

test("update.sh carries the wizard's name and help", () => {
  const help = spawnSync("/usr/bin/env", ["bash", UPDATE, "--help"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  expect(help.status).toBe(0);
  expect(help.stdout.toString()).toContain("scripts/update.sh");
  expect(help.stdout.toString()).not.toContain("update-prod");
});

test("a menu answered by number does not steal the next question's answer", () => {
  // Regression: the Enter after the digit stayed in the buffer, the next prompt
  // read an empty line, took its default, and the operator's real answer landed
  // one question late. Drive the TTY branch with a forced ui_tty and a byte pipe.
  const script = `source "${UI_LIB}"; ui_tty() { return 0; }
     printf '3\nfoo\n' | {
       ui_choose V "pick" 1 "one|a" "two|b" "three|c"
       ui_ask W "next" "def"
       printf '%s|%s\n' "$V" "$W"
     }`;
  const r = spawnSync("bash", ["-c", script], { stdio: ["pipe", "pipe", "pipe"], timeout: 20_000 });
  expect(r.stdout.toString().trim()).toBe("c|foo");
});

test("a tunnel with google or password sign-in still gets its token", () => {
  const d = tmp();
  const out = join(d, "docker/.env");
  const r = runWizard(["--out", out], {
    TARGET: "tunnel",
    STATE_DIR: join(d, "state"),
    TUNNEL_HOST: "app.example.com",
    SIGNIN: "google",
    ALLOWED_USERS: "you@example.com",
    GOOGLE_CLIENT_ID: "cid",
    GOOGLE_CLIENT_SECRET: "csecret",
    CF_TUNNEL_TOKEN: "tok-for-any-signin",
  });
  expect(r.code).toBe(0);
  const env = parseEnv(out);
  expect(env.CLOUDFLARE_TUNNEL_TOKEN).toBe("tok-for-any-signin");
  expect(env.SIGNIN).toBe("google");
  expect(env.ACCESS).toBe("cloudflared");
});

test("--non-interactive refuses instead of spinning on a value it cannot default", () => {
  const d = tmp();
  const started = Date.now();
  const r = runWizardRaw(["--non-interactive", "--out", join(d, "docker/.env")], {
    TARGET: "tunnel",
    STATE_DIR: join(d, "state"),
  });
  expect(Date.now() - started).toBeLessThan(30_000);
  expect(r.code).not.toBe(0);
  expect(existsSync(join(d, "docker/.env"))).toBe(false);
});

test("an existing docker/.env is never re-written without --yes", () => {
  const d = tmp();
  const out = join(d, "docker/.env");
  expect(runWizard(["--out", out], { TARGET: "local", STATE_DIR: join(d, "state") }).code).toBe(0);
  const before = readFileSync(out, "utf8");
  const gate = runWizardRaw(["--out", out], { TARGET: "local", STATE_DIR: join(d, "state") });
  expect(gate.code).not.toBe(0);
  expect(gate.stderr).toContain("--check");
  expect(readFileSync(out, "utf8")).toBe(before);
});

test("a re-run carries over what it never asked about, and drops what is poison", () => {
  const d = tmp();
  const out = join(d, "docker/.env");
  expect(runWizard(["--out", out], { TARGET: "local", STATE_DIR: join(d, "state") }).code).toBe(0);
  const first = parseEnv(out);
  writeFileSync(
    out,
    [
      ...readFileSync(out, "utf8").split("\n"),
      "SESSION_TTL_SECONDS=3600",
      "CF_ACCESS_ISSUER=https://old-team.cloudflareaccess.com",
      "LETTA_IMAGE_TAG=v0.0.1-letta_0.0.1",
    ].join("\n"),
  );
  expect(runWizard(["--out", out], { TARGET: "local", STATE_DIR: join(d, "state") }).code).toBe(0);
  const after = parseEnv(out);
  expect(after.SESSION_TTL_SECONDS).toBe("3600");
  expect(after.CF_ACCESS_ISSUER).toBe("https://old-team.cloudflareaccess.com");
  // The poison keys are dropped, not carried, and the run says so.
  expect(after.LETTA_IMAGE_TAG).toBeUndefined();
  expect(first.SESSION_SECRET).toBe(after.SESSION_SECRET);
});

test("--check catches enums, entropy, allowlist format and removed variables", () => {
  const d = tmp();
  mkdirSync(join(d, "bad"), { recursive: true });
  const bad = join(d, "bad/.env");
  writeFileSync(
    bad,
    [
      "SESSION_SECRET=" + "a".repeat(40),
      "PUBLIC_ORIGIN=http://localhost:8090",
      "SIGNIN=passwordd",
      "ALLOWED_USERS=notanemail",
      "DEV_BYPASS_EMAIL=sneaky@example.com",
      "LETTA_STATE_DIR=relative",
      "COMPOSE_PROFILES=",
    ].join("\n"),
  );
  const check = spawnSync("/usr/bin/env", ["bash", SETUP, "--check", "--no-color", "--out", bad], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  expect(check.status).toBe(1);
  const text = check.stdout.toString() + check.stderr.toString();
  expect(text).toContain("SIGNIN='passwordd'");
  expect(text).toContain("one character repeated");
  expect(text).toContain("not email addresses");
  expect(text).toContain("DEV_BYPASS_EMAIL");
  expect(text).toContain("LETTA_STATE_DIR");
});

test("a pasted tunnel URL still yields a clean origin", () => {
  const d = tmp();
  const out = join(d, "docker/.env");
  const r = runWizard(["--out", out], {
    TARGET: "tunnel",
    STATE_DIR: join(d, "state"),
    TUNNEL_HOST: "https://app.example.com/some/path",
    SIGNIN: "password",
    CF_TUNNEL_TOKEN: "tok123456789",
  });
  expect(r.code).toBe(0);
  expect(parseEnv(out).PUBLIC_ORIGIN).toBe("https://app.example.com");
});

test("the three shell tools parse", () => {
  for (const file of [SETUP, UPDATE, UI_LIB]) {
    const r = spawnSync("bash", ["-n", file], { stdio: ["ignore", "pipe", "pipe"] });
    expect(r.status).toBe(0);
  }
});
