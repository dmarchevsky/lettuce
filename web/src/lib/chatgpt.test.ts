import { describe, expect, test } from "bun:test";
import { planLabel, type UsageWindow, usageLine } from "./chatgpt.ts";

const now = new Date(2026, 11, 30, 10, 0);
const window = (over: Partial<UsageWindow> = {}): UsageWindow => ({
  label: "5h",
  usedPercent: 12.4,
  windowDurationMins: 300,
  resetsAt: null,
  ...over,
});
const at = (date: Date) => date.getTime() / 1000;
const time = (date: Date) => date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

describe("usageLine", () => {
  test("names the limit by its length, and falls back to ChatGPT's own label", () => {
    expect(usageLine(window(), now)).toBe("5-hour limit: 12% used");
    expect(usageLine(window({ windowDurationMins: 10_080 }), now)).toBe("7-day limit: 12% used");
    expect(usageLine(window({ windowDurationMins: null, label: "Codex" }), now)).toBe(
      "Codex: 12% used",
    );
  });

  test("a reset today is a time, and on another day carries the weekday", () => {
    const today = new Date(2026, 11, 30, 14, 32);
    const later = new Date(2027, 0, 4, 9, 0);
    expect(usageLine(window({ resetsAt: at(today) }), now)).toBe(
      `5-hour limit: 12% used, resets ${time(today)}`,
    );
    expect(usageLine(window({ resetsAt: at(later) }), now)).toBe(
      `5-hour limit: 12% used, resets ${later.toLocaleDateString([], { weekday: "short" })} ${time(later)}`,
    );
  });

  test("an unknown share is said, not shown as zero", () => {
    expect(usageLine(window({ usedPercent: null }), now)).toBe("5-hour limit: usage unknown");
  });
});

test("the plan's name is capitalised, and absent when ChatGPT did not say", () => {
  expect(planLabel("plus")).toBe("Plus");
  expect(planLabel(null)).toBeNull();
});
