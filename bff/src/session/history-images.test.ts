import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { base64Length, PASS_THROUGH_MAX_BYTES } from "../images/preview.ts";
import {
  describeNormalisation,
  HistoryPreviewCache,
  normaliseHistoryResponse,
} from "./history-images.ts";

/** A picture big enough to be worth previewing, and decodable, like a real drawn PNG. */
async function bigPngBase64(width = 1024, height = 1024): Promise<string> {
  const pixels = Buffer.alloc(width * height * 3);
  let state = 0x2545f491;
  for (let i = 0; i < pixels.length; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    pixels[i] = (state >>> 0) % 256;
  }
  const png = await sharp(pixels, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
  expect(png.length).toBeGreaterThan(PASS_THROUGH_MAX_BYTES);
  return png.toString("base64");
}

function historyWith(content: unknown[]): Record<string, unknown> {
  return {
    success: true,
    request_id: "web-1",
    messages: [
      { id: "m1", message_type: "message", role: "user", content },
      { id: "m2", message_type: "message", role: "assistant", content: "a fox, then" },
    ],
    has_more: false,
    next_before: null,
  };
}

function imagePart(data: string, mediaType = "image/png"): unknown {
  return { type: "image", source: { type: "base64", media_type: mediaType, data } };
}

function partsOf(response: Record<string, unknown>): unknown[] {
  const messages = response.messages as { content: unknown[] }[];
  return messages[0]!.content;
}

describe("normaliseHistoryResponse", () => {
  test("an oversized base64 part is replaced by a preview and the response is otherwise untouched", async () => {
    const big = await bigPngBase64();
    const frame = historyWith([
      {
        type: "text",
        text: "<external-tool-result>Drew 1 picture. Saved to generated/a-fox-1.png.",
      },
      imagePart(big),
      { type: "text", text: "</external-tool-result>" },
    ]);

    const { frame: out, report } = await normaliseHistoryResponse(frame, new HistoryPreviewCache());

    expect(report.replaced).toBe(1);
    expect(report.dropped).toBe(0);
    expect(report.imagesIn).toBe(big.length);
    expect(report.imagesOut).toBeLessThan(report.imagesIn / 10);

    const parts = partsOf(out);
    expect(parts).toHaveLength(3);
    // Text and order are exactly as they arrived; only the picture changed.
    expect(parts[0]).toEqual(partsOf(frame)[0]);
    expect(parts[2]).toEqual(partsOf(frame)[2]);
    const part = parts[1] as {
      type: string;
      source: { type: string; media_type: string; data: string };
    };
    expect(part.type).toBe("image");
    expect(part.source.type).toBe("base64");
    expect(part.source.media_type).toBe("image/jpeg");
    expect(part.source.data.length).toBeLessThanOrEqual(base64Length(48 * 1024));
    const meta = await sharp(Buffer.from(part.source.data, "base64")).metadata();
    expect(meta.format).toBe("jpeg");

    // The reply keeps everything the caller asked it to keep.
    expect(out.success).toBe(true);
    expect(out.request_id).toBe("web-1");
    expect(out.has_more).toBe(false);
    expect((out.messages as { id: string }[]).map((m) => m.id)).toEqual(["m1", "m2"]);
    // The frame that came in was not edited: the model's copy is not this one's to change.
    expect(partsOf(frame)[1]).toEqual(imagePart(big));
  });

  test("a page with nothing oversized comes back as the same object", async () => {
    const small = (
      await sharp(Buffer.alloc(8 * 8 * 3, 9), { raw: { width: 8, height: 8, channels: 3 } })
        .png()
        .toBuffer()
    ).toString("base64");
    const frame = historyWith([
      { type: "text", text: "hello" },
      imagePart(small),
      { tool_call_id: "t1", tool_return: [{ type: "text", text: "ok" }], status: "success" },
    ]);

    const { frame: out, report } = await normaliseHistoryResponse(frame, new HistoryPreviewCache());
    expect(out).toBe(frame);
    expect(report.replaced).toBe(0);
    expect(report.dropped).toBe(0);
    expect(report.imagesIn).toBe(small.length);
  });

  test("a response with no messages list is forwarded as it arrived", async () => {
    const frame = { success: false, error: "no such conversation" };
    expect(await normaliseHistoryResponse(frame, new HistoryPreviewCache())).toEqual({
      frame,
      report: { replaced: 0, dropped: 0, imagesIn: 0, imagesOut: 0 },
    });
  });

  test("a second read of the same picture takes the cache", async () => {
    const big = await bigPngBase64(900, 900);
    const cache = new HistoryPreviewCache();
    const frame = historyWith([imagePart(big)]);

    const first = await normaliseHistoryResponse(frame, cache);
    expect(cache.size).toBe(1);
    const second = await normaliseHistoryResponse(frame, cache);
    expect(cache.size).toBe(1);
    expect(second.report).toEqual(first.report);
    const data = (partsOf(second.frame)[0] as { source: { data: string } }).source.data;
    expect(data).toBe((partsOf(first.frame)[0] as { source: { data: string } }).source.data);
  });

  test("a part that cannot be decoded is dropped rather than forwarded whole", async () => {
    const junk = Buffer.alloc(200_000, 11).toString("base64");
    const frame = historyWith([
      { type: "text", text: "before" },
      imagePart(junk),
      { type: "text", text: "after" },
    ]);

    const { frame: out, report } = await normaliseHistoryResponse(frame, new HistoryPreviewCache());
    expect(report.dropped).toBe(1);
    expect(report.replaced).toBe(0);
    const parts = partsOf(out);
    expect(parts).toHaveLength(2);
    expect(parts).toEqual([
      { type: "text", text: "before" },
      { type: "text", text: "after" },
    ]);
    expect(describeNormalisation(report)).toContain("1 undecodable dropped");
  });

  test("a picture inside a tool return is reached the same way", async () => {
    const big = await bigPngBase64(800, 800);
    const frame = {
      success: true,
      messages: [
        {
          id: "t1",
          message_type: "tool_return",
          tool_return: [{ type: "text", text: "Drew 1 picture." }, imagePart(big)],
        },
      ],
    };

    const { frame: out, report } = await normaliseHistoryResponse(frame, new HistoryPreviewCache());
    expect(report.replaced).toBe(1);
    const parts = (out.messages as { tool_return: unknown[] }[])[0]!.tool_return;
    expect(parts).toHaveLength(2);
    expect((parts[1] as { source: { media_type: string } }).source.media_type).toBe("image/jpeg");
  });

  test("a url-sourced picture is nobody's business", async () => {
    const frame = historyWith([{ type: "image", source: { type: "url", url: "https://x/y.png" } }]);
    const { frame: out, report } = await normaliseHistoryResponse(frame, new HistoryPreviewCache());
    expect(out).toBe(frame);
    expect(report.replaced).toBe(0);
  });
});

describe("the preview cache", () => {
  test("an undecodable picture is remembered as undecodable", async () => {
    const cache = new HistoryPreviewCache();
    const junk = Buffer.alloc(200_000, 5).toString("base64");
    expect(await cache.previewFor(junk)).toBeNull();
    expect(await cache.previewFor(junk)).toBeNull();
    expect(cache.size).toBe(1);
  });

  test("the byte cap evicts what nobody asked for lately", async () => {
    const cache = new HistoryPreviewCache(60 * 1024);
    const first = await bigPngBase64(700, 700);
    const second = await bigPngBase64(720, 720);
    await cache.previewFor(first);
    await cache.previewFor(second);
    expect(cache.bytes).toBeLessThanOrEqual(60 * 1024);
    expect(cache.size).toBeLessThanOrEqual(2);
  });
});
