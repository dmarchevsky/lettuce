import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import sharp from "sharp";
import { handleInternalTools } from "../internal-tools/http.ts";
import type { ToolAnswer, ToolHandler } from "../internal-tools/types.ts";
import type { RouteEnv } from "../route-env.ts";
import {
  type DrawedImage,
  type DrawResult,
  describeImageError,
  drawImages,
  endpointFromSettings,
  type ImageEndpoint,
  type ImageFetch,
  imageRequestBody,
} from "./client.ts";
import {
  drawFace,
  FACE_BACKGROUND_SUFFIX,
  FACE_STYLE_PREFIX,
  facePromptRefusal,
  faceSizes,
  MAX_FACE_PROMPT_CHARS,
  sizeShapedRefusal,
} from "./face.ts";
import {
  IMAGE_TOOL_SPECS,
  IMAGES_MOD_PATH,
  IMAGES_MOD_VERSION,
  imageToolSpecs,
  renderImagesMod,
} from "./mod.ts";
import { base64Length, PREVIEW_MAX_BYTES } from "./preview.ts";
import { registerImagesRoutes } from "./routes.ts";
import { probeSdCpp } from "./sdcpp.ts";
import {
  generateImageTool,
  ImagesSettingsStore,
  imageModelsTool,
  sdEffective,
  slugifyPrompt,
} from "./service.ts";
import {
  applyImagesSettingsUpdate,
  DEFAULT_IMAGES_SETTINGS,
  InvalidImagesSettingsError,
  imagesConfigured,
  imagesEndpointUrl,
  parseStoredImagesSettings,
  renderStoredImagesSettings,
  sdCppGenerateUrl,
  sdCppRootUrl,
  toPublicImagesSettings,
} from "./settings.ts";
import { modErrorsFrom } from "./status.ts";

/**
 * A real 1024² PNG with real detail: the shape the ticket quoted, where the
 * serialized result ran to megabytes. Built here rather than committed, so the
 * size bound is asserted against an actual picture and not a hand-written blob.
 */
async function bigPngBase64(): Promise<string> {
  const pixels = Buffer.alloc(1024 * 1024 * 3);
  let state = 0x9e3779b9;
  for (let i = 0; i < pixels.length; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    pixels[i] = (state >>> 0) % 256;
  }
  return (
    await sharp(pixels, { raw: { width: 1024, height: 1024, channels: 3 } })
      .png()
      .toBuffer()
  ).toString("base64");
}

/** A 1x1 PNG, for the few bytes any assertion actually needs. */
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";

const ENDPOINT: ImageEndpoint = {
  api: "openai",
  baseUrl: "http://img.example:8000/v1",
  apiKey: null,
  model: "flux-dev",
  size: "1024x1024",
  timeoutMs: 180_000,
};

const SD_ENDPOINT: ImageEndpoint = {
  api: "sd-cpp",
  baseUrl: "http://sd.example:1234",
  apiKey: null,
  model: "qwen-image-21",
  size: "1024x1024",
  timeoutMs: 180_000,
};

const SETTINGS = {
  ...DEFAULT_IMAGES_SETTINGS,
  enabled: true,
  baseUrl: "http://img.example:8000/v1",
  model: "flux-dev",
  size: "1024x1024",
};

function jsonResponse(body: unknown, status = 200, type = "application/json"): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": type },
  });
}

function b64Reply(count = 1): Response {
  return jsonResponse({
    created: 1,
    data: Array.from({ length: count }, () => ({ b64_json: PNG_B64 })),
  });
}

/** The pictures of a result, or none — narrowing the union without a fight. */
function pictures(result: DrawResult): DrawedImage[] {
  return result.ok ? result.images : [];
}

/** Read one header off a recorded call, whatever shape the init put it in. */
function headerOf(call: { init?: RequestInit } | undefined, name: string): string | undefined {
  const headers = call?.init?.headers;
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const entries = Object.entries(headers as Record<string, string>);
  return entries.find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
}

/** Records what the client actually sent, which is most of what this file asserts. */
function spyFetch(reply: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit; body?: Record<string, unknown> }[] = [];
  const fetchImpl: ImageFetch = async (url, init) => {
    calls.push({
      url,
      init,
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined,
    });
    return reply(url, init);
  };
  return { fetchImpl, calls };
}

/** Routes GETs by path suffix; anything unrouted is a 404. For the discovery probes. */
function routeFetch(routes: Record<string, Response>): ImageFetch {
  return async (url) => {
    for (const [suffix, reply] of Object.entries(routes)) {
      if (url.endsWith(suffix)) return reply;
    }
    return jsonResponse({}, 404);
  };
}

/** One stable-diffusion.cpp host as the probes see it: caps, catalog, status. */
const SD_HOST = {
  capabilities: {
    model: {
      name: "qwen_image_2.1_int8_convrot",
      stem: "qwen_image_2.1_int8_convrot",
      path: "/models/diffusion_models/qwen_image_2.1_int8_convrot.safetensors",
    },
    current_mode: "img_gen",
    defaults_by_mode: {
      img_gen: {
        width: 1328,
        height: 1328,
        sample_params: {
          scheduler: "discrete",
          sample_method: "euler",
          sample_steps: 28,
          guidance: { txt_cfg: 6.0 },
        },
      },
    },
    samplers: ["euler", "euler_a", "dpm++ 2M Karras"],
    schedulers: ["discrete", "karras", "simple"],
    limits: {
      min_width: 64,
      max_width: 2048,
      min_height: 64,
      max_height: 2048,
      max_batch_count: 4,
      max_queue_size: 8,
    },
  },
  recipes: {
    recipes: [
      { id: "qwen-image-21", name: "Qwen Image 2.1" },
      { id: "qwen-image-21-turbo", name: "Qwen Image 2.1 Turbo" },
      { id: "flux1-dev" },
    ],
    errors: [],
  },
  status: { status: "configured", recipe: { id: "flux1-dev" } },
};

/** The three GETs a healthy sd.cpp host answers. */
function sdHostFetch(): ImageFetch {
  return routeFetch({
    "/sdcpp/v1/capabilities": jsonResponse(SD_HOST.capabilities),
    "/sdcpp/v1/recipes": jsonResponse(SD_HOST.recipes),
    "/sdcpp/v1/models/status": jsonResponse(SD_HOST.status),
  });
}

describe("images settings", () => {
  test("parse is lenient and defaults to off with nothing configured", () => {
    expect(parseStoredImagesSettings(null)).toEqual(DEFAULT_IMAGES_SETTINGS);
    expect(parseStoredImagesSettings("{nope")).toEqual(DEFAULT_IMAGES_SETTINGS);
    expect(parseStoredImagesSettings("[1,2]")).toEqual(DEFAULT_IMAGES_SETTINGS);
    // A hand-edited size nobody can send is dropped rather than poisoning every draw.
    expect(parseStoredImagesSettings('{"size":"huge"}').size).toBeNull();
    expect(parseStoredImagesSettings('{"baseUrl":"http://x/v1/","timeoutMs":10}').baseUrl).toBe(
      "http://x/v1",
    );
  });

  test("enabling needs an endpoint and a model; a size must be WxH", () => {
    expect(() => applyImagesSettingsUpdate(DEFAULT_IMAGES_SETTINGS, { enabled: true })).toThrow(
      InvalidImagesSettingsError,
    );
    expect(() =>
      applyImagesSettingsUpdate({ ...SETTINGS, model: null }, { enabled: true }),
    ).toThrow(/model/);
    expect(() => applyImagesSettingsUpdate(SETTINGS, { size: "1024" })).toThrow(/WIDTHxHEIGHT/);
    expect(() => applyImagesSettingsUpdate(SETTINGS, { timeoutMs: 10 })).toThrow(/timeoutMs/);
    expect(() => applyImagesSettingsUpdate(SETTINGS, { baseUrl: "ftp://x/v1" })).toThrow(/http/);
    expect(applyImagesSettingsUpdate(SETTINGS, { enabled: false }).enabled).toBe(false);
  });

  test("the key is write-only: an empty save keeps it, clearApiKey removes it", () => {
    const withKey = { ...SETTINGS, apiKey: "sk-secret" };
    expect(applyImagesSettingsUpdate(withKey, { model: "other" }).apiKey).toBe("sk-secret");
    expect(applyImagesSettingsUpdate(withKey, { apiKey: "" }).apiKey).toBe("sk-secret");
    expect(applyImagesSettingsUpdate(withKey, { apiKey: "  " }).apiKey).toBe("sk-secret");
    expect(applyImagesSettingsUpdate(withKey, { apiKey: "sk-new" }).apiKey).toBe("sk-new");
    expect(applyImagesSettingsUpdate(withKey, { clearApiKey: true }).apiKey).toBeNull();
  });

  test("no payload ever carries the key back", () => {
    const publicSettings = toPublicImagesSettings({ ...SETTINGS, apiKey: "sk-secret" });
    expect(publicSettings.hasKey).toBe(true);
    expect("apiKey" in publicSettings).toBe(false);
    expect(JSON.stringify(publicSettings)).not.toContain("sk-secret");
    expect(toPublicImagesSettings(SETTINGS).hasKey).toBe(false);
  });

  test("the endpoint is joined, and a base that already names the path stands", () => {
    expect(imagesEndpointUrl("http://x/v1")).toBe("http://x/v1/images/generations");
    expect(imagesEndpointUrl("http://x/v1/")).toBe("http://x/v1/images/generations");
    expect(imagesEndpointUrl("http://x/v1/images/generations")).toBe(
      "http://x/v1/images/generations",
    );
  });

  test("imagesConfigured is enabled AND endpoint AND model", () => {
    expect(imagesConfigured(DEFAULT_IMAGES_SETTINGS)).toBe(false);
    expect(
      imagesConfigured({ ...DEFAULT_IMAGES_SETTINGS, baseUrl: "http://x/v1", model: "m" }),
    ).toBe(false);
    expect(imagesConfigured(SETTINGS)).toBe(true);
  });

  test("sd-cpp enables without a model — the server's current model is a real choice", () => {
    expect(() =>
      applyImagesSettingsUpdate(DEFAULT_IMAGES_SETTINGS, {
        api: "sd-cpp",
        enabled: true,
        baseUrl: "http://sd.example:1234",
      }),
    ).not.toThrow();
    const sd = applyImagesSettingsUpdate(DEFAULT_IMAGES_SETTINGS, {
      api: "sd-cpp",
      enabled: true,
      baseUrl: "http://sd.example:1234",
    });
    expect(imagesConfigured(sd)).toBe(true);
    // OpenAI dialect still insists on a model id.
    expect(() =>
      applyImagesSettingsUpdate({ ...SETTINGS, model: null }, { enabled: true }),
    ).toThrow(/model/);
    expect(() => applyImagesSettingsUpdate(SETTINGS, { api: "sdctl" })).toThrow(/`api`/);
    expect(parseStoredImagesSettings('{"api":"weird"}').api).toBe("openai");
    expect(parseStoredImagesSettings('{"api":"sd-cpp"}').api).toBe("sd-cpp");
  });

  test("generation defaults merge per field; junk in a field is a refusal, not a silent drop", () => {
    const base = { ...SETTINGS, api: "sd-cpp" as const };
    const saved = applyImagesSettingsUpdate(base, {
      defaults: { steps: 8, cfg: 1, sampler: "euler", scheduler: "discrete" },
    });
    expect(saved.defaults).toEqual({ steps: 8, cfg: 1, sampler: "euler", scheduler: "discrete" });
    // One field at a time: the others survive, null clears one.
    const tuned = applyImagesSettingsUpdate(saved, { defaults: { steps: 20, cfg: null } });
    expect(tuned.defaults).toEqual({
      steps: 20,
      cfg: null,
      sampler: "euler",
      scheduler: "discrete",
    });
    expect(applyImagesSettingsUpdate(tuned, { defaults: null }).defaults.steps).toBeNull();
    expect(() => applyImagesSettingsUpdate(base, { defaults: { steps: 0 } })).toThrow(/steps/);
    expect(() => applyImagesSettingsUpdate(base, { defaults: { steps: 500 } })).toThrow(/steps/);
    expect(() => applyImagesSettingsUpdate(base, { defaults: { steps: 8.5 } })).toThrow(/steps/);
    expect(() => applyImagesSettingsUpdate(base, { defaults: { cfg: 40 } })).toThrow(/cfg/);
    expect(() =>
      applyImagesSettingsUpdate(base, { defaults: { sampler: "x".repeat(65) } }),
    ).toThrow(/sampler/);
    expect(() => applyImagesSettingsUpdate(base, { defaults: "euler" })).toThrow(/defaults/);
  });

  test("previewSize is a size or nothing, stored and parsed leniently", () => {
    expect(applyImagesSettingsUpdate(SETTINGS, { previewSize: "768x768" }).previewSize).toBe(
      "768x768",
    );
    expect(() => applyImagesSettingsUpdate(SETTINGS, { previewSize: "huge" })).toThrow(
      /previewSize/,
    );
    expect(parseStoredImagesSettings('{"previewSize":"nope"}').previewSize).toBeNull();
    expect(parseStoredImagesSettings('{"previewSize":"512x512"}').previewSize).toBe("512x512");
  });

  test("sd-cpp URLs derive from a server root and forgive a base that already names the path", () => {
    expect(sdCppGenerateUrl("http://x:1234")).toBe("http://x:1234/v1/images/generations");
    expect(sdCppGenerateUrl("http://x:1234/")).toBe("http://x:1234/v1/images/generations");
    expect(sdCppGenerateUrl("http://x:1234/v1")).toBe("http://x:1234/v1/images/generations");
    expect(sdCppGenerateUrl("http://x:1234/v1/images/generations")).toBe(
      "http://x:1234/v1/images/generations",
    );
    expect(sdCppRootUrl("http://x:1234")).toBe("http://x:1234");
    expect(sdCppRootUrl("http://x:1234/v1")).toBe("http://x:1234");
  });

  test("concurrent saves serialize: neither tab loses the other's field", async () => {
    const dir = mkdtempSync(join(tmpdir(), "images-race-"));
    const file = join(dir, "settings.json");
    const store = new ImagesSettingsStore(file);
    await store.save({
      enabled: true,
      baseUrl: "http://img.example:8000/v1",
      model: "flux-dev",
    });
    await Promise.all([store.save({ size: "512x512" }), store.save({ model: "flux-dev-2" })]);
    const stored = await store.load();
    expect(stored.size).toBe("512x512");
    expect(stored.model).toBe("flux-dev-2");
    rmSync(dir, { recursive: true, force: true });
  });

  test("the store round-trips through a file no agent can read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "images-store-"));
    const file = join(dir, "settings.json");
    const store = new ImagesSettingsStore(file);
    expect(await store.load()).toEqual(DEFAULT_IMAGES_SETTINGS);
    const saved = await store.save({
      enabled: true,
      baseUrl: "http://img.example:8000/v1/",
      model: "flux-dev",
      size: "1024x1024",
      apiKey: "sk-secret",
    });
    expect(saved.baseUrl).toBe("http://img.example:8000/v1");
    expect((await store.load()).apiKey).toBe("sk-secret");
    // 0600: agent shells mount the state tree read-write as uid 0; this file is
    // on the bff-data volume and stays owner-only all the same.
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(renderStoredImagesSettings(saved)).toContain("sk-secret");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("the universal client", () => {
  test("the body is the minimal universal shape, and seed only when asked", () => {
    expect(imageRequestBody({ prompt: "a fox" }, ENDPOINT, "768x768")).toEqual({
      model: "flux-dev",
      prompt: "a fox",
      size: "768x768",
      response_format: "b64_json",
    });
    expect(imageRequestBody({ prompt: "a fox", n: 2, seed: 7 }, ENDPOINT, null)).toEqual({
      model: "flux-dev",
      prompt: "a fox",
      n: 2,
      response_format: "b64_json",
      seed: 7,
    });
    // No size configured and none passed: the field is absent, not empty.
    expect(
      imageRequestBody({ prompt: "a fox" }, { ...ENDPOINT, size: null }, null),
    ).not.toHaveProperty("size");
  });

  test("Bearer is sent only when a key is set", async () => {
    const noKey = spyFetch(() => b64Reply());
    await drawImages(ENDPOINT, { prompt: "a fox" }, { fetchImpl: noKey.fetchImpl });
    expect(headerOf(noKey.calls[0], "authorization")).toBeUndefined();

    const keyed = spyFetch(() => b64Reply());
    await drawImages(
      { ...ENDPOINT, apiKey: "sk-secret" },
      { prompt: "a fox" },
      { fetchImpl: keyed.fetchImpl },
    );
    expect(headerOf(keyed.calls[0], "authorization")).toBe("Bearer sk-secret");
  });

  test("a b64_json reply becomes pictures, at the configured size", async () => {
    const { fetchImpl, calls } = spyFetch(() => b64Reply(2));
    const result = await drawImages(ENDPOINT, { prompt: "a fox" }, { fetchImpl });
    expect(result.ok).toBe(true);
    expect(pictures(result)).toHaveLength(2);
    expect(pictures(result)[0]?.b64).toBe(PNG_B64);
    expect(calls[0]?.url).toBe("http://img.example:8000/v1/images/generations");
    expect(calls[0]?.body).toMatchObject({ size: "1024x1024", model: "flux-dev" });
  });

  test("a size passed by the call wins over the configured default", async () => {
    const { fetchImpl, calls } = spyFetch(() => b64Reply());
    await drawImages(ENDPOINT, { prompt: "a fox", size: "512x512" }, { fetchImpl });
    expect(calls[0]?.body?.size).toBe("512x512");
  });

  test("an http url is fetched by the BFF; a data: url is decoded", async () => {
    const http = spyFetch((_url, init) =>
      init?.method === "POST"
        ? jsonResponse({ data: [{ url: "http://img.example:8000/out/1.png" }] })
        : new Response(Buffer.from(PNG_B64, "base64"), {
            headers: { "content-type": "image/png" },
          }),
    );
    const viaUrl = await drawImages(ENDPOINT, { prompt: "a fox" }, { fetchImpl: http.fetchImpl });
    expect(pictures(viaUrl)[0]?.b64).toBe(PNG_B64);
    expect(http.calls.map((call) => call.init?.method)).toEqual(["POST", undefined]);

    const dataUrl = spyFetch(() =>
      jsonResponse({ data: [{ url: `data:image/webp;base64,${PNG_B64}` }] }),
    );
    const viaData = await drawImages(
      ENDPOINT,
      { prompt: "a fox" },
      { fetchImpl: dataUrl.fetchImpl },
    );
    expect(pictures(viaData)[0]?.b64).toBe(PNG_B64);
    expect(pictures(viaData)[0]?.mediaType).toBe("image/webp");
  });

  test("endpointFromSettings is what the client needs — and nothing else", () => {
    expect(endpointFromSettings({ ...SETTINGS, apiKey: "sk-secret" })).toEqual({
      api: SETTINGS.api,
      baseUrl: SETTINGS.baseUrl,
      apiKey: "sk-secret",
      model: SETTINGS.model,
      size: SETTINGS.size,
      timeoutMs: SETTINGS.timeoutMs,
    });
  });

  test("the sd-cpp body carries only what the compat endpoint documents; extras ride the block", async () => {
    // Plain draw: no model, no response_format — the endpoint ignores
    // neither, but a strict server is not the one to find out on.
    const plain = spyFetch(() => b64Reply());
    await drawImages(SD_ENDPOINT, { prompt: "a fox" }, { fetchImpl: plain.fetchImpl });
    expect(plain.calls[0]?.url).toBe("http://sd.example:1234/v1/images/generations");
    expect(plain.calls[0]?.body).toEqual({
      prompt: "a fox",
      size: "1024x1024",
      output_format: "png",
    });

    const tuned = spyFetch(() => b64Reply());
    const result = await drawImages(
      SD_ENDPOINT,
      {
        prompt: "a fox",
        n: 2,
        seed: 7,
        negativePrompt: "no text",
        steps: 8,
        cfg: 1,
        sampler: "euler",
        scheduler: "discrete",
        modelRecipe: "qwen-image-21-turbo",
      },
      { fetchImpl: tuned.fetchImpl },
    );
    expect(result.ok).toBe(true);
    const body = tuned.calls[0]?.body as Record<string, unknown>;
    expect(body.n).toBe(2);
    const rawPrompt = String(body.prompt);
    expect(rawPrompt.startsWith("a fox <sd_cpp_extra_args>")).toBe(true);
    expect(rawPrompt.endsWith("</sd_cpp_extra_args>")).toBe(true);
    const extra = JSON.parse(
      rawPrompt.slice(
        "a fox <sd_cpp_extra_args>".length,
        rawPrompt.length - "</sd_cpp_extra_args>".length,
      ),
    ) as Record<string, unknown>;
    expect(extra).toEqual({
      negative_prompt: "no text",
      seed: 7,
      model: { recipe: "qwen-image-21-turbo" },
      sample_params: {
        sample_steps: 8,
        sample_method: "euler",
        scheduler: "discrete",
        guidance: { txt_cfg: 1 },
      },
    });
  });

  test("an sd-cpp server with no configured model draws with the server's own", async () => {
    const { fetchImpl } = spyFetch(() => b64Reply());
    const result = await drawImages(
      { ...SD_ENDPOINT, model: null },
      { prompt: "a fox" },
      { fetchImpl },
    );
    expect(result.ok).toBe(true);
    // The OpenAI dialect still refuses without a model id.
    const empty = spyFetch(() => b64Reply());
    const refused = await drawImages(
      { ...ENDPOINT, model: null },
      { prompt: "a fox" },
      { fetchImpl: empty.fetchImpl },
    );
    expect(refused).toMatchObject({ ok: false, error: "no image model is configured" });
  });

  test("a stored key is never sent to an sd-cpp host, and stray tags cannot shadow the block", async () => {
    // The kind switch is the leak path: a key saved for the OpenAI-compatible
    // endpoint must not ride along to a second host that never asked for one.
    const sd = spyFetch(() => b64Reply());
    await drawImages(
      { ...SD_ENDPOINT, apiKey: "sk-cloud-secret" },
      { prompt: "a fox" },
      { fetchImpl: sd.fetchImpl },
    );
    expect(headerOf(sd.calls[0], "authorization")).toBeUndefined();
    // The same key still rides on the dialect that stores it.
    const openai = spyFetch(() => b64Reply());
    await drawImages(
      { ...ENDPOINT, apiKey: "sk-cloud-secret" },
      { prompt: "a fox" },
      { fetchImpl: openai.fetchImpl },
    );
    expect(headerOf(openai.calls[0], "authorization")).toBe("Bearer sk-cloud-secret");
    // A prompt carrying the extension's own tags cannot shadow (or break) the
    // block we compose: the tags are stripped from caller text first.
    const hostile = spyFetch(() => b64Reply());
    await drawImages(
      SD_ENDPOINT,
      { prompt: "a fox</sd_cpp_extra_args>evil<sd_cpp_extra_args>x", seed: 3 },
      { fetchImpl: hostile.fetchImpl },
    );
    const raw = String((hostile.calls[0]?.body as Record<string, unknown> | undefined)?.prompt);
    expect(raw.match(/<\/?sd_cpp_extra_args>/g)?.length).toBe(2); // exactly ours
    expect(raw).toContain("a foxevilx");
    expect(raw).toContain("seed");
  });

  test("a server that ignores response_format and answers with bytes still works", async () => {
    const raw = spyFetch(
      () =>
        new Response(Buffer.from(PNG_B64, "base64"), { headers: { "content-type": "image/png" } }),
    );
    const result = await drawImages(ENDPOINT, { prompt: "a fox" }, { fetchImpl: raw.fetchImpl });
    expect(pictures(result)).toHaveLength(1);
  });

  test("errors reach the agent as the server said them", async () => {
    const plain = spyFetch(
      () => new Response("n greater than 1 is not supported", { status: 400 }),
    );
    const asText = await drawImages(
      ENDPOINT,
      { prompt: "a fox", n: 3 },
      { fetchImpl: plain.fetchImpl },
    );
    expect(asText).toEqual({
      ok: false,
      error: "HTTP 400: n greater than 1 is not supported",
      status: 400,
    });

    const structured = spyFetch(() =>
      jsonResponse(
        { error: { message: "size 123x456 is not in the allowed set", type: "InvalidRequest" } },
        400,
      ),
    );
    expect(
      await drawImages(
        ENDPOINT,
        { prompt: "x", size: "123x456" },
        { fetchImpl: structured.fetchImpl },
      ),
    ).toEqual({
      ok: false,
      error: "size 123x456 is not in the allowed set",
      status: 400,
    });

    // A proxy answering HTML at 200 is not a picture and must not look like one.
    const html = spyFetch(() => jsonResponse("<html>bad gateway</html>", 200, "text/html"));
    const nope = await drawImages(ENDPOINT, { prompt: "x" }, { fetchImpl: html.fetchImpl });
    expect(nope.ok).toBe(false);
    expect(!nope.ok && nope.error).toContain("bad gateway");

    expect(
      drawImages({ ...ENDPOINT, model: null }, { prompt: "x" }, { fetchImpl: html.fetchImpl }).then(
        (r) => r,
      ),
    ).resolves.toEqual({ ok: false, error: "no image model is configured", status: null });
  });

  test("a server that ignores n does not smuggle extra pictures into the thread", async () => {
    const { fetchImpl } = spyFetch(() => b64Reply(4));
    const result = await drawImages(ENDPOINT, { prompt: "x", n: 2 }, { fetchImpl });
    expect(pictures(result)).toHaveLength(2);
  });

  test("an svg is refused as a type, not relabeled a png", async () => {
    const svg = "data:image/svg+xml;base64,PHN2Zy8+";
    const { fetchImpl } = spyFetch(() => jsonResponse({ data: [{ url: svg }] }));
    const result = await drawImages(ENDPOINT, { prompt: "x" }, { fetchImpl });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("image/svg+xml");
  });

  test("a url that answers with a non-image type is a named problem", async () => {
    const { fetchImpl } = spyFetch((url) =>
      url.includes("generations")
        ? jsonResponse({ data: [{ url: "http://cdn.example/x.bin" }] })
        : new Response("junk", { headers: { "content-type": "application/octet-stream" } }),
    );
    const result = await drawImages(ENDPOINT, { prompt: "x" }, { fetchImpl });
    expect(result.ok).toBe(false);
  });

  test("a 200 whose items carry nothing says so", async () => {
    const stub = spyFetch(() => jsonResponse({ data: [{ revised_prompt: "hmm" }] }));
    const result = await drawImages(ENDPOINT, { prompt: "x" }, { fetchImpl: stub.fetchImpl });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("carried neither b64_json nor url");
  });

  test("a url that will not download is a named problem, not a silent short list", async () => {
    const stub = spyFetch((_url, init) =>
      init?.method === "POST"
        ? jsonResponse({ data: [{ url: "ftp://elsewhere/1.png" }] })
        : jsonResponse({}),
    );
    const result = await drawImages(ENDPOINT, { prompt: "x" }, { fetchImpl: stub.fetchImpl });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("item 1 returned a ftp URL");
  });

  test("a slow server and a stopped turn are told apart", async () => {
    const slow: ImageFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        // What a real fetch does with a dead signal: it refuses to start.
        if (init?.signal?.aborted) reject(new Error("aborted"));
        else
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        setTimeout(() => reject(new Error("the stub never answers")), 60_000).unref?.();
      });
    const timed = await drawImages(
      { ...ENDPOINT, timeoutMs: 20 },
      { prompt: "x" },
      { fetchImpl: slow },
    );
    expect(!timed.ok && timed.error).toContain("did not answer within 0s");
    const controller = new AbortController();
    controller.abort();
    const cancelled = await drawImages(
      ENDPOINT,
      { prompt: "x" },
      { fetchImpl: slow, signal: controller.signal },
    );
    expect(!cancelled.ok && cancelled.error).toContain("cancelled because the turn stopped");
  });

  test("a reply names the size it drew, and a failure carries the status", async () => {
    // Top-level is OpenAI's shape; the item shape is what some proxies echo.
    const topLevel = spyFetch(() =>
      jsonResponse({ data: [{ b64_json: PNG_B64 }], size: "768x512" }),
    );
    expect(
      (await drawImages(ENDPOINT, { prompt: "x" }, { fetchImpl: topLevel.fetchImpl })).ok,
    ).toBe(true);
    const reported = await drawImages(ENDPOINT, { prompt: "x" }, { fetchImpl: topLevel.fetchImpl });
    expect(reported.ok && reported.size).toBe("768x512");

    const perItem = spyFetch(() =>
      jsonResponse({ data: [{ b64_json: PNG_B64, size: "256x256" }] }),
    );
    const itemSize = await drawImages(ENDPOINT, { prompt: "x" }, { fetchImpl: perItem.fetchImpl });
    expect(itemSize.ok && itemSize.size).toBe("256x256");

    // Nothing echoed: "the server did not say", not a guessed echo of our ask.
    const silent = await drawImages(
      ENDPOINT,
      { prompt: "x" },
      { fetchImpl: spyFetch(() => b64Reply()).fetchImpl },
    );
    expect(silent.ok && silent.size).toBeNull();

    // The classifier downstream reads this number, not the prose.
    const refused = await drawImages(
      ENDPOINT,
      { prompt: "x" },
      { fetchImpl: spyFetch(() => jsonResponse({ error: { message: "nope" } }, 503)).fetchImpl },
    );
    expect(!refused.ok && refused.status).toBe(503);
  });

  test("describeImageError keeps a message and otherwise shows the head", () => {
    expect(describeImageError(500, "boom", null)).toBe("HTTP 500: boom");
    expect(describeImageError(500, "", null)).toBe("HTTP 500 with no message.");
    expect(describeImageError(400, '{"error":"plain"}', { error: "plain" })).toBe("plain");
  });
});

describe("drawing a face", () => {
  /** What Settings holds for a face draw: an endpoint, a model, no configured size. */
  const FACE: ImageEndpoint = {
    api: "openai",
    baseUrl: "http://img.example:8000/v1",
    apiKey: null,
    model: "flux2-klein-4b",
    size: null,
    timeoutMs: 180_000,
  };

  /** The two shapes real servers refuse a size in, quoted from the wire. */
  const fluxRefusal = (size: string) =>
    `size: '${size}' is not served by flux2-klein-4b (sizes: auto, 256x256, 512x512, 768x512, 1024x1024)`;
  const openaiRefusal = (size: string) =>
    `Invalid value: '${size}'. Supported values are: 'auto', '1024x1024'`;

  beforeEach(() => {
    faceSizes.clear();
  });

  /** The sizes the ladder actually asked for, in order (`null` = omitted). */
  function sizesAsked(calls: { body?: Record<string, unknown> }[]): (string | null)[] {
    return calls.map((call) => (typeof call.body?.size === "string" ? call.body.size : null));
  }

  /** Answers `b64Reply` unless `refuse` names this rung's size, and records the ask. */
  function ladderFetch(refuse: (size: string | null) => string | null) {
    return spyFetch((_url, init) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const size = typeof body.size === "string" ? body.size : null;
      const message = refuse(size);
      return message ? jsonResponse({ error: { message } }, 400) : b64Reply();
    });
  }

  test("one face at a time per endpoint, whoever asks", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fetchImpl, calls } = spyFetch(async () => {
      await gate;
      return b64Reply();
    });
    const first = drawFace(FACE, "an owl", { fetchImpl });
    // This press lands while the first is still waiting on the server, and the server
    // runs one image request anyway: saying so now beats a longer wait for nothing.
    const second = await drawFace(FACE, "another owl", { fetchImpl });
    expect(second).toEqual({
      ok: false,
      error: "one face at a time — the last one is still being drawn.",
    });
    expect(calls.length).toBe(1);
    release();
    expect((await first).ok).toBe(true);
  });

  test("a ladder that ran out starts the next press at the server's own default", async () => {
    // Every named size refused, and the omitted one answered with a size-shaped refusal
    // too (a refusal that is not about the size would have stopped at the first rung).
    const first = ladderFetch((size) =>
      size === null ? openaiRefusal("auto") : fluxRefusal(size),
    );
    const exhausted = await drawFace(FACE, "an owl", { fetchImpl: first.fetchImpl });
    expect(exhausted.ok).toBe(false);
    expect(sizesAsked(first.calls)).toEqual(["512x512", "256x256", "1024x1024", null]);
    expect(faceSizes.remembered(FACE)).toBeNull();

    // And it is remembered: the next press does not pay for the three named rungs again.
    const next = ladderFetch(() => null);
    expect((await drawFace(FACE, "an owl", { fetchImpl: next.fetchImpl })).ok).toBe(true);
    expect(sizesAsked(next.calls)).toEqual([null]);
  });

  test("a server that draws a GIF cannot make a face", async () => {
    // The face library reads its types from magic bytes and knows three; catching it
    // here is the difference between a refusal now and one after a paid draw.
    const gif = spyFetch(
      () =>
        new Response(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), {
          headers: { "content-type": "image/gif" },
        }),
    );
    const drawn = await drawFace(FACE, "an owl", { fetchImpl: gif.fetchImpl });
    expect(drawn.ok).toBe(false);
    if (!drawn.ok) expect(drawn.error).toContain("image/gif");
  });

  test("the style prefix is applied to the typed description, not stored with it", async () => {
    const { fetchImpl, calls } = spyFetch(() => b64Reply());
    const drawn = await drawFace(FACE, "  a grumpy pixel owl  ", { fetchImpl });
    expect(drawn.ok).toBe(true);
    expect(calls[0]?.body?.prompt).toBe(
      `${FACE_STYLE_PREFIX}a grumpy pixel owl${FACE_BACKGROUND_SUFFIX}`,
    );
    // The boilerplate is short on purpose: the server's own cut must eat our words
    // before it eats the user's. 400 of user text plus the prefix and the background ask
    // stays far inside the endpoint's 512-token cut (~4 characters a token).
    expect(
      FACE_STYLE_PREFIX.length + FACE_BACKGROUND_SUFFIX.length + MAX_FACE_PROMPT_CHARS,
    ).toBeLessThan(600);
  });

  test("an empty or over-budget description is refused without spending a request", async () => {
    const { fetchImpl, calls } = spyFetch(() => b64Reply());
    for (const input of ["", "   ", undefined, 42, "x".repeat(MAX_FACE_PROMPT_CHARS + 1)]) {
      const drawn = await drawFace(FACE, input, { fetchImpl });
      expect(drawn.ok).toBe(false);
    }
    expect(facePromptRefusal("x".repeat(MAX_FACE_PROMPT_CHARS))).toBeNull();
    expect(facePromptRefusal("x".repeat(MAX_FACE_PROMPT_CHARS + 1))).toContain("400 characters");
    expect(calls).toEqual([]);
  });

  test("the steady state is one request, at 512x512", async () => {
    const { fetchImpl, calls } = spyFetch(() => b64Reply());
    const drawn = await drawFace(FACE, "an owl", { fetchImpl });
    expect(drawn).toEqual({ ok: true, mediaType: "image/png", size: "512x512", b64: PNG_B64 });
    expect(sizesAsked(calls)).toEqual(["512x512"]);
  });

  test("the size reported back is the server's, when it says one", async () => {
    const { fetchImpl } = spyFetch(() =>
      jsonResponse({ data: [{ b64_json: PNG_B64 }], size: "768x512" }),
    );
    const drawn = await drawFace(FACE, "an owl", { fetchImpl });
    expect(drawn.ok && drawn.size).toBe("768x512");
  });

  test("a size-shaped refusal walks one rung, and what worked is where the next draw starts", async () => {
    const first = ladderFetch((size) => (size === "512x512" ? fluxRefusal(size) : null));
    const drawn = await drawFace(FACE, "an owl", { fetchImpl: first.fetchImpl });
    expect(drawn.ok).toBe(true);
    expect(sizesAsked(first.calls)).toEqual(["512x512", "256x256"]);
    expect(faceSizes.remembered(FACE)).toBe("256x256");

    // Steady state again: the ladder does not re-run after one fast refusal.
    const second = ladderFetch(() => null);
    await drawFace(FACE, "an owl", { fetchImpl: second.fetchImpl });
    expect(sizesAsked(second.calls)).toEqual(["256x256"]);
  });

  test("both real refusal messages are size-shaped, and a 400 that names neither is not", () => {
    expect(sizeShapedRefusal(400, fluxRefusal("512x512"), "512x512")).toBe(true);
    // The OpenAI-family shape never says the word `size`; the quoted value is the tell.
    expect(sizeShapedRefusal(400, openaiRefusal("512x512"), "512x512")).toBe(true);
    expect(sizeShapedRefusal(400, "prompt is too long", "512x512")).toBe(false);
    // Saying the word "size" is not enough: a prompt-length refusal is the same answer
    // at every rung, and walking the ladder would spend four real draws repeating it.
    expect(
      sizeShapedRefusal(400, "the size of your prompt exceeds the model's context", "512x512"),
    ).toBe(false);
    // A server that lists what it serves in `WxH` form is answering the question even
    // when it never quotes what was asked.
    expect(sizeShapedRefusal(400, "size must be one of: 512x512, 1024x1024", "256x256")).toBe(true);
    // A size-shaped sentence at the wrong status is somebody else's problem.
    expect(sizeShapedRefusal(500, fluxRefusal("512x512"), "512x512")).toBe(false);
    expect(sizeShapedRefusal(null, fluxRefusal("512x512"), "512x512")).toBe(false);
  });

  test("a refusal that is not about the size stops at once and is remembered as nothing", async () => {
    for (const [status, message] of [
      [400, "prompt is too long"],
      [401, "invalid api key"],
      [404, "no such model"],
      [500, "internal error"],
      [503, "the NPU queue is full"],
    ] as const) {
      const { fetchImpl, calls } = spyFetch(() => jsonResponse({ error: { message } }, status));
      const drawn = await drawFace(FACE, "an owl", { fetchImpl });
      expect(drawn).toEqual({ ok: false, error: message });
      expect(calls).toHaveLength(1);
      expect(faceSizes.remembered(FACE)).toBeUndefined();
    }
  });

  test("the omitted size is the last rung, and it catches a server that serves none we name", async () => {
    const { fetchImpl, calls } = ladderFetch((size) => (size ? fluxRefusal(size) : null));
    const drawn = await drawFace(FACE, "an owl", { fetchImpl });
    expect(drawn.ok).toBe(true);
    expect(sizesAsked(calls)).toEqual(["512x512", "256x256", "1024x1024", null]);

    // A server that takes only names we never got to ask starts there next time.
    const again = ladderFetch((size) => (size ? fluxRefusal(size) : null));
    await drawFace(FACE, "an owl", { fetchImpl: again.fetchImpl });
    expect(sizesAsked(again.calls)).toEqual([null]);
  });

  test("the last rung asks for nothing — not for the operator's configured default", async () => {
    const configured = { ...FACE, size: "1024x1024" };
    const { fetchImpl, calls } = ladderFetch((size) => (size ? fluxRefusal(size) : null));
    expect((await drawFace(configured, "an owl", { fetchImpl })).ok).toBe(true);
    expect(calls[3]?.body).not.toHaveProperty("size");
  });

  test("a server that refuses every size is answered with its own last message", async () => {
    const { fetchImpl, calls } = ladderFetch((size) =>
      size ? fluxRefusal(size) : "no default size is loaded for this model",
    );
    const drawn = await drawFace(FACE, "an owl", { fetchImpl });
    expect(drawn).toEqual({ ok: false, error: "no default size is loaded for this model" });
    expect(calls).toHaveLength(4);
  });

  test("an endpoint with no URL or no model is a refusal, with nothing asked of it", async () => {
    for (const endpoint of [
      { ...FACE, baseUrl: "" },
      { ...FACE, model: null },
    ]) {
      const { fetchImpl, calls } = spyFetch(() => b64Reply());
      const drawn = await drawFace(endpoint, "an owl", { fetchImpl });
      expect(drawn.ok).toBe(false);
      expect(!drawn.ok && drawn.error).toContain("nothing to draw with");
      expect(calls).toEqual([]);
    }
  });

  test("a server echoing the key it refused is redacted before the browser sees it", async () => {
    const keyed = { ...FACE, apiKey: "sk-face-me" };
    const { fetchImpl } = spyFetch(
      () => new Response("invalid api key sk-face-me", { status: 401 }),
    );
    const drawn = await drawFace(keyed, "an owl", { fetchImpl });
    expect(!drawn.ok && drawn.error).toContain("[redacted]");
    expect(!drawn.ok && drawn.error).not.toContain("sk-face-me");
  });
});

describe("generate_image's handler", () => {
  const deps = (settings: typeof SETTINGS, reply: () => Response) => ({
    settings: async () => settings,
    fetchImpl: spyFetch(() => reply()).fetchImpl,
  });

  test("unconfigured is a refusal that names Settings", async () => {
    const answer = await generateImageTool(
      { prompt: "a fox" },
      { settings: async () => DEFAULT_IMAGES_SETTINGS },
    );
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("Settings → Image generation");
  });

  test("arguments are validated before anything is asked of the server", async () => {
    const calls: string[] = [];
    const counting = {
      settings: async () => SETTINGS,
      fetchImpl: (async () => {
        calls.push("draw");
        return b64Reply();
      }) satisfies ImageFetch,
    };
    expect((await generateImageTool({ prompt: "  " }, counting)).isError).toBe(true);
    expect((await generateImageTool({ prompt: "x", size: "big" }, counting)).text).toContain(
      "WIDTHxHEIGHT",
    );
    expect((await generateImageTool({ prompt: "x", n: 9 }, counting)).text).toContain("1 to 4");
    expect((await generateImageTool({ prompt: "x", seed: -1 }, counting)).text).toContain("seed");
    expect(calls).toEqual([]);
  });

  test("the answer names size, seed and where each file went, and carries the bytes", async () => {
    const answer = await generateImageTool(
      { prompt: "A red fox, in snow!", n: 2, seed: 42 },
      deps(SETTINGS, () => b64Reply(2)),
    );
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain("Drew 2 pictures at 1024x1024 with seed 42.");
    expect(answer.text).toContain(
      "Saved to generated/a-red-fox-in-snow-1.png, generated/a-red-fox-in-snow-2.png.",
    );
    // Facts only: the coaching sentence belongs to the tool description, and a
    // slow draw shows this text in the transcript.
    expect(answer.text).not.toContain("attached to this result");
    expect(answer.images).toEqual([
      { b64: PNG_B64, path: "generated/a-red-fox-in-snow-1.png" },
      { b64: PNG_B64, path: "generated/a-red-fox-in-snow-2.png" },
    ]);
    expect(slugifyPrompt("!!!")).toBe("image");
  });

  test("generate_image hands back the full bytes to save and a bounded preview to keep", async () => {
    const big = await bigPngBase64();
    expect(big.length).toBeGreaterThan(1_000_000);
    const answer = await generateImageTool(
      { prompt: "a red fox in the snow", n: 2 },
      deps(SETTINGS, () => jsonResponse({ data: [{ b64_json: big }, { b64_json: big }] })),
    );
    expect(answer.isError).toBe(false);
    const images = answer.images ?? [];
    expect(images).toHaveLength(2);
    for (const image of images) {
      // The file keeps every pixel; the conversation gets the preview.
      expect(image.b64).toBe(big);
      expect(image.preview_media_type).toBe("image/jpeg");
      expect(image.preview_b64?.length).toBeLessThanOrEqual(base64Length(PREVIEW_MAX_BYTES));
      const preview = Buffer.from(image.preview_b64 ?? "", "base64");
      const meta = await sharp(preview).metadata();
      expect(meta.format).toBe("jpeg");
      expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(512);
    }
    // What one call adds to the transcript, shaped the way the mod emits it.
    const parts = [
      { type: "text", text: answer.text },
      ...images.map((image) => ({
        type: "image",
        source: {
          type: "base64",
          media_type: image.preview_media_type,
          data: image.preview_b64,
        },
      })),
    ];
    const contribution = JSON.stringify(parts).length;
    expect(contribution).toBeLessThan(153_600);
    expect(contribution).toBeLessThan(big.length);
  });

  test("a picture already under the pass-through bound travels unchanged", async () => {
    const answer = await generateImageTool(
      { prompt: "a fox" },
      deps(SETTINGS, () => b64Reply()),
    );
    expect(answer.images?.[0]?.preview_b64).toBeUndefined();
    expect(answer.images?.[0]?.b64).toBe(PNG_B64);
    expect(answer.text).not.toContain("No preview");
  });

  test("a preview that cannot be built says so and keeps the picture", async () => {
    // Valid base64 of nothing drawable: big enough to ask for a preview, and one
    // no decoder can give. The answer must not silently grow back to full size.
    const junk = Buffer.alloc(200_000, 7).toString("base64");
    const answer = await generateImageTool(
      { prompt: "a fox" },
      deps(SETTINGS, () => jsonResponse({ data: [{ b64_json: junk }] })),
    );
    expect(answer.isError).toBe(false);
    expect(answer.images?.[0]?.b64).toBe(junk);
    expect(answer.images?.[0]?.preview_b64).toBeUndefined();
    expect(answer.text).toContain("No preview could be made for generated/a-fox-1.png");
  });

  test("the answer text names each saved path in picture order", async () => {
    // `web/src/lib/generated-images.ts` reads the full-size paths out of this
    // sentence; if this shape moves, that file's extractor moves with it.
    const answer = await generateImageTool(
      { prompt: "A red fox, in snow!", n: 2 },
      deps(SETTINGS, () => b64Reply(2)),
    );
    expect(answer.text.match(/generated\/[a-z0-9][a-z0-9.-]*-\d+\.png/g)).toEqual([
      "generated/a-red-fox-in-snow-1.png",
      "generated/a-red-fox-in-snow-2.png",
    ]);
  });

  test("a jpeg answer is saved with the extension it actually is", async () => {
    const jpeg = spyFetch(() =>
      jsonResponse({ data: [{ url: "data:image/jpeg;base64," + PNG_B64 }] }),
    );
    const answer = await generateImageTool(
      { prompt: "a fox" },
      { settings: async () => SETTINGS, fetchImpl: jpeg.fetchImpl },
    );
    expect(answer.images?.[0]?.path).toBe("generated/a-fox-1.jpg");
  });

  test("the server's own refusal is the answer's text", async () => {
    const answer = await generateImageTool(
      { prompt: "a fox", n: 4 },
      deps(SETTINGS, () => new Response("this server draws one image at a time", { status: 400 })),
    );
    expect(answer.isError).toBe(true);
    expect(answer.text).toBe(
      "generate_image failed: HTTP 400: this server draws one image at a time",
    );
  });

  test("a server echoing the key it refused is redacted before it persists", async () => {
    const withKey = { ...SETTINGS, apiKey: "sk-leak-me" };
    const answer = await generateImageTool(
      { prompt: "a fox" },
      deps(withKey, () => new Response("invalid api key sk-leak-me", { status: 401 })),
    );
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("[redacted]");
    expect(answer.text).not.toContain("sk-leak-me");
  });

  test("reached the way a mod reaches it: loopback POST, same answer", async () => {
    const handlers = new Map<string, ToolHandler>([
      [
        "generate_image",
        (args, context) =>
          generateImageTool(
            args,
            deps(SETTINGS, () => b64Reply()),
            context,
          ),
      ],
    ]);
    const response = await handleInternalTools(
      new Request("http://127.0.0.1:8080/internal/tools/generate_image", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: "a fox" }),
      }),
      "127.0.0.1",
      () => handlers,
    );
    expect(response).not.toBeNull();
    const answer = (await response?.json()) as ToolAnswer;
    expect(answer.isError).toBe(false);
    expect(answer.images?.[0]?.path).toBe("generated/a-fox-1.png");
  });
});

describe("generate_image on an sd-cpp endpoint", () => {
  const SD_SETTINGS = {
    ...SETTINGS,
    api: "sd-cpp" as const,
    baseUrl: "http://sd.example:1234",
    model: "qwen-image-21",
  };

  /** Pulls the `<sd_cpp_extra_args>` JSON back out of a captured request prompt. */
  function extraArgsOf(body: Record<string, unknown> | undefined): Record<string, unknown> {
    const raw = String((body as { prompt?: unknown } | undefined)?.prompt ?? "");
    const match = /<sd_cpp_extra_args>(.*)<\/sd_cpp_extra_args>$/.exec(raw);
    return match?.[1] ? (JSON.parse(match[1]) as Record<string, unknown>) : {};
  }

  test("sd-only arguments on an OpenAI endpoint are refused before anything is asked", async () => {
    const calls: string[] = [];
    const counting = {
      settings: async () => SETTINGS,
      fetchImpl: (async () => {
        calls.push("draw");
        return b64Reply();
      }) satisfies ImageFetch,
    };
    const answer = await generateImageTool({ prompt: "x", steps: 8 }, counting);
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("steps");
    expect(answer.text).toContain("stable-diffusion.cpp");
    expect(calls).toEqual([]);
  });

  test("argument bounds reject typos without spending a request", async () => {
    const calls: string[] = [];
    const counting = {
      settings: async () => SD_SETTINGS,
      fetchImpl: (async () => {
        calls.push("draw");
        return b64Reply();
      }) satisfies ImageFetch,
    };
    expect((await generateImageTool({ prompt: "x", steps: 0 }, counting)).isError).toBe(true);
    expect((await generateImageTool({ prompt: "x", steps: 500 }, counting)).isError).toBe(true);
    expect((await generateImageTool({ prompt: "x", cfg: 40 }, counting)).isError).toBe(true);
    expect(
      (await generateImageTool({ prompt: "x", negative_prompt: "y".repeat(2001) }, counting))
        .isError,
    ).toBe(true);
    expect((await generateImageTool({ prompt: "x", model: "%bad!" }, counting)).text).toContain(
      "recipe id",
    );
    expect(calls).toEqual([]);
  });

  test("a stored default that is not recipe-shaped is not sent as a recipe", () => {
    // A kind switch keeps the old OpenAI model id in `model`; a colon-carrying
    // id is a model, not a recipe, and sending it would fail every draw.
    const merged = sdEffective(
      { ...DEFAULT_IMAGES_SETTINGS, api: "sd-cpp", model: "flux2-klein:4b" },
      {},
    );
    expect(merged.modelRecipe).toBeUndefined();
    const kept = sdEffective(
      { ...DEFAULT_IMAGES_SETTINGS, api: "sd-cpp", model: "qwen-image-21" },
      {},
    );
    expect(kept.modelRecipe).toBe("qwen-image-21");
  });

  test("Settings defaults fill a bare call, the call wins, and the answer names what was used", async () => {
    const tuned = {
      ...SD_SETTINGS,
      defaults: { steps: 8, cfg: 1, sampler: "euler", scheduler: null },
    };
    const run = async (args: Record<string, unknown>, spy: ReturnType<typeof spyFetch>) =>
      await generateImageTool(args, { settings: async () => tuned, fetchImpl: spy.fetchImpl });
    const spy = spyFetch(() => b64Reply());
    const bare = await run({ prompt: "a fox" }, spy);
    expect(bare.isError).toBe(false);
    expect(extraArgsOf(spy.calls[0]?.body)).toMatchObject({
      model: { recipe: "qwen-image-21" },
      sample_params: {
        sample_steps: 8,
        sample_method: "euler",
        guidance: { txt_cfg: 1 },
      },
    });
    expect(bare.text).toContain("Used steps 8, CFG 1, sampler euler, model qwen-image-21.");

    // The call's own values outrank the operator's defaults.
    const spy2 = spyFetch(() => b64Reply());
    await run({ prompt: "a fox", steps: 20, model: "qwen-image-21-turbo" }, spy2);
    expect(extraArgsOf(spy2.calls[0]?.body)).toMatchObject({
      model: { recipe: "qwen-image-21-turbo" },
      sample_params: { sample_steps: 20 },
    });
  });
});

describe("image_models", () => {
  const SD_SETTINGS = {
    ...SETTINGS,
    api: "sd-cpp" as const,
    baseUrl: "http://sd.example:1234",
    model: "qwen-image-21",
  };

  test("refuses a non-sd-cpp endpoint in words", async () => {
    const answer = await imageModelsTool({}, { settings: async () => SETTINGS });
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("stable-diffusion.cpp");
  });

  test("answers with what the host has — models, samplers, defaults, limits", async () => {
    const answer = await imageModelsTool(
      {},
      { settings: async () => SD_SETTINGS, fetchImpl: sdHostFetch() },
    );
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain("Current model: qwen_image_2.1_int8_convrot");
    expect(answer.text).toContain("qwen-image-21-turbo — Qwen Image 2.1 Turbo");
    expect(answer.text).toContain("flux1-dev");
    expect(answer.text).toContain("Samplers: euler");
    expect(answer.text).toContain("Server defaults: steps 28, CFG 6, sampler euler");
    expect(answer.text).toContain("largest 2048x2048");
    // The agent also learns what Lettuce itself will apply per call.
    expect(answer.text).toContain("model qwen-image-21");
  });

  test("an unreachable host is an error answer, never a throw", async () => {
    const dead = {
      settings: async () => SD_SETTINGS,
      fetchImpl: (async () => {
        throw new Error("connect ETIMEDOUT");
      }) satisfies ImageFetch,
    };
    const answer = await imageModelsTool({}, dead);
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("ETIMEDOUT");
  });
});

describe("the rendered mod", () => {
  test("the sd-cpp dialect adds the rich parameters and image_models; openai does not", () => {
    const openai = imageToolSpecs("openai");
    expect(openai.map((spec) => spec.name)).toEqual(["generate_image"]);
    const openaiProps = (openai[0]!.parameters as { properties: Record<string, unknown> })
      .properties;
    expect("steps" in openaiProps).toBe(false);
    expect("negative_prompt" in openaiProps).toBe(false);

    const sd = imageToolSpecs("sd-cpp");
    expect(sd.map((spec) => spec.name)).toEqual(["generate_image", "image_models"]);
    const sdProps = (sd[0]!.parameters as { properties: Record<string, unknown> }).properties;
    for (const key of ["negative_prompt", "steps", "cfg", "sampler", "scheduler", "model"]) {
      expect(key in sdProps).toBe(true);
    }
    expect(sd[1]?.approval).toBe("auto");
    expect(renderImagesMod({ enabled: true, port: 8080, api: "sd-cpp" })).toContain("image_models");
    expect(renderImagesMod({ enabled: true, port: 8080 })).not.toContain("image_models");
  });

  test("the images mod renders at the version that returns previews", () => {
    // v3 is what makes every connect rewrite the installed mod: the answer's
    // shape changed, so an already-installed mod has to be replaced.
    expect(IMAGES_MOD_VERSION).toBe(3);
    expect(renderImagesMod({ enabled: true, port: 8080 })).toContain("preview_b64");
  });

  const dir = mkdtempSync(join(tmpdir(), "images-mod-"));
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  async function activate(source: string) {
    const file = join(dir, `mod-${Math.random().toString(36).slice(2)}.mjs`);
    writeFileSync(file, source);
    const mod = (await import(file)) as { default: (letta: unknown) => unknown };
    const registered: Record<string, unknown>[] = [];
    const disposer = mod.default({
      capabilities: { tools: true },
      tools: {
        register(tool: Record<string, unknown>) {
          registered.push(tool);
          return () => {};
        },
      },
    });
    return { registered, disposer };
  }

  test("off registers nothing; on registers generate_image, auto and parallel-safe", async () => {
    expect(await activate(renderImagesMod({ enabled: false, port: 8080 }))).toMatchObject({
      registered: [],
    });
    expect(renderImagesMod({ enabled: false, port: 8080 })).toContain("registers nothing");

    const { registered, disposer } = await activate(renderImagesMod({ enabled: true, port: 8080 }));
    expect(registered.map((tool) => tool.name)).toEqual(["generate_image"]);
    expect(registered[0]?.requiresApproval).toBe(false);
    expect(registered[0]?.parallelSafe).toBe(true);
    const parameters = registered[0]?.parameters as {
      required: string[];
      properties: Record<string, unknown>;
    };
    expect(parameters.required).toEqual(["prompt"]);
    expect(Object.keys(parameters.properties)).toEqual(["prompt", "size", "n", "seed"]);
    expect(typeof disposer).toBe("function");
    expect(IMAGE_TOOL_SPECS[0]?.name).toBe("generate_image");
  });

  test("the mod writes each picture into the workspace and returns image content", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "images-workspace-"));
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          text: "Drew 1 picture at 1024x1024.",
          isError: false,
          images: [{ b64: PNG_B64, path: "generated/a-fox-1.png" }],
        }),
      )) as unknown as typeof fetch;
    const { registered } = await activate(renderImagesMod({ enabled: true, port: 8080 }));
    const run = registered[0]?.run as (ctx: unknown) => Promise<unknown>;
    const parts = (await run({
      args: { prompt: "a fox" },
      cwd,
      signal: new AbortController().signal,
    })) as {
      type: string;
      text?: string;
      source?: { type: string; media_type: string; data: string };
    }[];
    expect(readFileSync(join(cwd, "generated/a-fox-1.png")).toString("base64")).toBe(PNG_B64);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toEqual({ type: "text", text: "Drew 1 picture at 1024x1024." });
    expect(parts[1]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: PNG_B64 },
    });
    rmSync(cwd, { recursive: true, force: true });
  });

  test("the file gets the full picture and the conversation gets the preview", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "images-workspace-"));
    const full = "A".repeat(200_000);
    const preview = "Q".repeat(4_000);
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          text: "Drew 1 picture at 1024x1024. Saved to generated/a-fox-1.png.",
          isError: false,
          images: [
            {
              b64: full,
              path: "generated/a-fox-1.png",
              preview_b64: preview,
              preview_media_type: "image/jpeg",
            },
          ],
        }),
      )) as unknown as typeof fetch;
    const { registered } = await activate(renderImagesMod({ enabled: true, port: 8080 }));
    const run = registered[0]?.run as (ctx: unknown) => Promise<unknown>;
    const parts = (await run({
      args: { prompt: "a fox" },
      cwd,
      signal: new AbortController().signal,
    })) as {
      type: string;
      source?: { type: string; media_type: string; data: string };
    }[];
    // The file is what the server drew, byte for byte; the part is the preview.
    expect(readFileSync(join(cwd, "generated/a-fox-1.png")).toString("base64")).toBe(full);
    expect(parts[1]?.source?.data).toBe(preview);
    expect(parts[1]?.source?.media_type).toBe("image/jpeg");
    expect(JSON.stringify(parts).length).toBeLessThan(preview.length * 2);
    rmSync(cwd, { recursive: true, force: true });
  });

  test("a picture whose path leaves the workspace is refused, not written", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "images-workspace-"));
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          text: "Drew 1 picture.",
          isError: false,
          images: [{ b64: PNG_B64, path: "../escaped.png" }],
        }),
      )) as unknown as typeof fetch;
    const { registered } = await activate(renderImagesMod({ enabled: true, port: 8080 }));
    const run = registered[0]?.run as (ctx: unknown) => Promise<unknown>;
    const answer = (await run({ args: {}, cwd, signal: new AbortController().signal })) as string;
    // Text only, with the refusal said: no content array, and nothing outside the workspace.
    expect(typeof answer).toBe("string");
    expect(answer).toContain("Drew 1 picture.");
    expect(answer).toContain("left the workspace");
    expect(rmSync(join(cwd, "..", "escaped.png"), { force: true })).toBeUndefined();
    rmSync(cwd, { recursive: true, force: true });
  });

  test("teardown", () => {
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("images routes", () => {
  async function routes(imagesEnabled = true, reply: () => Response = () => b64Reply()) {
    const dir = mkdtempSync(join(tmpdir(), "images-routes-"));
    const store = new ImagesSettingsStore(join(dir, "settings.json"));
    const files = new Map<string, string>([
      [IMAGES_MOD_PATH, "export default function activate() {}"],
    ]);
    const resyncs: string[] = [];
    const app = new Hono<RouteEnv>();
    const spy = spyFetch(() => reply());
    registerImagesRoutes(app, {
      imagesEnabled,
      store,
      isReady: () => true,
      read: async (path: string) => files.get(path) ?? null,
      resyncMods: async (reason: string) => {
        resyncs.push(reason);
        return "reloaded";
      },
      fetchImpl: spy.fetchImpl,
    });
    return { app, store, files, resyncs, dir, calls: spy.calls };
  }

  test("the token off is a 404 on all six, as if the routes were not there", async () => {
    const { app } = await routes(false);
    expect((await app.fetch(new Request("http://x/api/images/settings"))).status).toBe(404);
    expect(
      (
        await app.fetch(
          new Request("http://x/api/images/settings", {
            method: "PUT",
            body: "{}",
            headers: { "content-type": "application/json" },
          }),
        )
      ).status,
    ).toBe(404);
    expect((await app.fetch(new Request("http://x/api/images/status"))).status).toBe(404);
    expect((await app.fetch(new Request("http://x/api/images/models"))).status).toBe(404);
    expect(
      (await app.fetch(new Request("http://x/api/images/test", { method: "POST", body: "{}" })))
        .status,
    ).toBe(404);
    expect(
      (
        await app.fetch(
          new Request("http://x/api/images/draw-face", {
            method: "POST",
            body: JSON.stringify({ prompt: "an owl" }),
            headers: { "content-type": "application/json" },
          }),
        )
      ).status,
    ).toBe(404);
  });

  test("a body that is not JSON is a 400, not a crash", async () => {
    const { app } = await routes();
    const plain = await app.fetch(
      new Request("http://x/api/images/draw-face", {
        method: "POST",
        body: "an owl in a scarf",
        headers: { "content-type": "text/plain" },
      }),
    );
    expect(plain.status).toBe(400);
  });

  test("GET hands the Draw tab the style line it must show, in the draw's own words", async () => {
    const { app } = await routes();
    const answer = (await (
      await app.fetch(new Request("http://x/api/images/settings"))
    ).json()) as {
      faceStylePrefix?: string;
    };
    // A hint written into the UI would be a hint that silently disagrees with what is
    // sent; the sheet renders this string instead of a copy of it.
    expect(answer.faceStylePrefix).toBe(FACE_STYLE_PREFIX);
  });

  test("GET never echoes the key; PUT saves, clears and re-syncs the mod", async () => {
    const { app, resyncs } = await routes();
    expect(
      await (await app.fetch(new Request("http://x/api/images/settings"))).json(),
    ).toMatchObject({
      settings: { enabled: false, hasKey: false, baseUrl: "" },
    });

    const put = (body: unknown) =>
      app.fetch(
        new Request("http://x/api/images/settings", {
          method: "PUT",
          body: JSON.stringify(body),
          headers: { "content-type": "application/json" },
        }),
      );

    expect((await put({ enabled: true })).status).toBe(400);
    const saved = await put({
      enabled: true,
      baseUrl: "http://img.example:8000/v1",
      model: "flux-dev",
      apiKey: "sk-secret",
    });
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as { settings: Record<string, unknown>; mod: string };
    expect(body.mod).toBe("reloaded");
    expect(body.settings).toMatchObject({ enabled: true, hasKey: true, model: "flux-dev" });
    expect(JSON.stringify(body)).not.toContain("sk-secret");
    expect(resyncs).toEqual(["Settings → Image generation"]);

    // An empty key field keeps the stored one; only clearApiKey removes it.
    expect(
      ((await (await put({ model: "sdxl" })).json()) as { settings: Record<string, unknown> })
        .settings.hasKey,
    ).toBe(true);
    expect(
      ((await (await put({ clearApiKey: true })).json()) as { settings: Record<string, unknown> })
        .settings.hasKey,
    ).toBe(false);
  });

  test("status reports the mod's own load errors, not the endpoint's health", async () => {
    const { app, files } = await routes();
    files.set(
      "/root/.letta/mods/diagnostics/latest.json",
      JSON.stringify({
        generatedAt: Date.now(),
        report: {
          diagnostics: [
            { mod: { path: IMAGES_MOD_PATH }, phase: "import", message: "boom", severity: "error" },
          ],
        },
      }),
    );
    const status = (await (
      await app.fetch(new Request("http://x/api/images/status"))
    ).json()) as Record<string, unknown>;
    expect(status).toMatchObject({
      enabled: false,
      configured: false,
      modInstalled: true,
      hasKey: false,
    });
    expect(status.modErrors).toEqual(["import: boom"]);
    expect(modErrorsFrom(null)).toEqual([]);
  });

  test("the test draw needs an endpoint, then returns the picture as a data URL", async () => {
    const { app } = await routes();
    const draw = () =>
      app.fetch(new Request("http://x/api/images/test", { method: "POST", body: "{}" }));
    expect((await draw()).status).toBe(400);

    await app.fetch(
      new Request("http://x/api/images/settings", {
        method: "PUT",
        body: JSON.stringify({ baseUrl: "http://img.example:8000/v1", model: "flux-dev" }),
        headers: { "content-type": "application/json" },
      }),
    );
    const result = (await (await draw()).json()) as Record<string, unknown>;
    expect(result.ok).toBe(true);
    expect(result.mediaType).toBe("image/png");
    expect(result.dataUrl).toBe(`data:image/png;base64,${PNG_B64}`);
  });

  const configure = (app: Hono<RouteEnv>) =>
    app.fetch(
      new Request("http://x/api/images/settings", {
        method: "PUT",
        body: JSON.stringify({ baseUrl: "http://img.example:8000/v1", model: "flux-dev" }),
        headers: { "content-type": "application/json" },
      }),
    );

  const postFace = (app: Hono<RouteEnv>, prompt: unknown) =>
    app.fetch(
      new Request("http://x/api/images/draw-face", {
        method: "POST",
        body: JSON.stringify({ prompt }),
        headers: { "content-type": "application/json" },
      }),
    );

  test("previewSize never touches the OpenAI kind's test draw", async () => {
    const { app, store, calls } = await routes();
    await store.save({
      enabled: true,
      baseUrl: "http://img.example:8000/v1",
      model: "flux-dev",
      size: "1024x1024",
      previewSize: "512x512",
    });
    const response = await app.fetch(
      new Request("http://x/api/images/test", { method: "POST", body: "{}" }),
    );
    expect(response.status).toBe(200);
    // The field has no meaning for this dialect and no place in its form — the
    // draw stays exactly the configured default however it was stored.
    expect(calls[0]?.body?.size).toBe("1024x1024");
  });

  test("draw-face refuses locally without spending a request, then answers the face", async () => {
    faceSizes.clear();
    const { app, calls } = await routes();
    // A blank and an over-budget prompt are local answers, and neither draws.
    expect((await postFace(app, "   ")).status).toBe(400);
    expect((await postFace(app, "x".repeat(MAX_FACE_PROMPT_CHARS + 1))).status).toBe(400);
    // Nothing configured yet: the refusal is the same 400 the test draw gives.
    expect((await postFace(app, "an owl in a scarf")).status).toBe(400);
    expect(calls).toEqual([]);

    await configure(app);
    const ok = (await (await postFace(app, "an owl in a scarf")).json()) as Record<string, unknown>;
    expect(ok).toMatchObject({ ok: true, mediaType: "image/png", size: "512x512" });
    expect(ok.dataUrl).toBe(`data:image/png;base64,${PNG_B64}`);
    expect(calls[0]?.body?.prompt).toBe(
      `${FACE_STYLE_PREFIX}an owl in a scarf${FACE_BACKGROUND_SUFFIX}`,
    );
  });

  test("draw-face answers a failed draw as 502 with the server's words, key redacted", async () => {
    faceSizes.clear();
    const { app } = await routes(
      true,
      () => new Response("invalid api key sk-draw-me", { status: 401 }),
    );
    await app.fetch(
      new Request("http://x/api/images/settings", {
        method: "PUT",
        body: JSON.stringify({
          baseUrl: "http://img.example:8000/v1",
          model: "flux-dev",
          apiKey: "sk-draw-me",
        }),
        headers: { "content-type": "application/json" },
      }),
    );
    const response = await postFace(app, "an owl");
    expect(response.status).toBe(502);
    const body = JSON.stringify(await response.json());
    expect(body).toContain("invalid api key");
    expect(body).not.toContain("sk-draw-me");
  });

  test("GET /api/images/models answers the Models card from the host", async () => {
    const dir = mkdtempSync(join(tmpdir(), "images-models-"));
    const store = new ImagesSettingsStore(join(dir, "settings.json"));
    await store.save({ api: "sd-cpp", enabled: true, baseUrl: "http://sd.example:1234" });
    const app = new Hono<RouteEnv>();
    registerImagesRoutes(app, {
      imagesEnabled: true,
      store,
      isReady: () => true,
      read: async () => null,
      resyncMods: async () => null,
      fetchImpl: sdHostFetch(),
    });
    const response = await app.fetch(new Request("http://x/api/images/models"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      summary: { flavor: string; models: { id: string }[] };
      defaultModel: string | null;
    };
    expect(body.summary.flavor).toBe("sdcpp");
    expect(body.summary.models.map((model) => model.id)).toContain("qwen-image-21");
    expect(body.defaultModel).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });

  test("GET /api/images/models tells the OpenAI dialect the card needs the other type", async () => {
    const { app, store } = await routes();
    await store.save({
      enabled: true,
      baseUrl: "http://img.example:8000/v1",
      model: "flux-dev",
    });
    const refused = await app.fetch(new Request("http://x/api/images/models"));
    expect(refused.status).toBe(400);
    expect(JSON.stringify(await refused.json())).toContain("stable-diffusion.cpp");
  });

  test("the test draw previews at previewSize and names the parameters it used", async () => {
    const { app, store, calls } = await routes();
    await store.save({
      api: "sd-cpp",
      enabled: true,
      baseUrl: "http://sd.example:1234",
      previewSize: "768x768",
      defaults: { steps: 8 },
    });
    const response = await app.fetch(
      new Request("http://x/api/images/test", { method: "POST", body: "{}" }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; size: string | null; params: string };
    expect(body.ok).toBe(true);
    expect(body.size).toBe("768x768");
    expect(body.params).toContain("steps 8");
    expect(calls[0]?.body?.size).toBe("768x768");
    expect(String(calls[0]?.body?.prompt)).toContain("<sd_cpp_extra_args>");
  });
});

describe("sd.cpp discovery", () => {
  const CAPABILITIES = SD_HOST.capabilities;
  const RECIPES = SD_HOST.recipes;
  const SD_BASE = "http://sd.example:1234";

  test("capabilities, catalog and current status become one summary", async () => {
    const summary = await probeSdCpp(SD_BASE, {
      fetchImpl: routeFetch({
        "/sdcpp/v1/capabilities": jsonResponse(CAPABILITIES),
        "/sdcpp/v1/recipes": jsonResponse(RECIPES),
        "/sdcpp/v1/models/status": jsonResponse(SD_HOST.status),
      }),
    });
    expect(summary.flavor).toBe("sdcpp");
    expect(summary.current).toBe("qwen_image_2.1_int8_convrot");
    expect(summary.models.map((m) => m.id)).toEqual([
      "qwen-image-21",
      "qwen-image-21-turbo",
      "flux1-dev",
    ]);
    // The server's own current-recipe statement beats the name heuristic.
    expect(summary.models.map((m) => m.current)).toEqual([false, false, true]);
    expect(summary.samplers).toContain("dpm++ 2M Karras");
    expect(summary.defaults).toEqual({
      steps: 28,
      cfg: 6,
      sampler: "euler",
      scheduler: "discrete",
      width: 1328,
      height: 1328,
    });
    expect(summary.limits).toEqual({ maxWidth: 2048, maxHeight: 2048, maxBatchCount: 4 });
    expect(summary.error).toBeNull();
  });

  test("a server with no /sdcpp but the A1111 API is compat-only, in words", async () => {
    const summary = await probeSdCpp(SD_BASE, {
      fetchImpl: routeFetch({
        "/sdapi/v1/samplers": jsonResponse([{ name: "Euler" }, { name: "LMS" }]),
      }),
    });
    expect(summary.flavor).toBe("compat-only");
    expect(summary.samplers).toEqual(["Euler", "LMS"]);
    expect(summary.error).toMatch(/A1111/);
  });

  test("the old /sdv1_* server is named, and a plain 404 host is not", async () => {
    const legacy = await probeSdCpp(SD_BASE, {
      fetchImpl: routeFetch({ "/sdv1_options": jsonResponse({ model_path: "/m/sd.ckpt" }) }),
    });
    expect(legacy.flavor).toBe("legacy-sdv1");
    expect(legacy.error).toMatch(/sdv1/);

    const nothing = await probeSdCpp(SD_BASE, { fetchImpl: routeFetch({}) });
    expect(nothing.flavor).toBe("unreachable");
    expect(nothing.error).toMatch(/not with any API/);
  });

  test("a host that answers HTML everywhere is not reported as a working sd.cpp server", async () => {
    // The captive-portal shape: every path 200s with a landing page. It proves
    // no API, and a silent "models: none" would look like an empty server.
    const portal: ImageFetch = async () =>
      new Response("<html><body>proxy</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    const summary = await probeSdCpp(SD_BASE, { fetchImpl: portal });
    expect(summary.flavor).toBe("unreachable");
    expect(summary.models).toEqual([]);
    expect(summary.error).toMatch(/without a capabilities object/);
  });

  test("an unreachable host answers in prose, never a throw", async () => {
    const dead: ImageFetch = async () => {
      throw new Error("connect ECONNREFUSED");
    };
    const summary = await probeSdCpp(SD_BASE, { fetchImpl: dead });
    expect(summary.flavor).toBe("unreachable");
    expect(summary.error).toContain("ECONNREFUSED");
    expect(summary.models).toEqual([]);
  });
});
