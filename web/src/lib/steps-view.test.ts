import { describe, expect, test } from "bun:test";
import { readStepsCompact, writeStepsCompact } from "./steps-view.ts";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

describe("steps fold preference", () => {
  test("compact by default, and remembers extended", () => {
    const storage = memoryStorage();
    expect(readStepsCompact(storage)).toBe(true);
    writeStepsCompact(false, storage);
    expect(readStepsCompact(storage)).toBe(false);
    writeStepsCompact(true, storage);
    expect(readStepsCompact(storage)).toBe(true);
  });

  test("no storage, or storage that throws, means compact", () => {
    expect(readStepsCompact(null)).toBe(true);
    const throwing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readStepsCompact(throwing)).toBe(true);
    expect(() => writeStepsCompact(false, throwing)).not.toThrow();
  });
});
