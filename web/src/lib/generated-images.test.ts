import { describe, expect, test } from "bun:test";
import { fullSizeSources, pathsFromToolReturn } from "./generated-images.ts";

/**
 * The bridge from a preview back to the file it was drawn from reads a sentence a
 * tool wrote in another package (`bff/src/images/service.ts`), so the sentence the
 * two agree on is pinned here in the words the BFF actually produces.
 */
describe("pathsFromToolReturn", () => {
  test("the sentence the tool says yields exactly its paths", () => {
    const text =
      "Drew 2 pictures at 1024x1024. Saved to generated/a-red-fox-in-snow-1.png, generated/a-red-fox-in-snow-2.png.";
    expect(pathsFromToolReturn(text)).toEqual([
      "generated/a-red-fox-in-snow-1.png",
      "generated/a-red-fox-in-snow-2.png",
    ]);
  });

  test("one picture, one path, nothing around it", () => {
    const text = "Drew 1 picture at 512x512. Saved to generated/a-cat-1.png.";
    expect(pathsFromToolReturn(text)).toEqual(["generated/a-cat-1.png"]);
  });

  test("a path under a generated directory elsewhere still counts", () => {
    expect(pathsFromToolReturn("Saved to notes/generated/sketch-3.png.")).toEqual([
      "notes/generated/sketch-3.png",
    ]);
  });

  test("a word that merely ends in generated is not a path", () => {
    expect(pathsFromToolReturn("mygenerated/x-1.png and my-generated/y-2.png")).toEqual([]);
  });

  test("a path with no -N the tool appends is not one of its pictures", () => {
    expect(pathsFromToolReturn("Saved to generated/a-cat.png.")).toEqual([]);
  });

  test("a path named in plain prose is found the same way", () => {
    expect(
      pathsFromToolReturn("I drew nothing; the file generated/x-1.png was already there"),
    ).toEqual(["generated/x-1.png"]);
    expect(pathsFromToolReturn("")).toEqual([]);
  });
});

describe("fullSizeSources", () => {
  const resolved = (token: string) => `/work/agent-1/${token}`;

  test("the paths the BFF writes are the paths the transcript extracts", () => {
    const urls = fullSizeSources(
      "Drew 2 pictures at 1024x1024. Saved to generated/a-fox-1.png, generated/a-fox-2.png.",
      2,
      resolved,
    );
    expect(urls).toEqual([
      "/api/files/download?path=%2Fwork%2Fagent-1%2Fgenerated%2Fa-fox-1.png&inline=1",
      "/api/files/download?path=%2Fwork%2Fagent-1%2Fgenerated%2Fa-fox-2.png&inline=1",
    ]);
  });

  test("nothing is returned when paths and pictures do not line up", () => {
    // Two pictures, one sentence about one file: guessing which is which is how a
    // viewer ends up showing the wrong picture.
    expect(fullSizeSources("Saved to generated/a-fox-1.png.", 2, resolved)).toBeUndefined();
    expect(fullSizeSources("Drew 1 picture at 512x512.", 1, resolved)).toBeUndefined();
    expect(fullSizeSources(undefined, 1, resolved)).toBeUndefined();
    expect(fullSizeSources("Saved to generated/a-fox-1.png.", 0, resolved)).toBeUndefined();
  });

  test("a path we cannot resolve yet is left out until it can be", () => {
    expect(fullSizeSources("Saved to generated/a-fox-1.png.", 1, () => null)).toBeUndefined();
    // Half resolved is still an offer: the other slot simply keeps its preview.
    const urls = fullSizeSources(
      "Saved to generated/a-fox-1.png, generated/a-fox-2.png.",
      2,
      (token) => (token.endsWith("1.png") ? `/work/a1/${token}` : null),
    );
    expect(urls?.length).toBe(2);
    expect(urls?.[0]).toContain("a-fox-1.png");
    expect(urls?.[1]).toBeUndefined();
  });
});
