/**
 * The Settings section list, which is one list serving the desktop rail and the
 * phone's chips — so the only thing that can keep them honest is this file. Two
 * claims are worth a test here: that a section gated on several tokens appears for
 * any one of them (Channels exists when either gateway token is on, because either
 * one brings the container up), and that the remembered section survives the
 * renaming that made `telegram` into `channels`.
 */
import { afterEach, expect, test } from "bun:test";
import {
  GLOBAL_SECTIONS,
  isSectionVisible,
  readLastSection,
  visibleGroups,
} from "./settings-sections.ts";

const ALL_ON = {
  web: true,
  google: true,
  codex: true,
  claude: true,
  pi: true,
  images: true,
  telegram: true,
  slack: true,
};

const sectionIds = (features?: typeof ALL_ON) =>
  visibleGroups(features)
    .flatMap((group) => group.sections)
    .map((section) => section.id);

test("either gateway token offers the Channels section, neither does not", () => {
  expect(sectionIds(ALL_ON)).toContain("channels");
  expect(sectionIds({ ...ALL_ON, telegram: false })).toContain("channels");
  expect(sectionIds({ ...ALL_ON, slack: false })).toContain("channels");
  expect(sectionIds({ ...ALL_ON, telegram: false, slack: false })).not.toContain("channels");
  expect(isSectionVisible("channels", { ...ALL_ON, slack: false })).toBe(true);
});

test("no section is named `telegram` any more", () => {
  // The rail's cell renamed with the routes: one section, two blocks inside it.
  expect(GLOBAL_SECTIONS.map((section) => section.id)).not.toContain("telegram");
  const channels = GLOBAL_SECTIONS.find((section) => section.id === "channels");
  expect(channels?.label).toBe("Channels");
});

test("a remembered `telegram` section resumes on Channels", () => {
  const previous = globalThis.localStorage;
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
    configurable: true,
  });
  afterEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: previous,
      configurable: true,
    });
  });

  localStorage.setItem("lettuce:settings-section", "telegram");
  expect(readLastSection()).toBe("channels");
  localStorage.setItem("lettuce:settings-section", "providers");
  expect(readLastSection()).toBe("providers");
  localStorage.setItem("lettuce:settings-section", "not-a-section");
  expect(readLastSection()).toBeNull();
});
