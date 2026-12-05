/**
 * Read-only discovery against a stable-diffusion.cpp `sd-server`.
 *
 * This is the "what does this host actually have?" half of the integration: it
 * answers the Settings Models card and the agents' `image_models` tool without
 * either of them ever talking to the image server directly. Everything here is
 * GET-only — a probe never queues work, switches a model, or writes anything.
 *
 * The shape follows upstream `examples/server/api.md`: `GET /sdcpp/v1/
 * capabilities` carries the current model, samplers, schedulers, per-mode
 * defaults and limits; `GET /sdcpp/v1/recipes` is the model catalog. A server
 * that answers neither is told apart by flavor, because the old pre-rewrite
 * sd.cpp server (`/sdv1_*`) speaks none of what the generation client sends —
 * saying so in words is the difference between "update your server" and a
 * mystery 404 at draw time.
 */

import type { ImageFetch } from "./client.ts";
import { sdCppRootUrl } from "./settings.ts";

/** How much of the expected API a probe found. */
export type SdCppFlavor = "sdcpp" | "compat-only" | "legacy-sdv1" | "unreachable";

export interface SdCppModelEntry {
  /** The recipe id a draw passes as `model.recipe`. */
  id: string;
  /** A display name, falling back to the id. */
  label: string;
  /** True when this is the model the server will draw with when asked for none. */
  current: boolean;
}

/** The server's own tuned defaults for image generation — the preview baseline. */
export interface SdCppDefaults {
  steps: number | null;
  cfg: number | null;
  sampler: string | null;
  scheduler: string | null;
  width: number | null;
  height: number | null;
}

export interface SdCppSummary {
  flavor: SdCppFlavor;
  /** The server's current model name, when it said one. */
  current: string | null;
  models: SdCppModelEntry[];
  samplers: string[];
  schedulers: string[];
  limits: { maxWidth: number | null; maxHeight: number | null; maxBatchCount: number | null };
  defaults: SdCppDefaults | null;
  /** The server's own words (or the failure's), for the UI and the agent. */
  error: string | null;
}

/** A hung image host must not hang Settings; these are small GETs. */
export const SD_CPP_PROBE_TIMEOUT_MS = 8_000;

function shortText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : null;
}

function positiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value
        .map((entry) =>
          typeof entry === "string"
            ? entry
            : entry && typeof entry === "object"
              ? (shortText((entry as Record<string, unknown>).name) ?? "")
              : "",
        )
        .filter((entry) => entry !== "")
    : [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function parseDefaults(raw: unknown): SdCppDefaults | null {
  const mode = asRecord(raw);
  if (Object.keys(mode).length === 0) return null;
  const sample = asRecord(mode.sample_params);
  const guidance = asRecord(sample.guidance);
  return {
    steps: numberOrNull(sample.sample_steps),
    cfg: numberOrNull(guidance.txt_cfg),
    sampler: shortText(sample.sample_method),
    scheduler: shortText(sample.scheduler),
    width: positiveInt(mode.width),
    height: positiveInt(mode.height),
  };
}

function parseCapabilities(json: unknown): {
  current: string | null;
  samplers: string[];
  schedulers: string[];
  defaults: SdCppDefaults | null;
  limits: SdCppSummary["limits"];
} {
  const caps = asRecord(json);
  const model = asRecord(caps.model);
  const byMode = asRecord(caps.defaults_by_mode);
  const limits = asRecord(caps.limits);
  return {
    current: shortText(model.name) ?? shortText(model.stem),
    samplers: stringList(caps.samplers),
    schedulers: stringList(caps.schedulers),
    defaults: parseDefaults(byMode.img_gen ?? caps.defaults),
    limits: {
      maxWidth: positiveInt(limits.max_width),
      maxHeight: positiveInt(limits.max_height),
      maxBatchCount: positiveInt(limits.max_batch_count),
    },
  };
}

/** Recipe entries are forgiving: upstream has moved field names across builds. */
function parseRecipes(json: unknown, currentName: string | null): SdCppModelEntry[] {
  const recipes = asRecord(json).recipes;
  if (!Array.isArray(recipes)) return [];
  const out: SdCppModelEntry[] = [];
  for (const entry of recipes) {
    const recipe = asRecord(entry);
    const id = shortText(recipe.id) ?? shortText(recipe.name) ?? shortText(recipe.recipe);
    if (!id) continue;
    const label = shortText(recipe.name) ?? shortText(recipe.label) ?? id;
    const title = shortText(recipe.title);
    out.push({
      id,
      label: title ?? (label === id ? id : label),
      current:
        currentName !== null &&
        (id.toLowerCase() === currentName.toLowerCase() ||
          label.toLowerCase() === currentName.toLowerCase() ||
          (title !== null && title.toLowerCase() === currentName.toLowerCase())),
    });
  }
  return out;
}

async function getJson(
  fetchImpl: ImageFetch,
  url: string,
): Promise<{ ok: true; json: unknown } | { ok: false; status: number | null; why: string }> {
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(SD_CPP_PROBE_TIMEOUT_MS) });
    if (!response.ok) {
      return { ok: false, status: response.status, why: `HTTP ${response.status}` };
    }
    return { ok: true, json: await response.json().catch(() => null) };
  } catch (error) {
    return {
      ok: false,
      status: null,
      why: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * One discovery pass against the configured endpoint: capabilities first (the
 * current model, samplers, defaults, limits), then the recipe catalog and the
 * current-model status. When neither native endpoint answers, the A1111 and
 * legacy `/sdv1_*` shapes are probed for — in that order — so the reported
 * flavor says what to do next.
 */
export async function probeSdCpp(
  baseUrl: string,
  options: { fetchImpl?: ImageFetch } = {},
): Promise<SdCppSummary> {
  const fetchImpl: ImageFetch = options.fetchImpl ?? fetch;
  const root = sdCppRootUrl(baseUrl);
  const empty: SdCppSummary = {
    flavor: "unreachable",
    current: null,
    models: [],
    samplers: [],
    schedulers: [],
    limits: { maxWidth: null, maxHeight: null, maxBatchCount: null },
    defaults: null,
    error: null,
  };

  const capabilities = await getJson(fetchImpl, `${root}/sdcpp/v1/capabilities`);
  // A 200 that is not a JSON object (a proxy landing page, a captive portal)
  // proves nothing: it must not report a healthy server with no models.
  const capabilitiesObject = capabilities.ok ? asRecord(capabilities.json) : null;
  if (capabilitiesObject && Object.keys(capabilitiesObject).length > 0) {
    const parsed = parseCapabilities(capabilitiesObject);
    const [recipes, status] = await Promise.all([
      getJson(fetchImpl, `${root}/sdcpp/v1/recipes`),
      getJson(fetchImpl, `${root}/sdcpp/v1/models/status`),
    ]);
    // The server's own statement of the current recipe outranks the name
    // heuristic: a capabilities `model.name` is often a file stem that matches
    // no recipe id at all.
    const currentRecipe = status.ok ? shortText(asRecord(asRecord(status.json).recipe).id) : null;
    const models = recipes.ok ? parseRecipes(recipes.json, parsed.current) : [];
    if (currentRecipe) {
      for (const model of models) model.current = model.id === currentRecipe;
    }
    return {
      ...empty,
      flavor: "sdcpp",
      current: parsed.current,
      models,
      samplers: parsed.samplers,
      schedulers: parsed.schedulers,
      defaults: parsed.defaults,
      limits: parsed.limits,
      error: recipes.ok
        ? null
        : `capabilities answered but the recipe catalog did not (${recipes.why}).`,
    };
  }
  // A network failure on the first probe says the host is not there at all;
  // only an HTTP answer that merely lacks /sdcpp goes on to the flavor probes.
  if (!capabilities.ok && capabilities.status === null) {
    return { ...empty, error: `the server could not be reached: ${capabilities.why}` };
  }
  // What the capabilities probe saw, for the fall-through message below: a 200
  // without a capabilities object is its own kind of answer.
  const capabilitiesWhy = capabilities.ok
    ? "capabilities answered 200 without a capabilities object"
    : capabilities.why;

  const samplers = await getJson(fetchImpl, `${root}/sdapi/v1/samplers`);
  // A 200 that is not JSON (a portal page answering every path) is not evidence
  // of the A1111 API either.
  if (samplers.ok && samplers.json !== null) {
    return {
      ...empty,
      flavor: "compat-only",
      samplers: stringList(samplers.json),
      error:
        "This server answers the A1111 API but not the native /sdcpp one: draws will work, " +
        "but the model catalog cannot be read.",
    };
  }

  // Only an actual 2xx on a `/sdv1_*` route proves the old server — a plain
  // 404 from any unknown host means "neither API", not "legacy server".
  const legacy = await getJson(fetchImpl, `${root}/sdv1_options`);
  if (legacy.ok && legacy.json !== null) {
    return {
      ...empty,
      flavor: "legacy-sdv1",
      error:
        "This looks like the old pre-rewrite sd.cpp server (/sdv1_*), which Lettuce does not " +
        "support — update it to the current sd-server.",
    };
  }
  return {
    ...empty,
    error: `the server answered, but not with any API Lettuce knows (${capabilitiesWhy}).`,
  };
}
