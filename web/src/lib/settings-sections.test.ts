/**
 * The Settings section list, which is one list serving the desktop rail and the
 * phone's chips — so the only thing that can keep them honest is this file. Two
 * claims are worth a test here: that each channel section rides on its own token
 * alone — a channel with no token has nothing to configure, so its section is not
 * offered at all — and that a remembered section name no longer in the list is
 * dropped rather than resumed.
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

test("each channel section rides on its own token alone", () => {
  expect(sectionIds(ALL_ON)).toContain("telegram");
  expect(sectionIds(ALL_ON)).toContain("slack");
  // One token off is that channel's section gone, not a section with a hole in it.
  expect(sectionIds({ ...ALL_ON, telegram: false })).not.toContain("telegram");
  expect(sectionIds({ ...ALL_ON, telegram: false })).toContain("slack");
  expect(sectionIds({ ...ALL_ON, slack: false })).toContain("telegram");
  expect(sectionIds({ ...ALL_ON, slack: false })).not.toContain("slack");
  expect(isSectionVisible("telegram", { ...ALL_ON, slack: false })).toBe(true);
  expect(isSectionVisible("slack", { ...ALL_ON, telegram: false })).toBe(true);
  expect(sectionIds({ ...ALL_ON, telegram: false, slack: false })).not.toContain("telegram");
  expect(sectionIds({ ...ALL_ON, telegram: false, slack: false })).not.toContain("slack");
});

test("the two channel sections sit side by side and are named for the rail", () => {
  const ids = GLOBAL_SECTIONS.map((section) => section.id);
  // The one merged `channels` section this flow first shipped is gone: no id, no label.
  expect(ids).not.toContain("channels");
  expect(ids.indexOf("telegram") + 1).toBe(ids.indexOf("slack"));
  expect(GLOBAL_SECTIONS.find((section) => section.id === "telegram")).toMatchObject({
    label: "Telegram",
    short: "Telegram",
  });
  expect(GLOBAL_SECTIONS.find((section) => section.id === "slack")).toMatchObject({
    label: "Slack",
    short: "Slack",
  });
});

test("a remembered section that is no longer offered is not resumed", () => {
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

  localStorage.setItem("lettuce:settings-section", "providers");
  expect(readLastSection()).toBe("providers");
  // A name no section answers to — `channels` was one on a branch that never shipped —
  // opens Settings on nothing rather than on a section the rail does not have.
  localStorage.setItem("lettuce:settings-section", "channels");
  expect(readLastSection()).toBeNull();
  localStorage.setItem("lettuce:settings-section", "not-a-section");
  expect(readLastSection()).toBeNull();
});
