/**
 * A stand-in OpenAI-compatible model endpoint, for testing and for a review pass.
 *
 * It exists so "the endpoint gained a model" and "the endpoint dropped one" are
 * things a gate can *make* happen instead of things a person has to arrange on a
 * real server: the id list is read from a file on every request, so rewriting the
 * file changes what the endpoint serves with no restart and no real GPU behind it.
 * `Settings → Providers & models`' refresh, the provider form's fetch, and the
 * fallback onto a default model are all driven off that list, so this one script
 * is enough to watch the whole feature move.
 *
 * Run it on the host (the containers reach the host as `host.docker.internal`):
 *
 *   printf 'alpha\nbeta\n' > "$(mktemp -d)/models.txt"   # that path, spelled out
 *   bun scripts/fake-model-endpoint.ts --port 8099 --models-file "$TMPDIR/models.txt"
 *
 * Then add a provider in Settings pointing at `http://host.docker.internal:8099/v1`.
 * Delete the `beta` line and press Refresh models: the provider retires it.
 *
 * It answers `GET /v1/models` (and `/models`, for a base URL typed without `/v1`)
 * and nothing else. No key is required; an `Authorization` header is ignored.
 */

import { readFileSync } from "node:fs";

function flag(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  const value = i >= 0 ? process.argv[i + 1] : undefined;
  return value && !value.startsWith("--") ? value : fallback;
}

const port = Number(flag("--port", "8099"));
const modelsFile = flag("--models-file", "");

if (!Number.isInteger(port) || port <= 0) {
  console.error("--port must be a port number");
  process.exit(2);
}
if (!modelsFile) {
  console.error("--models-file <path> is required (one model id per line)");
  process.exit(2);
}

/** The file is read per request on purpose: that is the whole point of the script. */
function modelIds(): string[] {
  let text = "";
  try {
    text = readFileSync(modelsFile, "utf8");
  } catch {
    console.error(`could not read ${modelsFile} — answering with an empty list`);
    return [];
  }
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

const server = Bun.serve({
  port,
  fetch(req) {
    const path = new URL(req.url).pathname.replace(/\/+$/, "");
    if (req.method !== "GET" || !(path === "/v1/models" || path === "/models")) {
      return new Response(JSON.stringify({ error: { message: `no route ${path}` } }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }
    const ids = modelIds();
    if (ids.length === 0) {
      // An endpoint that lists nothing is refused by the BFF's probe, which is the
      // behaviour a test of "it did not answer at all" needs.
      return new Response(JSON.stringify({ object: "list", data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({ object: "list", data: ids.map((id) => ({ id, object: "model" })) }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  },
});

console.log(`fake model endpoint on http://127.0.0.1:${server.port}/v1/models from ${modelsFile}`);
