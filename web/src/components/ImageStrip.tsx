import { useState } from "react";
import type { TranscriptImage } from "../lib/messages.ts";
import { ImageLightbox } from "./ImageLightbox.tsx";

/**
 * The thumbnails one message or tool result carries, and their full-size preview.
 *
 * One component because three rows show pictures — a message you attached them
 * to, a tool return that drew them, and a backgrounded tool's result card — and
 * the thing a person comes to a picture for is the same in all three: tap it and
 * it fills the screen. A data: URL cannot be opened in a tab (browsers refuse a
 * top-level `data:` from a click), so the preview lives here.
 *
 * What arrives is a preview, not the picture: a transcript that carried whole
 * PNGs could not be opened at all (LET-29). `fullSize` is the caller's
 * index-aligned offer of the file the preview was made from — the viewer prefers
 * it and falls back to the preview the moment it refuses to load, since a
 * preview we can show beats a broken frame for a file the agent may have renamed.
 * Thumbnails always use the preview: they are 84 px, and fetching a megabyte to
 * fill them is the thing this change exists to stop.
 */
export function ImageStrip({
  images,
  fullSize,
}: {
  images: TranscriptImage[];
  /** The full file behind each preview, or undefined where there is no better source. */
  fullSize?: (string | undefined)[];
}) {
  const [zoom, setZoom] = useState<number | null>(null);
  // Which full-size sources already failed, so the next paint of that frame is the
  // preview. A set of indexes rather than one flag: the full-size source of one
  // dead file should not downgrade the picture next to it.
  const [broken, setBroken] = useState<Set<number>>(() => new Set());
  const sourceFor = (index: number): string => {
    const full = fullSize?.[index];
    return full && !broken.has(index) ? full : (images[index]?.dataUrl ?? "");
  };
  return (
    <>
      <div className="msg-images">
        {images.map((image, index) => (
          // The thumbnails of one row are fixed once it is rendered, and the
          // index is also what `setZoom` shows — they are one array, so the
          // position is the only identity they have. (No `biome-ignore` here:
          // the formatter keeps `key` off the element's own line, and a
          // suppression comment has to sit directly above what it excuses.)
          <button
            key={index}
            type="button"
            className="msg-image-thumb"
            onClick={() => setZoom(index)}
            aria-label={`View image ${index + 1} full size`}
          >
            {/* The button's aria-label is the accessible name; the image itself
                is decorative beside it. */}
            <img src={image.dataUrl} alt="" loading="lazy" />
          </button>
        ))}
      </div>
      {zoom !== null && images[zoom] ? (
        <ImageLightbox
          src={sourceFor(zoom)}
          alt={`Image ${zoom + 1}`}
          onClose={() => setZoom(null)}
          onError={() => {
            // Only worth recording while that frame is still asking for the file.
            if (!fullSize?.[zoom]) return;
            setBroken((seen) => (seen.has(zoom) ? seen : new Set([...seen, zoom])));
          }}
        />
      ) : null}
    </>
  );
}
