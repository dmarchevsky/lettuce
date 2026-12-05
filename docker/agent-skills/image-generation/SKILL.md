---
name: image-generation
description: Load BEFORE drawing any picture with generate_image — it says how the tool works (pictures come back for you to look at, and land under generated/), how to ask an image server what it has with image_models, which parameters to choose per model family (SD-style, Flux, Qwen Image 2.1 and Turbo) and per task, and the preview-small-then-final loop that wastes no minutes.
---

# Drawing pictures

You have `generate_image` (draws and shows you the result) and, on a
stable-diffusion.cpp host, `image_models` (read-only: what the host has). The endpoint, its
defaults and any per-host overrides are the operator's configuration — you steer per call.

## The tools

- `generate_image(prompt, size?, n?, seed?, negative_prompt?, steps?, cfg?, sampler?,
  scheduler?, model?)` — draws and returns the pictures: you can **see** them, and each is saved
  under `generated/` in your workspace, so it survives in Files and you can link it from prose
  with a markdown image link. `prompt` is the only required argument; describe subject, style,
  framing, and any text that should appear, as plainly as you would to an illustrator.
- `image_models()` — **only exists on stable-diffusion.cpp hosts.** It answers the current model,
  the model recipes the host can switch between, the samplers and schedulers it accepts, its size
  limits, its own defaults, and what Lettuce applies on top. Call it before your first draw on an
  unfamiliar host, or whenever a call is refused for an unknown sampler, scheduler or model.
- On a plain OpenAI-compatible host the sd-only parameters (`negative_prompt`, `steps`, `cfg`,
  `sampler`, `scheduler`, `model`) are refused — that endpoint takes only `prompt`, `size`, `n`
  and `seed`. The refusal says so; do not retry with them.

## The loop that wastes nothing

1. **Ask once:** `image_models` on a host you have not drawn on yet.
2. **Preview small**: draft at 384–512 px and few steps (say 8) to check composition, text and
   style. Generation time scales with pixel count — a full-size draw on a modest GPU can take
   5–10 minutes while a 384 px preview is under a minute there (seconds on a big GPU). Never
   burn minutes finding out the composition was wrong.
3. **Look at the picture you got** — really look. Refine the prompt (or one parameter at a time),
   don't re-roll blindly.
4. **Final render** at the real size. When a preview was right and you only want it bigger, keep
   the same prompt and fix `seed` where the preview used one.

## Choosing parameters (stable-diffusion.cpp hosts)

Order of precedence: your argument > the operator's configured default > the server's default
(`image_models` shows both). **Blank is usually right** — the operator tuned the host for a reason.
Override per task, not per taste.

- `steps` — quality/time dial: 6–8 for a quick look, the server default (often 20–30) for finals,
  more rarely helps. Halving it halves the wait.
- `cfg` — how hard the model clings to the prompt. ~5–8 typical for SD-style checkpoints; too high
  burns color and detail into the image. **Guidance-distilled families want ~1** (Qwen Image 2.1,
  Turbo, most Flux dev/Klein recipes) — check the host's own default in `image_models` first.
- `negative_prompt` — what must NOT appear ("text, watermark, extra fingers"). Some models want
  keywords, others whole sentences; phrase it naturally.
- `sampler` / `scheduler` — only set them when the model family asks (below) or the server refused
  without them; the names must come from the host's own list (`image_models`).
- `model` — a recipe id from `image_models` when the host has more than one and another fits the
  job (a Turbo recipe is usually the fast preview). Note: choosing a model also makes it the
  server's current model for requests that name none — say so in your reply if it matters.
- `size` — the server decides what is valid; a refusal names what it takes, so adjust and retry.
  Keep a side near-square (~64 px multiples): 512/768/1024 square, 1024x768 landscape.

| Family (recipe hints) | sampler | steps | cfg | notes |
| --- | --- | --- | --- | --- |
| SD 1.5-style checkpoints | euler_a | 20–30 | 5–8 | negative prompts work well as keyword lists |
| SDXL-style checkpoints | euler_a | 25–35 | 5–8 | native ~1024 px; small sizes come out mushy |
| Flux (flux1-dev, flux2-klein) | leave server default | default | default | follow the operator's host; cfg ~1–3.5 distilled |
| **Qwen Image 2.1** (`qwen-image-21`) | **euler** | **~20** | **~1** | guidance-distilled: its server default CFG is 1 — prompt text renders well, say the exact words and their placement |
| **Qwen Image 2.1 Turbo** (`qwen-image-21-turbo`) | **euler** | **8** | **1.0** | fixed 8-step sigma schedule lives server-side; ideal for previews |
| **Z-Image-Turbo** (`z-image-turbo`) | `euler_a` / `euler` | **8** (16 max, for grain) | **~1** | distilled: at CFG 1 the negative prompt is ignored — skip it; karras-style schedules wreck it at 8 steps |

Unknown recipe? Draw the way its family says, or preview at the server defaults and look.

## Qwen Image 2.1 specifics

- Say the words to render literally: `a sign that reads "OPEN LATE"` — and state where.
- For a transparent-background picture, prompt for it in this shape (the alpha is prompt-driven):
  `This is an RGBA image with transparency. <description>. The image has alpha channel and the
  background is transparent.` Only `.png`/`.webp` keep the alpha.
- Editing an existing picture is not this tool's job here (no reference-image input); draw fresh
  or describe the change as a new scene.

## When a draw fails

- The refusal is the server's own words — read them and fix that (`size`, sampler name, the
  parameter it names). A timeout on a local host usually means a queue or a cold model load:
  retry once at a smaller size, and tell the operator a slow host may want a longer timeout in
  Settings → Image generation.
- `n` costs a full draw each and every picture rides the conversation — draw one, or two only when
  you genuinely want alternatives.
