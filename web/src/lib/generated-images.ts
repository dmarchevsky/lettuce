import { downloadUrl } from "./download.ts";

/**
 * Getting from the preview a transcript carries to the file it was drawn from.
 *
 * The picture in the history is a preview (see `bff/src/images/preview.ts`) —
 * small enough that a phone can load a whole conversation, too small to look at
 * up close. The full one is still on disk where the tool wrote it, and the tool's
 * own answer names it, sentence by sentence:
 *
 * ```text
 * Drew 2 pictures at 1024x1024. Saved to generated/a-red-fox-in-snow-1.png,
 * generated/a-red-fox-in-snow-2.png.
 * ```
 *
 * The sentence is what we have. `tool_return_message` carries a plain string and
 * the `GenerateImageMetadata` the BFF builds for it is dropped upstream on the way
 * to the browser (upstream re-serialises the content array and keeps only text
 * parts), so there is no structured path to read — and inventing a side channel
 * for one filename is worse than reading the one the tool already says out loud.
 *
 * Which means the grammar is a contract across packages: change the sentence in
 * `bff/src/images/service.ts` and this stops matching, and the strip quietly
 * keeps showing previews. `bff/src/images/images.test.ts` pins the sentence for
 * exactly that reason.
 */

/**
 * One path per picture, and nothing the text says around it: no `Drew`, no comma,
 * no trailing period. Anchored on a separator segment so a token is a directory
 * path only when it really names one (`mygenerated/x.png` is not a match), and the
 * `-N` the tool appends is required — that is what makes one match per picture. The
 * tail refuses only what would lengthen the name: the tool's own sentence ends the
 * path with a full stop, and a `.` already belongs to the extension.
 */
const GENERATED_PATH =
  /(?:^|[^\w./-])((?:[\w.-]+\/)*generated\/[A-Za-z0-9][A-Za-z0-9._-]*-\d+\.(?:png|jpe?g|webp|gif))(?![\w-])/g;

/** Every `generated/…-N.png` a tool's answer names, in the order it names them. */
export function pathsFromToolReturn(text: string): string[] {
  GENERATED_PATH.lastIndex = 0;
  const out: string[] = [];
  let match = GENERATED_PATH.exec(text);
  while (match !== null) {
    const path = match[1];
    if (path) out.push(path);
    match = GENERATED_PATH.exec(text);
  }
  return out;
}

/** Relative token → absolute path, from `useFileLinks`. Null when not (yet) known. */
export type ResolveFile = (token: string) => string | null;

/**
 * The full-size source for each preview in a strip, index-aligned, or `undefined`
 * when there is nothing better to offer.
 *
 * Anything other than exactly one named path per picture is treated as no answer:
 * a half-typed stream, a re-run that returned three pictures into an older
 * sentence, a file the agent renamed — in all of those the preview is the truth
 * we have, and guessing which of two paths belongs to which picture is how a
 * viewer ends up showing someone the wrong image.
 *
 * Paths are resolved through the same cache everything else in a transcript uses,
 * so a path we have not looked up yet means `undefined` now and a real URL after
 * the lookup lands — the row re-renders, the strip gets its full size.
 */
export function fullSizeSources(
  text: string | undefined,
  count: number,
  resolve: ResolveFile,
): (string | undefined)[] | undefined {
  if (!text || count === 0) return undefined;
  const paths = pathsFromToolReturn(text);
  if (paths.length !== count) return undefined;
  const urls = paths.map((path) => {
    const absolute = resolve(path);
    return absolute ? downloadUrl(absolute, { inline: true }) : undefined;
  });
  return urls.some((url) => url !== undefined) ? urls : undefined;
}
