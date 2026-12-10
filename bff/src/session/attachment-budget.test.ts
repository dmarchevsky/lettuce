import { expect, test } from "bun:test";
import {
  heaviestInlinePictures,
  MAX_INLINE_PICTURE_BASE64,
  oversizedInlinePictures,
} from "./attachment-budget.ts";

const img = (chars: number) => ({
  type: "image",
  source: { type: "base64", media_type: "image/png", data: "A".repeat(chars) },
});

const input = (...contents: unknown[][]) => ({
  type: "input",
  payload: {
    kind: "create_message",
    messages: contents.map((content, i) => ({ role: "user", client_message_id: `m${i}`, content })),
  },
});

test("a message of pictures under the bound goes through untouched", () => {
  const frame = input([
    { type: "text", text: "four photos" },
    img(400_000),
    img(400_000),
    img(400_000),
    img(400_000),
  ]);
  expect(heaviestInlinePictures(frame)).toBe(1_600_000);
  expect(oversizedInlinePictures(frame)).toBeNull();
});

test("a message past the bound is refused, and the reason says what to do", () => {
  const frame = input([img(MAX_INLINE_PICTURE_BASE64), img(200_000)]);
  const reason = oversizedInlinePictures(frame);
  expect(reason).toContain("stops opening");
  expect(reason).toContain("send fewer at a time");
});

test("the bound is per message: a frame of several small ones is not one big one", () => {
  const frame = input([img(900_000)], [img(900_000)], [img(900_000)], [img(900_000)]);
  expect(heaviestInlinePictures(frame)).toBe(900_000);
  expect(oversizedInlinePictures(frame)).toBeNull();
});

test("things that are not attached pictures are none of our business", () => {
  expect(heaviestInlinePictures({ type: "input" })).toBe(0);
  expect(heaviestInlinePictures(input([{ type: "text", text: "hello" }]))).toBe(0);
  // A picture already flattened to the stored shape is not an attachment being written now.
  expect(
    heaviestInlinePictures(input([{ type: "image", mimeType: "image/png", data: "AA" }])),
  ).toBe(0);
  // A data field that is not a string cannot be counted, so it is not counted.
  expect(
    heaviestInlinePictures(input([{ type: "image", source: { type: "base64", data: 42 } }])),
  ).toBe(0);
});
