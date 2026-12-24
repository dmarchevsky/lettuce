/**
 * How the live turn's steps are shown: folded into the one activity line
 * (collapsed, the default), or one step per row (extended). A reading preference
 * like the timestamps — remembered per browser, nothing server-side needs it.
 * The storage key keeps the old `compact` name; the switch reads "Collapsed steps".
 */
import { defaultStorage, type MaybeStorage, readStored } from "./storage.ts";

const KEY = "lettuce:steps-compact";

export function readStepsCompact(storage: MaybeStorage = defaultStorage()): boolean {
  try {
    return readStored(storage, KEY) !== "off";
  } catch {
    return true;
  }
}

export function writeStepsCompact(
  compact: boolean,
  storage: MaybeStorage = defaultStorage(),
): void {
  try {
    storage?.setItem(KEY, compact ? "on" : "off");
  } catch {
    // No memory is fine — the toggle still works for this page.
  }
}
