import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import {
  base64Length,
  base64NeedsPreview,
  makePreview,
  PASS_THROUGH_MAX_BYTES,
  PREVIEW_MAX_BYTES,
  PREVIEW_MAX_EDGE,
  previewIsNeeded,
} from "./preview.ts";

/** A picture with real detail: what a drawn PNG actually is, and JPEG's worst case. */
async function noisyPng(width = 1024, height = 1024): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3);
  // A seeded xorshift, so the fixture is the same picture every run and the
  // sizes asserted here cannot drift with the RNG a test has no business using.
  let state = 0x9e3779b9;
  for (let i = 0; i < pixels.length; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    pixels[i] = (state >>> 0) % 256;
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
}

/** A flat illustration — what a simple sd-cpp drawing compresses to on its own. */
async function flatPng(width = 1024, height = 1024): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3, 240);
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
}

describe("makePreview", () => {
  test("a 3 MB PNG becomes a jpeg of at most 512 px and 48 KB", async () => {
    const png = await noisyPng();
    expect(png.length).toBeGreaterThan(PASS_THROUGH_MAX_BYTES);

    const preview = await makePreview(png);
    expect(preview).not.toBeNull();
    const made = preview!;
    expect(made.mediaType).toBe("image/jpeg");
    expect(made.bytes).toBeLessThanOrEqual(PREVIEW_MAX_BYTES);
    expect(Math.max(made.width, made.height)).toBeLessThanOrEqual(PREVIEW_MAX_EDGE);

    // Not a claim about a number the code made up: decode what was produced.
    const meta = await sharp(Buffer.from(made.b64, "base64")).metadata();
    expect(meta.format).toBe("jpeg");
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(PREVIEW_MAX_EDGE);
    expect(made.bytes).toBeLessThan(Math.round(png.length / 10));
  });

  test("a flat illustration previews to a thumbnail without going soft past the bound", async () => {
    const preview = await makePreview(await flatPng());
    expect(preview).not.toBeNull();
    expect(preview!.width).toBe(PREVIEW_MAX_EDGE);
    expect(preview!.bytes).toBeLessThan(20 * 1024);
  });

  test("a portrait picture is shrunk on its longest edge, never stretched", async () => {
    const preview = await makePreview(await noisyPng(768, 1024));
    expect(preview).not.toBeNull();
    expect(preview!.height).toBe(PREVIEW_MAX_EDGE);
    expect(preview!.width).toBeLessThan(PREVIEW_MAX_EDGE);
  });

  test("something that is not a picture is null, not a throw", async () => {
    expect(await makePreview(Buffer.from("this is not a png"))).toBeNull();
    expect(await makePreview(Buffer.alloc(0))).toBeNull();
  });
});

describe("the bounds", () => {
  test("a picture already small enough to travel is left alone", () => {
    expect(previewIsNeeded(PASS_THROUGH_MAX_BYTES)).toBe(false);
    expect(previewIsNeeded(PASS_THROUGH_MAX_BYTES + 1)).toBe(true);
    expect(previewIsNeeded(3 * 1024 * 1024)).toBe(true);
  });

  test("the same bound asked of base64 is the same picture", () => {
    expect(base64Length(3)).toBe(4);
    expect(base64NeedsPreview("A".repeat(base64Length(PASS_THROUGH_MAX_BYTES)))).toBe(false);
    expect(base64NeedsPreview("A".repeat(base64Length(PASS_THROUGH_MAX_BYTES) + 1))).toBe(true);
    expect(base64NeedsPreview("A".repeat(base64Length(3 * 1024 * 1024)))).toBe(true);
  });
});
