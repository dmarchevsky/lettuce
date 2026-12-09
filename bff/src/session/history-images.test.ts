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

/** The sentence the image tool says, which is what marks a row as one it wrote. */
function savedTo(names: string[]): { type: "text"; text: string } {
  return {
    type: "text",
    text: `Drew ${names.length} pictures at 1024x1024. Saved to ${names
      .map((name) => `generated/${name}`)
      .join(", ")}.`,
  };
}

function historyWith(content: unknown[]): Record<string, unknown> {
  return {
    success: true,
    request_id: "web-1",
    messages: [{ type: "message", id: "m1", message: { role: "user", content } }],
    has_more: false,
    next_before: null,
  };
}

function imagePart(data: string): unknown {
  return { type: "image", source: { type: "base64", media_type: "image/png", data } };
}

/** How a stored conversation carries an inline picture — flat, not under `source`. */
function storedImagePart(data: string): unknown {
  return { type: "image", mimeType: "image/png", data };
}

function contentOf(response: Record<string, unknown>): unknown[] {
  const messages = response.messages as { message: { content: unknown[] } }[];
  return messages[0]!.message.content;
}

describe("normaliseHistoryResponse", () => {
  test("an oversized base64 part is replaced by a preview and the response is otherwise untouched", async () => {
    const big = await bigPngBase64();
    const frame = historyWith([
      savedTo(["a-red-fox-in-snow-1.png"]),
      imagePart(big),
      { type: "text", text: "What do you think?" },
    ]);

    const { frame: out, report } = await normaliseHistoryResponse(frame, new HistoryPreviewCache());

    expect(report.replaced).toBe(1);
    expect(report.dropped).toBe(0);
    expect(report.imagesIn).toBe(big.length);
    expect(report.imagesOut).toBeLessThan(report.imagesIn / 10);

    const parts = contentOf(out);
    expect(parts).toHaveLength(3);
    // Text and order are exactly as they arrived; only the picture changed.
    expect(parts[0]).toEqual(contentOf(frame)[0]);
    expect(parts[2]).toEqual(contentOf(frame)[2]);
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
    expect((out.messages as { id: string }[]).map((m) => m.id)).toEqual(["m1"]);
    // The frame that came in was not edited: the model's copy is not this one's to change.
    expect(contentOf(frame)[1]).toEqual(imagePart(big));
  });

  test("a stored picture in a message's own flat shape is bounded the same way", async () => {
    // The shape a conversation's `messages.jsonl` holds (upstream projects it into
    // the `source` shape on the way out). Handled so that measuring the file and
    // bounding the reply cannot disagree about what a picture looks like.
    const big = await bigPngBase64(1000, 1000);
    const frame = historyWith([
      { type: "text", text: "<task-notification>\n<status>completed</status>" },
      savedTo(["a-red-fox-in-snow-1.png"]),
      storedImagePart(big),
    ]);

    const { frame: out, report } = await normaliseHistoryResponse(frame, new HistoryPreviewCache());
    expect(report.replaced).toBe(1);
    const part = contentOf(out)[2] as { type: string; mimeType: string; data: string };
    expect(part.type).toBe("image");
    expect(part.mimeType).toBe("image/jpeg");
    expect(part.data).not.toBe(big);
    expect(part.data.length).toBeLessThanOrEqual(base64Length(48 * 1024));
    expect(contentOf(out)).toHaveLength(3);
  });

  test("a photograph someone attached is left exactly as it arrived", async () => {
    // No `Saved to generated/...` sentence, so nothing says this picture is a
    // duplicate of a file on disk — and the client already sized it down.
    const photo = await bigPngBase64(1000, 1000);
    const frame = historyWith([{ type: "text", text: "look at this" }, storedImagePart(photo)]);

    const { frame: out, report } = await normaliseHistoryResponse(frame, new HistoryPreviewCache());
    expect(out).toBe(frame);
    expect(report.untouched).toBe(1);
    expect(report.replaced).toBe(0);
    expect(report.imagesIn).toBe(photo.length);
    expect(report.imagesOut).toBe(photo.length);
  });

  test("a page with nothing oversized comes back as the same object", async () => {
    const small = (
      await sharp(Buffer.alloc(8 * 8 * 3, 9), { raw: { width: 8, height: 8, channels: 3 } })
        .png()
        .toBuffer()
    ).toString("base64");
    const frame = historyWith([
      savedTo(["a-cat-1.png"]),
      imagePart(small),
      { tool_call_id: "t1", tool_return: [{ type: "text", text: "ok" }], status: "success" },
    ]);

    const { frame: out, report } = await normaliseHistoryResponse(frame, new HistoryPreviewCache());
    expect(out).toBe(frame);
    expect(report.replaced).toBe(0);
    expect(report.untouched).toBe(0);
    expect(report.imagesIn).toBe(small.length);
  });

  test("a response with no messages list is forwarded as it arrived", async () => {
    const frame = { success: false, error: "no such conversation" };
    const { frame: out, report } = await normaliseHistoryResponse(frame, new HistoryPreviewCache());
    expect(out).toBe(frame);
    expect(report).toEqual({
      replaced: 0,
      dropped: 0,
      untouched: 0,
      imagesIn: 0,
      imagesOut: 0,
    });
  });

  test("a second read of the same picture takes the cache", async () => {
    const big = await bigPngBase64(900, 900);
    const cache = new HistoryPreviewCache();
    const frame = historyWith([savedTo(["a-fox-1.png"]), imagePart(big)]);

    const first = await normaliseHistoryResponse(frame, cache);
    expect(cache.size).toBe(1);
    const second = await normaliseHistoryResponse(frame, cache);
    expect(cache.size).toBe(1);
    expect(second.report).toEqual(first.report);
    const dataOf = (response: Record<string, unknown>): string =>
      (contentOf(response)[1] as { source: { data: string } }).source.data;
    expect(dataOf(second.frame)).toBe(dataOf(first.frame));
  });

  test("a part that cannot be decoded is dropped rather than forwarded whole", async () => {
    const junk = Buffer.alloc(200_000, 11).toString("base64");
    const frame = historyWith([
      savedTo(["a-fox-1.png"]),
      { type: "text", text: "before" },
      imagePart(junk),
      { type: "text", text: "after" },
    ]);

    const { frame: out, report } = await normaliseHistoryResponse(frame, new HistoryPreviewCache());
    expect(report.dropped).toBe(1);
    expect(report.replaced).toBe(0);
    expect(contentOf(out)).toEqual([
      contentOf(frame)[0],
      { type: "text", text: "before" },
      { type: "text", text: "after" },
    ]);
    expect(describeNormalisation(report)).toContain("1 undecodable dropped");
  });

  test("a picture in a tool return row is reached the same way", async () => {
    const big = await bigPngBase64(800, 800);
    const frame = {
      success: true,
      messages: [
        {
          type: "tool_return_message",
          id: "t1",
          tool_return: [savedTo(["a-fox-1.png"]), storedImagePart(big)],
        },
      ],
    };

    const { frame: out, report } = await normaliseHistoryResponse(frame, new HistoryPreviewCache());
    expect(report.replaced).toBe(1);
    const parts = (out.messages as { tool_return: unknown[] }[])[0]!.tool_return;
    expect(parts).toHaveLength(2);
    expect((parts[1] as { mimeType: string }).mimeType).toBe("image/jpeg");
  });

  test("a url-sourced picture is nobody's business", async () => {
    const frame = historyWith([
      savedTo(["a-fox-1.png"]),
      { type: "image", source: { type: "url", url: "https://x/y.png" } },
    ]);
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
