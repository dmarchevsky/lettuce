/**
 * The `generate_image` tool's handler, plus the store its settings live in.
 *
 * Everything here is BFF-local: the endpoint and its key are read from
 * `bff-data` (0600 — agent shells must not read a key they could use), the draw
 * is the BFF's own fetch to whatever OpenAI-compatible endpoint the operator
 * configured, and the pictures come back in the tool answer so the mod can both
 * save them into the agent's workspace and show them to the model
 * (`internal-tools/mod.ts`, `ToolAnswer.images`).
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ToolAnswer, ToolCallContext } from "../internal-tools/types.ts";
import {
  type DrawedImage,
  type DrawRequest,
  drawImages,
  endpointFromSettings,
  type ImageFetch,
} from "./client.ts";
import { makePreview, previewIsNeeded } from "./preview.ts";
import { probeSdCpp } from "./sdcpp.ts";
import {
  applyImagesSettingsUpdate,
  DEFAULT_IMAGE_GENERATION_DEFAULTS,
  type ImagesSettings,
  imagesConfigured,
  imagesEndpointUsable,
  MAX_IMAGE_CFG,
  MAX_IMAGE_SAMPLER_NAME,
  MAX_IMAGE_STEPS,
  MIN_IMAGE_CFG,
  MIN_IMAGE_STEPS,
  parseStoredImagesSettings,
  renderStoredImagesSettings,
} from "./settings.ts";

/** The settings file is written 0600: it holds an API key. */
export class ImagesSettingsStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly onWriteError: (error: unknown) => void = () => {},
  ) {}

  async load(): Promise<ImagesSettings> {
    let text: string | null = null;
    try {
      text = await readFile(this.file, "utf8");
    } catch {
      text = null;
    }
    return parseStoredImagesSettings(text);
  }

  /** Save a browser update, then hand back what is now stored. Throws on a bad body. */
  async save(body: unknown): Promise<ImagesSettings> {
    // The whole read-modify-write rides the queue, not just the write: two tabs
    // saving at once must not merge against a stale base (one restoring a key
    // the other just cleared is the visible form of that).
    const run = this.queue.then(async () => {
      const next = applyImagesSettingsUpdate(await this.load(), body);
      await this.write(renderStoredImagesSettings(next));
      return next;
    });
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async write(snapshot: string): Promise<void> {
    try {
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
      const temp = `${this.file}.${randomUUID()}.tmp`;
      // 0600 because this file holds a credential the agents must not have.
      await writeFile(temp, snapshot, { mode: 0o600 });
      await rename(temp, this.file);
    } catch (error) {
      this.onWriteError(error);
      throw error;
    }
  }

  drain(): Promise<void> {
    return this.queue.then(() => undefined);
  }
}

/** What the handler may borrow from `index.ts`. */
export interface ImagesDeps {
  /** Fresh settings every call, so a Settings save takes effect without a reload. */
  settings: () => Promise<ImagesSettings>;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: ImageFetch;
}

/** The pictures live here, relative to whatever workspace the turn runs in. */
const SAVE_DIR = "generated";
const MAX_PROMPT_CHARS = 2_000;
const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

/** `A red fox, on snow` → `a-red-fox-on-snow`; never empty, never longer than 48. */
export function slugifyPrompt(prompt: string): string {
  const slug = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return slug || "image";
}

function invalid(why: string): ToolAnswer {
  return { text: `generate_image: ${why}`, isError: true };
}

/** Recipe ids are short slugs (`qwen-image-21`); anything wilder is a typo. */
const MODEL_RECIPE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

/** What a call may pass beyond the universal four; only sd-cpp servers take them. */
interface SdCall {
  negativePrompt?: string;
  steps?: number;
  cfg?: number;
  sampler?: string;
  scheduler?: string;
  modelRecipe?: string;
}

/** The wire name each sd-only tool argument arrived as, for the refusal wording. */
const SD_ARG_NAMES = ["negative_prompt", "steps", "cfg", "sampler", "scheduler", "model"] as const;

/**
 * Effective sd-cpp parameters: the call wins over the operator's Settings
 * defaults, and a field neither sets stays absent so the server's own (host-
 * tuned) default applies. Shared with the Settings test draw so it runs the
 * same policy an agent's call would.
 */
export function sdEffective(settings: ImagesSettings, call: SdCall): SdCall {
  const d = settings.defaults ?? DEFAULT_IMAGE_GENERATION_DEFAULTS;
  return {
    negativePrompt: call.negativePrompt,
    steps: call.steps ?? d.steps ?? undefined,
    cfg: call.cfg ?? d.cfg ?? undefined,
    sampler: call.sampler ?? d.sampler ?? undefined,
    scheduler: call.scheduler ?? d.scheduler ?? undefined,
    // A stored default only becomes a recipe if it is recipe-shaped: a kind
    // switch keeps the old OpenAI model id in `model`, and a colon-carrying
    // model id is not a recipe the server can load.
    modelRecipe:
      call.modelRecipe ??
      (settings.model && MODEL_RECIPE.test(settings.model) ? settings.model : undefined),
  };
}

/** The parameters a draw actually used, as one line of prose (or null). */
export function describeSdParams(request: DrawRequest & SdCall): string | null {
  const bits: string[] = [];
  if (request.steps !== undefined) bits.push(`steps ${request.steps}`);
  if (request.cfg !== undefined) bits.push(`CFG ${request.cfg}`);
  if (request.sampler) bits.push(`sampler ${request.sampler}`);
  if (request.scheduler) bits.push(`scheduler ${request.scheduler}`);
  if (request.modelRecipe) bits.push(`model ${request.modelRecipe}`);
  return bits.length ? bits.join(", ") : null;
}

/** Validate the tool arguments, or return the refusal the model should read. */
function readArgs(args: Record<string, unknown>):
  | {
      ok: true;
      prompt: string;
      size?: string;
      n?: number;
      seed?: number;
      sd: SdCall;
      sdUsed: string[];
    }
  | { ok: false; answer: ToolAnswer } {
  const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
  if (!prompt) return { ok: false, answer: invalid("`prompt` is required.") };
  if (prompt.length > MAX_PROMPT_CHARS) {
    return {
      ok: false,
      answer: invalid(`\`prompt\` must be at most ${MAX_PROMPT_CHARS} characters.`),
    };
  }
  const out: {
    prompt: string;
    size?: string;
    n?: number;
    seed?: number;
    sd: SdCall;
    sdUsed: string[];
  } = { prompt, sd: {}, sdUsed: [] };
  if (args.size !== undefined && args.size !== null) {
    const size = typeof args.size === "string" ? args.size.trim() : "";
    if (!/^\d{2,5}x\d{2,5}$/.test(size)) {
      return { ok: false, answer: invalid("`size` must be WIDTHxHEIGHT, like 1024x1024.") };
    }
    out.size = size;
  }
  if (args.n !== undefined && args.n !== null) {
    const n = Number(args.n);
    if (!Number.isInteger(n) || n < 1 || n > 4) {
      return { ok: false, answer: invalid("`n` must be an integer from 1 to 4.") };
    }
    out.n = n;
  }
  if (args.seed !== undefined && args.seed !== null) {
    const seed = Number(args.seed);
    if (!Number.isInteger(seed) || seed < 0) {
      return { ok: false, answer: invalid("`seed` must be a non-negative integer.") };
    }
    out.seed = seed;
  }
  // sd-cpp-only arguments, bounds-checked here; whether the endpoint accepts
  // them at all is the handler's call, since only it knows the server kind.
  if (args.negative_prompt !== undefined && args.negative_prompt !== null) {
    out.sdUsed.push(SD_ARG_NAMES[0]);
    const text =
      typeof args.negative_prompt === "string" ? args.negative_prompt.trim() : "not a string";
    if (text === "not a string" || text.length > MAX_PROMPT_CHARS) {
      return {
        ok: false,
        answer: invalid(
          `\`negative_prompt\` must be a string of at most ${MAX_PROMPT_CHARS} chars.`,
        ),
      };
    }
    if (text) out.sd.negativePrompt = text;
  }
  if (args.steps !== undefined && args.steps !== null) {
    out.sdUsed.push(SD_ARG_NAMES[1]);
    const steps = Number(args.steps);
    if (!Number.isInteger(steps) || steps < MIN_IMAGE_STEPS || steps > MAX_IMAGE_STEPS) {
      return {
        ok: false,
        answer: invalid(`\`steps\` must be an integer ${MIN_IMAGE_STEPS}..${MAX_IMAGE_STEPS}.`),
      };
    }
    out.sd.steps = steps;
  }
  if (args.cfg !== undefined && args.cfg !== null) {
    out.sdUsed.push(SD_ARG_NAMES[2]);
    const cfg = Number(args.cfg);
    if (!Number.isFinite(cfg) || cfg < MIN_IMAGE_CFG || cfg > MAX_IMAGE_CFG) {
      return {
        ok: false,
        answer: invalid(`\`cfg\` must be a number ${MIN_IMAGE_CFG}..${MAX_IMAGE_CFG}.`),
      };
    }
    out.sd.cfg = cfg;
  }
  for (const key of ["sampler", "scheduler"] as const) {
    const value = args[key];
    if (value === undefined || value === null) continue;
    out.sdUsed.push(key);
    const name = typeof value === "string" ? value.trim() : "";
    if (!name || name.length > MAX_IMAGE_SAMPLER_NAME) {
      return { ok: false, answer: invalid(`\`${key}\` must be a short sampler/scheduler name.`) };
    }
    if (key === "sampler") out.sd.sampler = name;
    else out.sd.scheduler = name;
  }
  if (args.model !== undefined && args.model !== null) {
    out.sdUsed.push(SD_ARG_NAMES[5]);
    const model = typeof args.model === "string" ? args.model.trim() : "";
    if (!MODEL_RECIPE.test(model)) {
      return {
        ok: false,
        answer: invalid(
          "`model` must be a recipe id — a short slug of letters, digits, dot, dash or underscore.",
        ),
      };
    }
    out.sd.modelRecipe = model;
  }
  return { ok: true, ...out };
}

function describe(
  drawn: DrawedImage[],
  size: string | null,
  seed: number | undefined,
  params: string | null,
): string {
  const count = `${drawn.length} picture${drawn.length === 1 ? "" : "s"}`;
  const bits = [`Drew ${count}`];
  if (size) bits.push(`at ${size}`);
  if (seed !== undefined) bits.push(`with seed ${seed}`);
  let line = `${bits.join(" ")}.`;
  if (params) line += ` Used ${params}.`;
  return line;
}

/**
 * The tool: validate, draw, and hand back pictures plus a text line naming the
 * size, the seed when one was used, and where each file was saved.
 *
 * The answer carries `images` (b64 + workspace-relative path) rather than the
 * bytes inline: the mod runs inside the agent's workspace and is the only one
 * who can write there, and it also turns them into image content for letta-code.
 *
 * Since LET-29 the bytes it turns into content are a **preview** of the picture,
 * not the picture: what was stored rode every later history replay, and a
 * conversation that drew pictures ten times stopped opening at all. `b64` is
 * still the file's bytes; `preview_b64` is what the conversation keeps.
 */
export async function generateImageTool(
  args: Record<string, unknown>,
  deps: ImagesDeps,
  context?: ToolCallContext,
): Promise<ToolAnswer> {
  const parsed = readArgs(args);
  if (!parsed.ok) return parsed.answer;

  const settings = await deps.settings();
  if (!imagesConfigured(settings)) {
    return invalid(
      "image generation is not configured — the operator has to set an endpoint and a model in Settings → Image generation.",
    );
  }
  if (parsed.sdUsed.length > 0 && settings.api !== "sd-cpp") {
    return invalid(
      `\`${parsed.sdUsed[0]}\` needs a stable-diffusion.cpp server; this endpoint is set to OpenAI-compatible in Settings → Image generation.`,
    );
  }
  const size = parsed.size ?? settings.size ?? null;
  /** Pictures the mod was given whole because no preview could be built for them. */
  const unpreviewed: string[] = [];
  const request: DrawRequest & SdCall = {
    prompt: parsed.prompt,
    size: size ?? undefined,
    n: parsed.n,
    seed: parsed.seed,
  };
  if (settings.api === "sd-cpp") Object.assign(request, sdEffective(settings, parsed.sd));
  const params = settings.api === "sd-cpp" ? describeSdParams(request) : null;
  const result = await drawImages(endpointFromSettings(settings), request, {
    fetchImpl: deps.fetchImpl,
    signal: context?.signal,
  });
  if (!result.ok) {
    // The server's own words, because the agent's next move (drop `n`, change
    // the size) depends on them — but a server or proxy that echoes the bearer
    // value it just refused must not smuggle our key into the persisted tool
    // return, where the agents can read it back out of the conversation.
    const error = settings.apiKey
      ? result.error.split(settings.apiKey).join("[redacted]")
      : result.error;
    return { text: `generate_image failed: ${error}`, isError: true };
  }

  const slug = slugifyPrompt(parsed.prompt);
  const images = await Promise.all(
    result.images.map(async (image, index) => {
      const path = `${SAVE_DIR}/${slug}-${index + 1}.${IMAGE_EXTENSIONS[image.mediaType] ?? "png"}`;
      const raw = Buffer.from(image.b64, "base64");
      const entry: NonNullable<ToolAnswer["images"]>[number] = { b64: image.b64, path };
      if (previewIsNeeded(raw.length)) {
        const preview = await makePreview(raw);
        if (preview) {
          entry.preview_b64 = preview.b64;
          entry.preview_media_type = preview.mediaType;
        } else {
          unpreviewed.push(path);
        }
      }
      return entry;
    }),
  );
  const text = [
    `${describe(result.images, size, parsed.seed, params)}.`,
    `Saved to ${images.map((image) => image.path).join(", ")}.`,
    // Facts only. Telling the model to look at the pictures it can see, or that
    // they are saved where Files can reach them, is the tool description's job
    // (`mod.ts`); here the same sentence is what a person reads in the transcript.
    // A picture that could not be previewed is the one case where the answer has
    // to explain itself: it is in the conversation whole, and that costs the next
    // reload, so say which one rather than let anyone wonder why it is huge.
    ...(unpreviewed.length
      ? [
          `No preview could be made for ${unpreviewed.join(", ")}; the full picture travels in its place.`,
        ]
      : []),
  ].join(" ");
  return { text, isError: false, images };
}

/**
 * The `image_models` tool: the same discovery the Settings Models card shows,
 * in words an agent can act on — what is on the host, what samplers it takes,
 * what it defaults to, and what Lettuce overrides on top. Read-only by
 * construction: `probeSdCpp` never queues a draw or switches a model.
 */
export async function imageModelsTool(
  _args: Record<string, unknown>,
  deps: ImagesDeps,
): Promise<ToolAnswer> {
  const settings = await deps.settings();
  if (settings.api !== "sd-cpp" || !imagesEndpointUsable(settings)) {
    return {
      text: "image_models: needs a stable-diffusion.cpp endpoint — the server type is set in Settings → Image generation.",
      isError: true,
    };
  }
  const summary = await probeSdCpp(settings.baseUrl, {
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });
  if (summary.flavor === "unreachable") {
    return {
      text: `image_models: ${summary.error ?? "the image server could not be reached."}`,
      isError: true,
    };
  }
  const lines: string[] = [`Image server ${settings.baseUrl} (${summary.flavor}).`];
  if (summary.current) lines.push(`Current model: ${summary.current}.`);
  if (summary.models.length > 0) {
    lines.push("Models on this host (pass an id as `model` to generate_image):");
    for (const model of summary.models) {
      lines.push(`  ${model.id} — ${model.label}${model.current ? " [current]" : ""}`);
    }
  }
  if (summary.samplers.length > 0) lines.push(`Samplers: ${summary.samplers.join(", ")}.`);
  if (summary.schedulers.length > 0) lines.push(`Schedulers: ${summary.schedulers.join(", ")}.`);
  if (summary.defaults) {
    const d = summary.defaults;
    const bits: string[] = [];
    if (d.steps !== null) bits.push(`steps ${d.steps}`);
    if (d.cfg !== null) bits.push(`CFG ${d.cfg}`);
    if (d.sampler) bits.push(`sampler ${d.sampler}`);
    if (d.scheduler) bits.push(`scheduler ${d.scheduler}`);
    if (d.width && d.height) bits.push(`size ${d.width}x${d.height}`);
    if (bits.length > 0) lines.push(`Server defaults: ${bits.join(", ")}.`);
  }
  if (summary.limits.maxWidth || summary.limits.maxBatchCount) {
    const bits: string[] = [];
    if (summary.limits.maxWidth && summary.limits.maxHeight) {
      bits.push(`largest ${summary.limits.maxWidth}x${summary.limits.maxHeight}`);
    }
    if (summary.limits.maxBatchCount) bits.push(`up to ${summary.limits.maxBatchCount} per call`);
    lines.push(`Limits: ${bits.join(", ")}.`);
  }
  const lettuce: string[] = [];
  if (settings.size) lettuce.push(`size ${settings.size}`);
  const host = settings.defaults ?? DEFAULT_IMAGE_GENERATION_DEFAULTS;
  if (host.steps !== null) lettuce.push(`steps ${host.steps}`);
  if (host.cfg !== null) lettuce.push(`CFG ${host.cfg}`);
  if (host.sampler) lettuce.push(`sampler ${host.sampler}`);
  if (host.scheduler) lettuce.push(`scheduler ${host.scheduler}`);
  if (settings.model) lettuce.push(`model ${settings.model}`);
  lines.push(
    lettuce.length > 0
      ? `Lettuce defaults for this host (overridden per call): ${lettuce.join(", ")}.`
      : "Lettuce sets no defaults for this host — calls use the server's own.",
  );
  if (summary.error) lines.push(`Note: ${summary.error}`);
  return { text: lines.join("\n"), isError: false };
}
