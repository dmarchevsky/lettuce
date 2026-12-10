import { describe, expect, test } from "bun:test";
import {
  AttachmentError,
  buildMessageContent,
  type ImageCodec,
  imageContentPart,
  isAcceptedImageType,
  MAX_IMAGES_PER_MESSAGE,
  outputTypeFor,
  type PreparedImage,
  prepareImage,
  prepareImages,
  scaledSize,
  textContentPart,
} from "./attachments.ts";

/** A real File of exactly `size` bytes claiming to be `type`. */
function fileOfSize(name: string, type: string, size: number): File {
  return new File([new Uint8Array(size)], name, { type });
}

function bitmapOf(width: number, height: number): ImageBitmap {
  return { width, height } as unknown as ImageBitmap;
}

/**
 * Codec with fixed source dimensions and a scripted encode: `bytes(quality)`
 * decides each attempt's size, and `calls` records what each attempt used.
 */
function fakeCodec(
  source: { width: number; height: number },
  bytes: (quality: number) => number,
  calls?: { quality: number[]; width: number; height: number; mimeType: string },
): ImageCodec {
  return {
    decode: async () => bitmapOf(source.width, source.height),
    encode: async (_bitmap, width, height, mimeType, quality) => {
      calls?.quality.push(quality);
      if (calls) {
        calls.width = width;
        calls.height = height;
        calls.mimeType = mimeType;
      }
      return new Blob([new Uint8Array(bytes(quality))]);
    },
  };
}

describe("type gate", () => {
  test("accepts what the model side supports, plus HEIC", () => {
    for (const type of [
      "image/jpeg",
      "image/png",
      "image/gif",
      "image/webp",
      "image/heic",
      "image/heif",
    ]) {
      expect(isAcceptedImageType(type)).toBe(true);
    }
  });

  test("rejects everything else", () => {
    for (const type of ["application/pdf", "text/plain", "image/tiff", ""]) {
      expect(isAcceptedImageType(type)).toBe(false);
    }
  });

  test("matches the type case-insensitively", () => {
    expect(isAcceptedImageType("IMAGE/JPEG")).toBe(true);
  });
});

describe("size math", () => {
  test("scales the longest edge to 1600 and preserves ratio", () => {
    expect(scaledSize(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(scaledSize(3000, 4000)).toEqual({ width: 1200, height: 1600 });
  });

  test("never upscales a small image", () => {
    expect(scaledSize(800, 600)).toEqual({ width: 800, height: 600 });
    expect(scaledSize(1600, 1600)).toEqual({ width: 1600, height: 1600 });
  });

  test("output type keeps alpha as webp, flattens the rest to jpeg", () => {
    expect(outputTypeFor("image/png")).toBe("image/webp");
    expect(outputTypeFor("image/gif")).toBe("image/webp");
    expect(outputTypeFor("image/webp")).toBe("image/webp");
    expect(outputTypeFor("image/jpeg")).toBe("image/jpeg");
    expect(outputTypeFor("image/heic")).toBe("image/jpeg");
  });
});

describe("prepareImage", () => {
  test("rejects a non-image file with a clear message", async () => {
    const codec = fakeCodec({ width: 10, height: 10 }, () => 1);
    const error = await prepareImage(fileOfSize("notes.pdf", "application/pdf", 10), codec).catch(
      (cause) => cause,
    );
    expect(error).toBeInstanceOf(AttachmentError);
    expect((error as Error).message).toContain("notes.pdf");
    expect((error as Error).message).toContain("not an image");
  });

  test("rejects a raw file over 8 MB before decoding", async () => {
    let decoded = false;
    const codec: ImageCodec = {
      decode: async () => {
        decoded = true;
        return bitmapOf(10, 10);
      },
      encode: async () => new Blob([new Uint8Array(1)]),
    };
    const error = await prepareImage(
      fileOfSize("big.png", "image/png", 9 * 1024 * 1024),
      codec,
    ).catch((cause) => cause);
    expect((error as Error).message).toContain("big.png");
    expect(decoded).toBe(false);
  });

  test("rejects a decoded bitmap over 25M pixels", async () => {
    const codec = fakeCodec({ width: 6000, height: 5000 }, () => 10);
    const error = await prepareImage(fileOfSize("pano.png", "image/png", 1000), codec).catch(
      (cause) => cause,
    );
    expect((error as Error).message).toContain("6000×5000");
  });

  test("surfaces a decode failure with HEIC-specific advice for HEIC", async () => {
    const codec: ImageCodec = {
      decode: () => Promise.reject(new Error("no decoder")),
      encode: async () => new Blob([new Uint8Array(1)]),
    };
    const heic = await prepareImage(fileOfSize("IMG_0001.heic", "image/heic", 1000), codec).catch(
      (cause) => cause,
    );
    expect((heic as Error).message).toContain("HEIC");
    const gif = await prepareImage(fileOfSize("x.gif", "image/gif", 1000), codec).catch(
      (cause) => cause,
    );
    expect((gif as Error).message).toContain("Could not read");
  });

  test("passes a small supported image through unchanged", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const source = new File([bytes], "small.gif", { type: "image/gif" });
    let encoded = false;
    const codec: ImageCodec = {
      decode: async () => bitmapOf(64, 64),
      encode: async () => {
        encoded = true;
        return new Blob([new Uint8Array(1)]);
      },
    };
    const image = await prepareImage(source, codec);
    // Unchanged bytes mean an animated GIF stays animated.
    expect(encoded).toBe(false);
    expect(image.mediaType).toBe("image/gif");
    expect(image.base64).toBe(btoa("\x01\x02\x03\x04\x05\x06\x07\x08"));
    expect(image.previewUrl).toBe(`data:image/gif;base64,${image.base64}`);
    expect(image.name).toBe("small.gif");
  });

  test("re-encodes an oversized png to webp at the scaled size", async () => {
    const calls = { quality: [] as number[], width: 0, height: 0, mimeType: "" };
    const codec = fakeCodec({ width: 4000, height: 3000 }, () => 1000, calls);
    const image = await prepareImage(fileOfSize("huge.png", "image/png", 5 * 1024 * 1024), codec);
    expect(calls.mimeType).toBe("image/webp");
    expect({ width: calls.width, height: calls.height }).toEqual({ width: 1600, height: 1200 });
    expect(calls.quality).toEqual([0.82]);
    expect(image.mediaType).toBe("image/webp");
    expect(image.previewUrl.startsWith("data:image/webp;base64,")).toBe(true);
  });

  test("walks the quality ladder until the encode fits", async () => {
    const calls = { quality: [] as number[], width: 0, height: 0, mimeType: "" };
    const codec = fakeCodec(
      { width: 2000, height: 1000 },
      (quality) => (quality > 0.7 ? 2 * 1024 * 1024 : 500),
      calls,
    );
    const image = await prepareImage(fileOfSize("busy.jpg", "image/jpeg", 3 * 1024 * 1024), codec);
    expect(calls.quality).toEqual([0.82, 0.7]);
    expect(image.mediaType).toBe("image/jpeg");
  });

  test("sends a best-effort encode under 5 MB even above target", async () => {
    const codec = fakeCodec({ width: 1600, height: 1600 }, () => 2 * 1024 * 1024);
    const image = await prepareImage(fileOfSize("dense.png", "image/png", 4 * 1024 * 1024), codec);
    expect(image.base64.length).toBeGreaterThan(0);
  });

  test("errors when it cannot get under 5 MB", async () => {
    const codec = fakeCodec({ width: 1600, height: 1600 }, () => 6 * 1024 * 1024);
    const error = await prepareImage(
      fileOfSize("huge.jpg", "image/jpeg", 7 * 1024 * 1024),
      codec,
    ).catch((cause) => cause);
    expect((error as Error).message).toContain("5 MB");
  });
});

describe("prepareImages batch", () => {
  test("keeps the good files and lists one error line per rejected one", async () => {
    const codec = fakeCodec({ width: 10, height: 10 }, () => 10);
    const batch = await prepareImages(
      [
        fileOfSize("a.png", "image/png", 10),
        fileOfSize("b.pdf", "application/pdf", 10),
        fileOfSize("c.jpg", "image/jpeg", 10),
      ],
      codec,
    );
    expect(batch.images.map((image: PreparedImage) => image.name)).toEqual(["a.png", "c.jpg"]);
    expect(batch.errors).toHaveLength(1);
    expect(batch.errors[0]).toContain("b.pdf");
  });
});

describe("content parts", () => {
  test("image part matches the shape the app-server normalizes", () => {
    const image: PreparedImage = {
      name: "x.jpg",
      mediaType: "image/jpeg",
      base64: "aGk=",
      previewUrl: "data:image/jpeg;base64,aGk=",
    };
    expect(imageContentPart(image)).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: "aGk=" },
    });
  });

  test("buildMessageContent puts text first and drops empty text", () => {
    const image: PreparedImage = {
      name: "x.jpg",
      mediaType: "image/jpeg",
      base64: "aGk=",
      previewUrl: "data:image/jpeg;base64,aGk=",
    };
    expect(buildMessageContent("  look  ", [image])).toEqual([
      textContentPart("look"),
      imageContentPart(image),
    ]);
    expect(buildMessageContent("   ", [image])).toEqual([imageContentPart(image)]);
    expect(buildMessageContent("hi", [])).toEqual([textContentPart("hi")]);
  });
});

/**
 * The write-side bound of LET-29: what one message may carry as pictures is what a history reply
 * can hold, because past the app-server's cliff (~3.2 MB) the conversation never opens again.
 * `MAX_INLINE_PICTURE_BASE64` in `bff/src/session/attachment-budget.ts` is the number the BFF
 * refuses past; this is the client staying well inside it.
 */
describe("the message budget", () => {
  /** An encode that only fits once the edge comes down — detail, not quality, is what costs it. */
  test("an image that fits only when smaller gets shrunk, not sent big", async () => {
    const widths: number[] = [];
    const codec: ImageCodec = {
      decode: async () => bitmapOf(1600, 1600),
      encode: async (_b, width) => {
        widths.push(width);
        return new Blob([new Uint8Array(width >= 1600 ? 900_000 : 120_000)]);
      },
    };
    const image = await prepareImage(fileOfSize("scan.jpg", "image/jpeg", 4_000_000), codec);
    // It tried full detail first, then paid in detail rather than in bytes.
    expect(widths[0]).toBe(1600);
    expect(widths.at(-1)!).toBeLessThan(1600);
    expect(image.base64.length).toBeLessThan(200_000);
  });

  test("four at the client's own ceiling stay under the bound the BFF refuses past", async () => {
    const codec: ImageCodec = {
      decode: async () => bitmapOf(1600, 1200),
      // The worst honest case: every encode comes back just under the per-image target.
      encode: async () => new Blob([new Uint8Array(350 * 1024)]),
    };
    const files = [1, 2, 3, 4].map((n) => fileOfSize(`photo-${n}.jpg`, "image/jpeg", 5_000_000));
    const prepared = await Promise.all(files.map((f) => prepareImage(f, codec)));
    const base64Total = prepared.reduce((n, p) => n + p.base64.length, 0);
    expect(prepared.length).toBe(MAX_IMAGES_PER_MESSAGE);
    // The BFF's hard bound, repeated here on purpose: if one side moves, this test says so.
    expect(base64Total).toBeLessThan(2_500_000);
  });
});

describe("shrinking for size", () => {
  test("a panorama is scaled down, never sideways up", async () => {
    const sizes: [number, number][] = [];
    // Encode cost follows pixels, so only a real proportional shrink can reach the target.
    const codec: ImageCodec = {
      decode: async () => bitmapOf(1600, 600),
      encode: async (_b, width, height) => {
        sizes.push([width, height]);
        return new Blob([new Uint8Array(width * height > 400_000 ? 900_000 : 100_000)]);
      },
    };
    const image = await prepareImage(fileOfSize("pano.jpg", "image/jpeg", 6_000_000), codec);
    expect(image.base64.length).toBeLessThan(200_000);
    // Never enlarged, and the aspect ratio survived the ladder.
    for (const [w, h] of sizes) {
      expect(w).toBeLessThanOrEqual(1600);
      expect(h).toBeLessThanOrEqual(600);
      expect(Math.abs(w / h - 1600 / 600)).toBeLessThan(0.02);
    }
    expect(sizes.length).toBeGreaterThan(1);
  });
});
