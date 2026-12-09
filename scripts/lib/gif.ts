/**
 * Records a Playwright page as an animated GIF, in pure JS (no ffmpeg on the host).
 *
 * Frames are PNG screenshots, decoded with pngjs and encoded with gifenc. Two things
 * keep a UI recording small:
 * - one global palette, quantized from a sample of the frames. A UI has few colours,
 *   and a palette per frame would flicker as it shifted;
 * - each frame after the first marks every pixel that did not change as transparent,
 *   drawn over the previous frame (dispose 1). Mostly static UI then compresses to
 *   almost nothing, and only the streaming text costs bytes.
 * A frame identical to the one before is not stored: its time goes to the previous
 * frame's delay instead, so a hold costs one frame.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyPalette, GIFEncoder, quantize } from "gifenc";
import type { Page } from "playwright";
import { PNG } from "pngjs";

interface Frame {
  rgba: Uint8Array;
  width: number;
  height: number;
  /** Wall-clock ms when captured; a frame's delay is the gap to the next one. */
  at: number;
}

/** The palette slot kept for "unchanged since the previous frame". */
const TRANSPARENT = 255;

export class GifRecorder {
  private readonly frames: Frame[] = [];

  constructor(private readonly page: Page) {}

  /** Capture one frame now, unless it is pixel-identical to the last one. */
  async snap(): Promise<void> {
    const png = PNG.sync.read(await this.page.screenshot({ type: "png" }));
    const rgba = new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.length);
    const at = Date.now();
    const last = this.frames.at(-1);
    if (last && last.width === png.width && Buffer.compare(last.rgba, rgba) === 0) return;
    this.frames.push({ rgba, width: png.width, height: png.height, at });
  }

  /** Capture continuously for `ms`, as fast as screenshots allow (about 8 to 12 fps). */
  async record(ms: number): Promise<void> {
    const until = Date.now() + ms;
    while (Date.now() < until) await this.snap();
  }

  /** Capture until `done` resolves (or `maxMs` passes), then for `tailMs` more. */
  async recordWhile(done: Promise<unknown>, maxMs: number, tailMs = 0): Promise<void> {
    let finished = false;
    void done.finally(() => {
      finished = true;
    });
    const until = Date.now() + maxMs;
    while (!finished && Date.now() < until) await this.snap();
    await this.record(tailMs);
  }

  /** Show what is on screen now for `ms`: one frame, held. */
  async hold(ms: number): Promise<void> {
    await this.snap();
    await this.page.waitForTimeout(ms);
  }

  get frameCount(): number {
    return this.frames.length;
  }

  /** Write every stored frame as a PNG into `dir`, for reviewing a recording frame by frame. */
  dumpFrames(dir: string): void {
    mkdirSync(dir, { recursive: true });
    this.frames.forEach((frame, i) => {
      const png = new PNG({ width: frame.width, height: frame.height });
      png.data = Buffer.from(frame.rgba);
      writeFileSync(join(dir, `frame-${String(i).padStart(3, "0")}.png`), PNG.sync.write(png));
    });
  }

  /** Encode everything captured so far. `endHoldMs` is how long the last frame shows before the loop. */
  write(path: string, endHoldMs = 2500): number {
    const frames = this.frames;
    const first = frames[0];
    if (!first) throw new Error("no frames captured");
    const { width, height } = first;

    // Sample every frame's pixels for the palette, thinned so the quantizer sees
    // about a few million pixels, not the whole recording.
    const pixels = width * height;
    const stride = Math.max(1, Math.ceil((frames.length * pixels) / 4_000_000));
    const sample = new Uint8Array(Math.ceil((frames.length * pixels) / stride) * 4);
    let offset = 0;
    let n = 0;
    for (const frame of frames) {
      for (; offset < pixels; offset += stride) {
        sample.set(frame.rgba.subarray(offset * 4, offset * 4 + 4), n * 4);
        n += 1;
      }
      offset -= pixels;
    }
    const palette = quantize(sample.subarray(0, n * 4), TRANSPARENT, { format: "rgb565" });
    while (palette.length < TRANSPARENT) palette.push([0, 0, 0]);
    palette.push([255, 0, 255]);

    const gif = GIFEncoder();
    let previous: Uint8Array | null = null;
    frames.forEach((frame, i) => {
      if (frame.width !== width || frame.height !== height) {
        throw new Error(
          `frame ${i} is ${frame.width}x${frame.height}, expected ${width}x${height}`,
        );
      }
      const index = applyPalette(frame.rgba, palette.slice(0, TRANSPARENT), "rgb565");
      if (previous) {
        const now = new Uint32Array(frame.rgba.buffer, frame.rgba.byteOffset, pixels);
        const before = new Uint32Array(previous.buffer, previous.byteOffset, pixels);
        for (let p = 0; p < pixels; p += 1) if (now[p] === before[p]) index[p] = TRANSPARENT;
      }
      const next = frames[i + 1];
      const delay = next ? next.at - frame.at : endHoldMs;
      gif.writeFrame(index, width, height, {
        ...(i === 0 ? { palette } : {}),
        delay: Math.max(20, delay),
        transparent: i > 0,
        transparentIndex: TRANSPARENT,
        dispose: 1,
      });
      previous = frame.rgba;
    });
    gif.finish();
    const bytes = gif.bytes();
    writeFileSync(path, bytes);
    return bytes.length;
  }
}
