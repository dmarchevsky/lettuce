/**
 * Re-record the pinned Google `tools/list` fixtures in one command.
 *
 * `bff/src/google/fixtures/workspace-mcp-<version>.{full,readonly}.json` is the
 * listing of the pinned workspace-mcp image — the baseline `tools.test.ts`
 * polices our curated-tool mappings against. A `WORKSPACE_MCP_VERSION` bump has
 * to re-record both pairs, and doing it by hand (build the image, run a throwaway
 * container per permission level, speak MCP over its HTTP transport, format the
 * output) is a recipe people re-derived every bump and got wrong. This is that
 * recipe, run once:
 *
 *     bun scripts/record-google-fixtures.ts [version]
 *
 * With no argument it records the version pinned in `docker/compose.yml`. It
 * builds `docker/google-mcp`, starts one throwaway container per level, performs
 * the MCP streamable-HTTP handshake over plain HTTP (no SDK on either side), and
 * writes both JSONs in the committed shape: tool objects exactly as the server
 * sends them, sorted by name, two-space indented — so at an unchanged pin a
 * rerun is byte-identical and a bump's diff is the bump. Then it runs biome
 * over the directory, because fresh recordings are not formatter-clean.
 *
 * The env and flags match what the sidecar runs with (see the
 * lettuce-google-integration skill): a dummy OAuth client, a `USER_GOOGLE_EMAIL`
 * — without it every tool looks like it *requires* the account, and the address
 * is embedded in every tool's defaults — and
 * `WORKSPACE_MCP_DISABLE_LOCAL_FILES=true`. Nothing here touches
 * the running stack: the containers are throwaway and named for this process.
 */

import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const FIXTURE_DIR = join(ROOT, "bff/src/google/fixtures");
const MCP_PROTOCOL_VERSION = "2025-03-26";

// The two fixture pairs are the two extremes of the level table: every service
// at `full`, every service at `readonly` (bff/src/google/policy.ts mirrors the
// same service names).
const LEVELS = {
  full: ["gmail:full", "calendar:full", "tasks:full", "contacts:full"],
  readonly: ["gmail:readonly", "calendar:readonly", "tasks:readonly", "contacts:readonly"],
} as const;

async function pinnedVersionFromCompose(): Promise<string> {
  const text = await Bun.file(join(ROOT, "docker/compose.yml")).text();
  const match = text.match(/WORKSPACE_MCP_VERSION:-([0-9][^}\s]*)/);
  if (!match?.[1]) {
    throw new Error("no WORKSPACE_MCP_VERSION pin found in docker/compose.yml — pass a version");
  }
  return match[1];
}

async function run(args: string[], opts: { cwd?: string } = {}): Promise<string> {
  const proc = Bun.spawn(args, { cwd: opts.cwd ?? ROOT, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`${args.join(" ")} exited ${code}\n${out}${err}`);
  }
  return out;
}

/** The MCP streamable-HTTP session: initialize once, then call tools/list. */
async function listTools(baseUrl: string): Promise<unknown[]> {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  let sessionId = "";
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: "lettuce-fixture-recorder", version: "1" },
          },
        }),
      });
      sessionId = res.headers.get("mcp-session-id") ?? "";
      if (res.ok && sessionId !== "") break;
    } catch {
      // the server is still booting; the next attempt will try again
    }
    await Bun.sleep(1000);
  }
  if (sessionId === "") throw new Error(`no MCP session from ${baseUrl}`);

  const session = { ...headers, "mcp-session-id": sessionId };
  await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: session,
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  });
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: session,
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  });
  if (!res.ok) throw new Error(`tools/list failed: HTTP ${res.status}`);
  // The reply is an SSE body; the JSON-RPC answer rides one `data:` line.
  const body = await res.text();
  for (const line of body.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    // A malformed frame is a recording failure like any other: report it as
    // ours rather than letting JSON.parse's raw error escape.
    let msg: { id?: number; result?: { tools?: unknown[] } };
    try {
      msg = JSON.parse(line.slice(6));
    } catch {
      continue;
    }
    if (msg.id === 2 && msg.result?.tools) return msg.result.tools;
  }
  throw new Error(`tools/list answer held no tool list:\n${body.slice(0, 400)}`);
}

function sanityCheck(tools: unknown[], level: string): void {
  const named = tools.filter((t) => typeof (t as { name?: unknown }).name === "string") as {
    name: string;
    inputSchema?: { required?: unknown };
  }[];
  if (named.length === 0 || named.length !== tools.length) {
    throw new Error(`${level}: ${named.length} listed tools — the recording looks partial`);
  }
  // A recording made without USER_GOOGLE_EMAIL looks plausible but poisons
  // tools.test.ts: every tool suddenly requires the account.
  for (const tool of named) {
    const required = tool.inputSchema?.required;
    if (Array.isArray(required) && required.includes("user_google_email")) {
      throw new Error(
        `${level}: ${tool.name} requires user_google_email — record with a USER_GOOGLE_EMAIL set`,
      );
    }
  }
}

async function record(
  image: string,
  level: keyof typeof LEVELS,
  version: string,
): Promise<string[]> {
  const name = `lettuce-gmcp-fixture-${process.pid}-${level}`;
  const permissions: string[] = ["--permissions", ...LEVELS[level]];
  try {
    await run([
      "docker",
      "run",
      "-d",
      "--name",
      name,
      "-e",
      "WORKSPACE_MCP_HOST=0.0.0.0",
      "-e",
      "WORKSPACE_MCP_DISABLE_LOCAL_FILES=true",
      "-e",
      "GOOGLE_OAUTH_CLIENT_ID=dummy",
      "-e",
      "GOOGLE_OAUTH_CLIENT_SECRET=dummy",
      "-e",
      "USER_GOOGLE_EMAIL=probe@example.com",
      image,
      "python",
      "-m",
      "main",
      "--transport",
      "streamable-http",
      "--single-user",
      ...permissions,
      "--disabled-tools",
      "start_google_auth",
    ]);
    const ip = (
      await run([
        "docker",
        "inspect",
        "-f",
        "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
        name,
      ])
    ).trim();
    if (!ip) throw new Error(`${name}: no container IP`);
    console.log(`  ${level}: recording from ${name} (${ip})`);
    const tools = await listTools(`http://${ip}:8000`);
    sanityCheck(tools, level);
    // The committed shape: server objects as sent, sorted by name, two-space
    // indent — byte-identical at an unchanged pin, so a bump's diff is the bump.
    const normalized = (tools as { name: string }[]).sort((a, b) => a.name.localeCompare(b.name));
    const file = join(FIXTURE_DIR, `workspace-mcp-${version}.${level}.json`);
    await Bun.write(file, `${JSON.stringify(normalized, null, 2)}\n`);
    console.log(`  ${level}: wrote ${tools.length} tools to ${file.slice(ROOT.length + 7)}`);
    return (tools as { name: string }[]).map((t) => t.name);
  } finally {
    await run(["docker", "rm", "-f", name]).catch((e) => console.error(`  cleanup: ${e}`));
  }
}

const version = process.argv[2] || (await pinnedVersionFromCompose());
const image = `lettuce-google-mcp-fixture:${version}`;
console.log(`recording workspace-mcp ${version} fixtures`);
await run([
  "docker",
  "build",
  "--build-arg",
  `WORKSPACE_MCP_VERSION=${version}`,
  "-t",
  image,
  join(ROOT, "docker/google-mcp"),
]);
const recorded = new Map<string, string[]>();
for (const level of ["full", "readonly"] as const) {
  recorded.set(level, await record(image, level, version));
}
// Read-only levels never offer a tool the full level does not; a listing where
// that fails means the recording is mixed up, not that the server changed.
if (!recorded.get("readonly")!.every((n) => recorded.get("full")!.includes(n))) {
  throw new Error("the readonly listing offers a tool the full listing does not");
}
await run(["bunx", "biome", "check", "--write", FIXTURE_DIR]);
console.log(`done: bff/src/google/fixtures/workspace-mcp-${version}.{full,readonly}.json`);
