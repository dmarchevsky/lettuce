/**
 * Settings → Image generation: the endpoint every agent's `generate_image`
 * tool draws through.
 *
 * The endpoint is **pure configuration**: nothing is bundled, no server is
 * hard-coded, and there is no default model. What the settings describe is any
 * OpenAI-compatible `POST {base}/images/generations` — OpenAI itself, Together,
 * OVMS, LocalAI, stable-diffusion.cpp's server, or a proxy in front of anything
 * else (`client.ts` is written for that spread).
 *
 * They live on the BFF's own `bff-data` volume, **not** on letta-home like the
 * web-tools switch: the API key must not be readable by agent shells, which
 * mount the state tree read-write as uid 0 (the same reason the sign-in password
 * hash sits on `bff-auth`). The key is write-only from the browser's side — no
 * route echoes it, only `hasKey` (the provider-store precedent).
 */

/**
 * Which dialect the configured endpoint speaks.
 *
 * - `openai` — the plain OpenAI-compatible `{base}/images/generations` server the
 *   feature started with (OpenAI, Together, OVMS, LocalAI, halogen, …).
 * - `sd-cpp` — a stable-diffusion.cpp `sd-server` (`{base}/v1/images/generations`
 *   plus the native `/sdcpp/v1/*` discovery), whose rich parameters travel in the
 *   documented `<sd_cpp_extra_args>` block embedded in the prompt
 *   (`client.ts`, upstream `examples/server/api.md`).
 */
export type ImagesServerApi = "openai" | "sd-cpp";

/**
 * The operator's per-host generation policy for `sd-cpp` servers, applied to
 * every draw and the test draw unless the call overrides it. Every field is
 * optional: blank means "the server's own default", which is what the host was
 * launched and tuned with — these fields exist to override it once instead of
 * per call.
 */
export interface ImageGenerationDefaults {
  steps: number | null;
  cfg: number | null;
  sampler: string | null;
  scheduler: string | null;
}

export const DEFAULT_IMAGE_GENERATION_DEFAULTS: ImageGenerationDefaults = {
  steps: null,
  cfg: null,
  sampler: null,
  scheduler: null,
};

/** Bounds the tool reuses; a value outside them is a typo, not a style. */
export const MIN_IMAGE_STEPS = 1;
export const MAX_IMAGE_STEPS = 150;
export const MIN_IMAGE_CFG = 0;
export const MAX_IMAGE_CFG = 30;
/** Sampler/scheduler names come from the server's own lists ("dpm++ 2M Karras"). */
export const MAX_IMAGE_SAMPLER_NAME = 64;

export interface ImagesSettings {
  /** Whether the tool exists at all (the `images` compose token must also be on). */
  enabled: boolean;
  /** Which dialect the endpoint speaks; see `ImagesServerApi`. */
  api: ImagesServerApi;
  /**
   * Endpoint root. For `openai` it ends at `/v1` (or any path prefix that
   * already points at the API root) and the client joins `{base}
   * /images/generations`; for `sd-cpp` it is the server root and the client
   * derives `/v1/images/generations` and the native discovery URLs from it.
   * There is no baked default.
   */
  baseUrl: string;
  /** Sent as `Authorization: Bearer` when set; absent is legal for local servers. */
  apiKey: string | null;
  /**
   * Free text — the server's own model id. Required for `openai` (the body
   * needs it); on `sd-cpp` it is the default recipe id, and blank legally
   * means "use whatever model the server currently has".
   */
  model: string | null;
  /** Default `WxH` size, e.g. `1024x1024`. The server decides what is valid. */
  size: string | null;
  /** sd-cpp operator policy over the server defaults; ignored for `openai`. */
  defaults: ImageGenerationDefaults;
  /**
   * Optional smaller `WxH` for the Settings test draw, so a big model previews
   * in seconds instead of minutes. Blank = the default size.
   */
  previewSize: string | null;
  /** Per-generation ceiling: local queues are slow. Bounds are checked on save. */
  timeoutMs: number;
}

/** What a browser may see: the key is reduced to whether one is set. */
export type PublicImagesSettings = Omit<ImagesSettings, "apiKey"> & { hasKey: boolean };

/** Local queues queue; three minutes is what a slow text-to-image hop costs. */
export const DEFAULT_IMAGE_TIMEOUT_MS = 180_000;
export const MIN_IMAGE_TIMEOUT_MS = 5_000;
export const MAX_IMAGE_TIMEOUT_MS = 900_000;

export const DEFAULT_IMAGES_SETTINGS: ImagesSettings = {
  enabled: false,
  api: "openai",
  baseUrl: "",
  apiKey: null,
  model: null,
  size: null,
  defaults: DEFAULT_IMAGE_GENERATION_DEFAULTS,
  previewSize: null,
  timeoutMs: DEFAULT_IMAGE_TIMEOUT_MS,
};

/** The shape `WxH` both families of server take, e.g. `1024x1024`. */
const IMAGE_SIZE = /^\d{2,5}x\d{2,5}$/;

export class InvalidImagesSettingsError extends Error {}

export function toPublicImagesSettings(settings: ImagesSettings): PublicImagesSettings {
  const { apiKey, ...rest } = settings;
  return { ...rest, hasKey: apiKey !== null };
}

function trimmedOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function timeoutOr(value: unknown, fallback: number): number {
  return Number.isInteger(value) && Number(value) >= MIN_IMAGE_TIMEOUT_MS
    ? Math.min(Number(value), MAX_IMAGE_TIMEOUT_MS)
    : fallback;
}

/** Lenient: a missing, hand-edited or older file still loads, defaults filling gaps. */
export function parseStoredImagesSettings(text: string | null): ImagesSettings {
  if (!text) return { ...DEFAULT_IMAGES_SETTINGS };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ...DEFAULT_IMAGES_SETTINGS };
  }
  if (!raw || typeof raw !== "object") return { ...DEFAULT_IMAGES_SETTINGS };
  const record = raw as Record<string, unknown>;
  return {
    enabled: record.enabled === true,
    api: apiOr(record.api),
    baseUrl: typeof record.baseUrl === "string" ? record.baseUrl.trim().replace(/\/+$/, "") : "",
    apiKey: trimmedOrNull(record.apiKey),
    model: trimmedOrNull(record.model),
    size: sizeOr(record.size),
    defaults: defaultsOr(record.defaults),
    previewSize: sizeOr(record.previewSize),
    timeoutMs: timeoutOr(record.timeoutMs, DEFAULT_IMAGE_TIMEOUT_MS),
  };
}

/** A stored size that cannot be `WxH` is nobody's default: dropped, not fatal. */
function sizeOr(value: unknown): string | null {
  const size = trimmedOrNull(value);
  return size && IMAGE_SIZE.test(size) ? size : null;
}

function apiOr(value: unknown): ImagesServerApi {
  return value === "sd-cpp" ? "sd-cpp" : "openai";
}

function stepsOr(value: unknown): number | null {
  return Number.isInteger(value) &&
    Number(value) >= MIN_IMAGE_STEPS &&
    Number(value) <= MAX_IMAGE_STEPS
    ? Number(value)
    : null;
}

function cfgOr(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= MIN_IMAGE_CFG &&
    value <= MAX_IMAGE_CFG
    ? value
    : null;
}

function samplerNameOr(value: unknown): string | null {
  const name = trimmedOrNull(value);
  return name && name.length <= MAX_IMAGE_SAMPLER_NAME ? name : null;
}

/** Lenient like the rest of the file: a partial or hand-edited block just drops
 * the unusable fields, and an unusable block is nobody's policy. */
function defaultsOr(value: unknown): ImageGenerationDefaults {
  if (!value || typeof value !== "object") return DEFAULT_IMAGE_GENERATION_DEFAULTS;
  const record = value as Record<string, unknown>;
  return {
    steps: stepsOr(record.steps),
    cfg: cfgOr(record.cfg),
    sampler: samplerNameOr(record.sampler),
    scheduler: samplerNameOr(record.scheduler),
  };
}

export function renderStoredImagesSettings(settings: ImagesSettings): string {
  return `${JSON.stringify(settings, null, 2)}\n`;
}

/**
 * Merge a browser update into the saved settings. `apiKey` is only replaced when
 * the body carries a non-empty string — an absent or empty one keeps the stored
 * key, so the form can show `hasKey` without holding the key. `clearApiKey:
 * true` is the one way to remove it. Throws InvalidImagesSettingsError on
 * anything unusable.
 */
export function applyImagesSettingsUpdate(current: ImagesSettings, body: unknown): ImagesSettings {
  if (!body || typeof body !== "object") {
    throw new InvalidImagesSettingsError("Expected a JSON object");
  }
  const r = body as Record<string, unknown>;
  const next: ImagesSettings = { ...current };

  if ("enabled" in r) {
    if (typeof r.enabled !== "boolean") {
      throw new InvalidImagesSettingsError("`enabled` must be true or false");
    }
    next.enabled = r.enabled;
  }
  if ("api" in r) {
    if (r.api !== "openai" && r.api !== "sd-cpp") {
      throw new InvalidImagesSettingsError("`api` must be `openai` or `sd-cpp`");
    }
    next.api = r.api;
  }
  if ("baseUrl" in r) {
    if (typeof r.baseUrl !== "string")
      throw new InvalidImagesSettingsError("`baseUrl` must be a string");
    next.baseUrl = r.baseUrl.trim().replace(/\/+$/, "");
    if (next.baseUrl) assertHttpUrl(next.baseUrl, "`baseUrl`");
  }
  if ("model" in r) next.model = trimmedOrNull(r.model);
  if ("size" in r) {
    if (r.size !== null && typeof r.size !== "string") {
      throw new InvalidImagesSettingsError("`size` must be a WxH string or null");
    }
    const size = trimmedOrNull(r.size);
    if (size && !IMAGE_SIZE.test(size)) {
      throw new InvalidImagesSettingsError("`size` must be WIDTHxHEIGHT, like 1024x1024");
    }
    next.size = size;
  }
  if ("previewSize" in r) {
    if (r.previewSize !== null && typeof r.previewSize !== "string") {
      throw new InvalidImagesSettingsError("`previewSize` must be a WxH string or null");
    }
    const size = trimmedOrNull(r.previewSize);
    if (size && !IMAGE_SIZE.test(size)) {
      throw new InvalidImagesSettingsError("`previewSize` must be WIDTHxHEIGHT, like 768x768");
    }
    next.previewSize = size;
  }
  if ("defaults" in r) {
    if (r.defaults === null) {
      next.defaults = DEFAULT_IMAGE_GENERATION_DEFAULTS;
    } else {
      if (!r.defaults || typeof r.defaults !== "object") {
        throw new InvalidImagesSettingsError("`defaults` must be an object or null");
      }
      const d = r.defaults as Record<string, unknown>;
      const merged = { ...next.defaults };
      if ("steps" in d) {
        if (d.steps === null) merged.steps = null;
        else {
          const steps = stepsOr(d.steps);
          if (steps === null) {
            throw new InvalidImagesSettingsError(
              `\`steps\` must be an integer ${MIN_IMAGE_STEPS}..${MAX_IMAGE_STEPS} or null`,
            );
          }
          merged.steps = steps;
        }
      }
      if ("cfg" in d) {
        if (d.cfg === null) merged.cfg = null;
        else {
          const cfg = cfgOr(d.cfg);
          if (cfg === null) {
            throw new InvalidImagesSettingsError(
              `\`cfg\` must be a number ${MIN_IMAGE_CFG}..${MAX_IMAGE_CFG} or null`,
            );
          }
          merged.cfg = cfg;
        }
      }
      for (const key of ["sampler", "scheduler"] as const) {
        if (!(key in d)) continue;
        if (d[key] === null) merged[key] = null;
        else {
          const name = samplerNameOr(d[key]);
          if (name === null) {
            throw new InvalidImagesSettingsError(`\`${key}\` must be a short name or null`);
          }
          merged[key] = name;
        }
      }
      next.defaults = merged;
    }
  }
  if ("timeoutMs" in r) {
    const ms = Number(r.timeoutMs);
    if (!Number.isInteger(ms) || ms < MIN_IMAGE_TIMEOUT_MS || ms > MAX_IMAGE_TIMEOUT_MS) {
      throw new InvalidImagesSettingsError(
        `\`timeoutMs\` must be ${MIN_IMAGE_TIMEOUT_MS}..${MAX_IMAGE_TIMEOUT_MS}`,
      );
    }
    next.timeoutMs = ms;
  }
  if (r.clearApiKey === true) next.apiKey = null;
  if (typeof r.apiKey === "string" && r.apiKey.trim()) next.apiKey = r.apiKey.trim();

  if (next.enabled) {
    if (!next.baseUrl) {
      throw new InvalidImagesSettingsError("`baseUrl` is required to enable image generation");
    }
    // Only the OpenAI dialect needs a model id in the body; an sd.cpp server
    // legally draws with its current model when no default recipe is set.
    if (next.api === "openai" && !next.model) {
      throw new InvalidImagesSettingsError("`model` is required to enable image generation");
    }
  }
  return next;
}

function assertHttpUrl(value: string, what: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new InvalidImagesSettingsError(`${what} must be an http(s) URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new InvalidImagesSettingsError(`${what} must be an http(s) URL`);
  }
}

/**
 * Whether the settings are complete enough to draw with — and so whether the
 * mod registers the tool at all. No key required: a local server usually has
 * none.
 */
export function imagesConfigured(settings: ImagesSettings): boolean {
  return settings.enabled && imagesEndpointUsable(settings);
}

/**
 * Whether an endpoint is usable — everything a draw needs, minus the switch.
 * The Settings *test draw* is allowed on this, so the operator can prove an
 * endpoint answers before enabling the tool for the agents. `openai` needs a
 * model id; `sd-cpp` can draw with the server's current model.
 */
export function imagesEndpointUsable(settings: ImagesSettings): boolean {
  return settings.baseUrl !== "" && (settings.api === "sd-cpp" || settings.model !== null);
}

/** `{base}/images/generations`, tolerating a base that already names the path. */
export function imagesEndpointUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  return base.endsWith("/images/generations") ? base : `${base}/images/generations`;
}

/** The sd.cpp server root: `{base}` with a trailing `/v1` (if present) removed. */
export function sdCppRootUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  return base.endsWith("/v1") ? base.slice(0, -3) : base;
}

/**
 * The sd.cpp OpenAI-compatible generation endpoint. `baseUrl` normally names
 * the server root (`http://host:1234`); a base that already carries `/v1` or
 * the full path is taken as typed, so an operator cannot get it wrong.
 */
export function sdCppGenerateUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (base.endsWith("/images/generations")) return base;
  if (base.endsWith("/v1")) return `${base}/images/generations`;
  return `${base}/v1/images/generations`;
}
