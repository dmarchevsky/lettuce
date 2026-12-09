/**
 * The agents' native `generate_image` tool: a mod rendered by
 * `internal-tools/mod.ts` whose work happens in the BFF (`client.ts`), so the
 * endpoint, the model and the key stay Settings configuration and nothing
 * image-server-specific is baked into an image.
 *
 * Off or unconfigured renders a mod that registers nothing — the protocol has no
 * delete, so that is the switch, exactly as in `web-tools/mod.ts`.
 */

import { MODS_DIR, renderToolsMod } from "../internal-tools/mod.ts";
import type { ToolSpec } from "../internal-tools/types.ts";
import type { ImagesServerApi } from "./settings.ts";

export const IMAGES_MOD_PATH = `${MODS_DIR}/lettuce-images.mjs`;
/**
 * v2: `generate_image` gained the stable-diffusion.cpp parameters and a second
 * tool (`image_models`) when the endpoint is an sd.cpp server.
 * v3: the picture that comes back is a preview of what was drawn, not the file
 * (LET-29) — the shape of the BFF's answer changed, so the mod changes with it.
 */
export const IMAGES_MOD_VERSION = 3;

const GENERATE_DESCRIPTION =
  "Draw an image from a text description and get the picture back, so you can look at what it made. " +
  "Describe the subject, style, framing and any text that should appear. " +
  "Sizes are up to the configured server, not to this tool: 512x512 and 1024x1024 are near-universal, " +
  "1024x768, 768x1024 and 1536x1024 are common on OpenAI-compatible servers; if one is refused the error " +
  "says what that server takes, so change `size` and try again. " +
  "You can see the result — look at it and refine the prompt instead of guessing whether it worked. " +
  "What you are shown is a preview: each picture is also saved full-resolution under `generated/` in your " +
  "workspace, so it survives in Files and you can link it from prose with a markdown image link.";

const SD_SUFFIX =
  " This server is a stable-diffusion.cpp host: it also takes negative_prompt, steps, cfg, sampler, " +
  "scheduler and model, and `image_models` says what the host offers and defaults to. The " +
  "image-generation skill explains which parameters to choose for which task — follow it, and preview " +
  "small before a final full-size draw.";

const BASE_PARAMETERS: Record<string, unknown> = {
  prompt: { type: "string", description: "What to draw, in as much detail as you can." },
  size: {
    type: "string",
    description:
      "WIDTHxHEIGHT, e.g. 1024x1024. Omit to use the configured default. The server decides what is valid.",
  },
  n: {
    type: "integer",
    minimum: 1,
    maximum: 4,
    description:
      "How many pictures to draw (default 1). Each one travels back into the conversation, so ask for more only when you want alternatives.",
  },
  seed: {
    type: "integer",
    minimum: 0,
    description:
      "Fix the randomiser to draw the same picture again. Only servers that support seeds honour it, and one that does not refuses the call and says so.",
  },
};

/** The stable-diffusion.cpp-only parameters — shown only when the server speaks that dialect. */
const SD_PARAMETERS: Record<string, unknown> = {
  negative_prompt: {
    type: "string",
    description:
      "What the picture must NOT contain — e.g. 'text, watermark, extra limbs'. Some models want plain words, others full sentences; say it naturally.",
  },
  steps: {
    type: "integer",
    minimum: 1,
    maximum: 150,
    description:
      "Sampling steps: the quality/time dial. Fewer is a fast draft, more is detail. Omit to use the server or operator default.",
  },
  cfg: {
    type: "number",
    minimum: 0,
    maximum: 30,
    description:
      "Guidance scale (CFG): how hard the model clings to the prompt. Typical 5-8; distilled/turbo models want ~1. Wrong values burn or blur the image.",
  },
  sampler: {
    type: "string",
    description:
      "Sampler name from the server's own list (`image_models` shows them). Some models require a specific one.",
  },
  scheduler: {
    type: "string",
    description: "Scheduler name from the server's own list. Omit to keep the server's choice.",
  },
  model: {
    type: "string",
    description:
      "Recipe id of a model on the host (see `image_models`). Omit for the configured default. Choosing one also makes it the server's current model for later requests.",
  },
};

const IMAGE_MODELS_SPEC: ToolSpec = {
  name: "image_models",
  description:
    "Ask the configured image server what it has: the current model, the model recipes it can switch " +
    "between, the samplers and schedulers it accepts, its size limits and its own default parameters. " +
    "Call it before your first draw on an unfamiliar host, or when a call is refused for an unknown " +
    "model, sampler or scheduler.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  // Read-only: a GET against the image server, like `web_search` is a GET out.
  approval: "auto",
};

/** The tool set for one server dialect: sd-cpp adds the rich parameters and `image_models`. */
export function imageToolSpecs(api: ImagesServerApi): readonly ToolSpec[] {
  const sd = api === "sd-cpp";
  const generate: ToolSpec = {
    name: "generate_image",
    description: GENERATE_DESCRIPTION + (sd ? SD_SUFFIX : ""),
    parameters: {
      type: "object",
      properties: sd ? { ...BASE_PARAMETERS, ...SD_PARAMETERS } : BASE_PARAMETERS,
      required: ["prompt"],
      additionalProperties: false,
    },
    // Harmless output, like web_search: drawing a picture is not an action the
    // operator has to confirm, and a prompt on every draw would make the tool
    // unusable in a cron or a channel turn.
    approval: "auto",
  };
  return sd ? [generate, IMAGE_MODELS_SPEC] : [generate];
}

/** The plain OpenAI-dialect set — kept as the default view for callers and tests. */
export const IMAGE_TOOL_SPECS: readonly ToolSpec[] = imageToolSpecs("openai");

export function renderImagesMod(options: {
  enabled: boolean;
  port: number;
  api?: ImagesServerApi;
}): string {
  return renderToolsMod({
    title: `lettuce-images v${IMAGES_MOD_VERSION}`,
    tools: options.enabled ? imageToolSpecs(options.api ?? "openai") : [],
    port: options.port,
  });
}
