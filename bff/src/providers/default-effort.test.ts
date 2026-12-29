import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DefaultEffortStore } from "./default-effort.ts";

const file = () => join(mkdtempSync(join(tmpdir(), "lettuce-default-effort-")), "effort.json");

describe("DefaultEffortStore", () => {
  test("a missing or corrupt file reads as Medium", () => {
    const path = file();
    expect(new DefaultEffortStore(path, () => {}).get()).toBe("medium");
    for (const body of ["{ not json", "null", "{}", '{"effort":"max"}', '{"effort":2}']) {
      writeFileSync(path, body);
      expect(new DefaultEffortStore(path, () => {}).get()).toBe("medium");
    }
  });

  test("a saved choice survives the process", async () => {
    const path = file();
    const store = new DefaultEffortStore(path, () => {});
    store.set("model");
    store.set("none");
    await store.drain();
    expect(new DefaultEffortStore(path, () => {}).get()).toBe("none");
  });

  test("a write that fails is reported, and the choice still holds here", async () => {
    const errors: unknown[] = [];
    const blocked = file();
    writeFileSync(blocked, "{}");
    // The "directory" is a file, so nothing can be created under it.
    const store = new DefaultEffortStore(join(blocked, "effort.json"), (e) => errors.push(e));
    store.set("high");
    await store.drain();
    expect(errors.length).toBe(1);
    expect(store.get()).toBe("high");
  });
});
