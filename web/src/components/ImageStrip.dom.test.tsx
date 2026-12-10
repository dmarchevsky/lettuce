/**
 * What a picture in the transcript does when you tap it (LET-29).
 *
 * The strip shows a preview — that is the whole change — but tapping it is for
 * looking, and looking wants the file. These are the two claims the plan would
 * otherwise have had to leave to a click-through: the viewer opens the file the
 * preview was made from, and a file that refuses to load costs the viewer nothing
 * because the preview it came from is still there.
 */
import { expect, test } from "bun:test";
import type { TranscriptImage } from "../lib/messages.ts";
import { click, mount, settle } from "../test/harness.tsx";
import { ImageStrip } from "./ImageStrip.tsx";

const PREVIEW: TranscriptImage = {
  mediaType: "image/jpeg",
  dataUrl: "data:image/jpeg;base64,/9j/preview",
};
const FILE = "/api/files/download?path=%2Fwork%2Fa1%2Fgenerated%2Fa-fox-1.png&inline=1";

test("the thumbnails are the preview and the viewer is the file", async () => {
  const handle = await mount(<ImageStrip images={[PREVIEW]} fullSize={[FILE]} />);
  const thumb = handle.find(".msg-image-thumb img");
  expect(thumb?.getAttribute("src")).toBe(PREVIEW.dataUrl);

  const button = handle.find(".msg-image-thumb");
  expect(button).not.toBeNull();
  await click(button!);

  const shown = handle.find(".lightbox-img");
  expect(shown?.getAttribute("src")).toBe(FILE);
});

test("the lightbox opens the file and falls back to the preview when it fails", async () => {
  const handle = await mount(<ImageStrip images={[PREVIEW]} fullSize={[FILE]} />);
  await click(handle.find(".msg-image-thumb")!);
  expect(handle.find(".lightbox-img")?.getAttribute("src")).toBe(FILE);

  const img = handle.find(".lightbox-img")!;
  await settle(() => img.dispatchEvent(new window.Event("error")));
  expect(handle.find(".lightbox-img")?.getAttribute("src")).toBe(PREVIEW.dataUrl);
});

test("with no file to offer the viewer shows the preview it already had", async () => {
  const handle = await mount(<ImageStrip images={[PREVIEW]} fullSize={[undefined]} />);
  await click(handle.find(".msg-image-thumb")!);
  expect(handle.find(".lightbox-img")?.getAttribute("src")).toBe(PREVIEW.dataUrl);
});
