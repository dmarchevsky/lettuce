/**
 * The Settings section list, which is one list serving the desktop rail and the
 * phone's chips — so the only thing that can keep them honest is this file. Two
 * claims are worth a test here: that each channel section rides on its own token
 * alone — a channel with no token has nothing to configure, so its section is not
 * offered at all — that the two channels share the rail's `Channels` header without
 * sharing a gate, and that a remembered section name no longer in the list is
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
  whatsapp: true,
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
  expect(sectionIds({ ...ALL_ON, whatsapp: false })).not.toContain("whatsapp");
  expect(sectionIds({ ...ALL_ON, whatsapp: false })).toContain("slack");
  expect(isSectionVisible("telegram", { ...ALL_ON, slack: false })).toBe(true);
  expect(isSectionVisible("slack", { ...ALL_ON, telegram: false })).toBe(true);
  expect(isSectionVisible("whatsapp", { ...ALL_ON, telegram: false })).toBe(true);
  expect(sectionIds({ ...ALL_ON, telegram: false, slack: false, whatsapp: false })).not.toContain(
    "telegram",
  );
  expect(sectionIds({ ...ALL_ON, telegram: false, slack: false, whatsapp: false })).not.toContain(
    "slack",
  );
});

test("every channel section shares the Channels group, and a group with no offered row is dropped", () => {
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
  expect(GLOBAL_SECTIONS.find((section) => section.id === "whatsapp")).toMatchObject({
    label: "WhatsApp",
    short: "WhatsApp",
  });

  const idsIn = (label: string, features?: typeof ALL_ON) =>
    visibleGroups(features)
      .find((group) => group.label === label)
      ?.sections.map((section) => section.id);
  // Where the operator asked for the header, and what it holds with both tokens on.
  expect(visibleGroups(ALL_ON).map((group) => group.label)).toEqual([
    "Core",
    "Tools",
    "Channels",
    "Access",
    "App",
  ]);
  expect(idsIn("Channels", ALL_ON)).toEqual(["telegram", "slack", "whatsapp"]);
  // The header is a heading, not a gate: one channel on leaves it standing over the row
  // its own token offers, and none on leaves no header at all — never a heading over
  // an empty gap.
  expect(idsIn("Channels", { ...ALL_ON, slack: false })).toEqual(["telegram", "whatsapp"]);
  expect(idsIn("Channels", { ...ALL_ON, telegram: false })).toEqual(["slack", "whatsapp"]);
  expect(idsIn("Channels", { ...ALL_ON, whatsapp: false })).toEqual(["telegram", "slack"]);
  expect(
    visibleGroups({ ...ALL_ON, telegram: false, slack: false, whatsapp: false }).map(
      (g) => g.label,
    ),
  ).not.toContain("Channels");
  // The phone's chips are the same flat list, so the group order is their order too.
  expect(ids.indexOf("skills") + 1).toBe(ids.indexOf("telegram"));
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
