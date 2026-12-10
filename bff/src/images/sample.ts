import sharp from "sharp";

/**
 * A picture that is big because it is noisy, which is what a drawn PNG is.
 *
 * A flat-colour image compresses to nothing, so a size bound measured against one
 * proves nothing; noise is the honest input. Seeded, so the same call returns the
 * same bytes: a measurement a second run cannot reproduce is an anecdote.
 */
export async function noisyPngBase64(
  width = 1024,
  height = 1024,
  seed = 0x2545f491,
): Promise<string> {
  const pixels = Buffer.alloc(width * height * 3);
  let state = seed;
  for (let i = 0; i < pixels.length; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    pixels[i] = (state >>> 0) % 256;
  }
  const png = await sharp(pixels, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
  return png.toString("base64");
}
