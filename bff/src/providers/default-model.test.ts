import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DefaultModelStore } from "./default-model.ts";

function file(): string {
  return join(mkdtempSync(join(tmpdir(), "lettuce-default-model-")), "default-model.json");
}

describe("DefaultModelStore", () => {
  test("a set handle survives the process", async () => {
    const path = file();
    const store = new DefaultModelStore(path, () => {});
    expect(store.get()).toBeNull();
    expect(store.set("llama/gemma")).toBe(true);
    expect(store.set("llama/gemma")).toBe(false);
    await store.drain();

    expect(new DefaultModelStore(path, () => {}).get()).toBe("llama/gemma");
  });

  test("clearing it writes nothing back as a handle", async () => {
    const path = file();
    const store = new DefaultModelStore(path, () => {});
    store.set("llama/gemma");
    expect(store.set(null)).toBe(true);
    await store.drain();

    const reread = new DefaultModelStore(path, () => {});
    expect(reread.get()).toBeNull();
    // And clearing twice is not a change worth writing.
    expect(store.set(null)).toBe(false);
  });

  test("a corrupt or shapeless file is no default, not a crash", () => {
    const path = file();
    writeFileSync(path, "{ this is not json");
    expect(new DefaultModelStore(path, () => {}).get()).toBeNull();

    const other = file();
    writeFileSync(other, JSON.stringify({ handle: "no-slash" }));
    expect(new DefaultModelStore(other, () => {}).get()).toBeNull();
  });
});
