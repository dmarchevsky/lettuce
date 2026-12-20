/**
 * The dated-tag ranking that `bun run check-pin-upstream` reports SearXNG through.
 *
 * The case that bit (r110): two builds published on the same day, one with a purely
 * numeric commit-sha suffix. The old comparator ranked by that number, so the pin
 * watch called the current pin "behind" a build *older* than itself and would have
 * filed a flow to move back. These fixtures are a recorded `searxng/searxng` Docker
 * Hub answer (2026-12-20), trimmed to the deciding rows — the test needs no network.
 */
import { expect, test } from "bun:test";
import { compare, isBehind, isDatedTag, rankDockerTags } from "../scripts/lib/pin-rank.ts";

const ms = (iso: string) => Date.parse(iso);

test("a dated tag is a calendar date with an optional build suffix", () => {
  expect(isDatedTag("2026.12.6-410179429")).toBe(true);
  expect(isDatedTag("2026-12-06")).toBe(true);
  expect(isDatedTag("0.34.105")).toBe(false);
  expect(isDatedTag("latest")).toBe(false);
});

test("same-day builds rank by last_updated, not by the number in the sha suffix", () => {
  // The trap: `410179429` parses as a number and `a1b2c3d4e` does not, so the old
  // numeric-suffix order put the morning build first. `last_updated` says otherwise.
  const sameDay = [
    { name: "2026.12.6-410179429", lastUpdated: ms("2026-12-06T09:12:44Z") },
    { name: "2026.12.6-a1b2c3d4e", lastUpdated: ms("2026-12-06T18:02:11Z") },
  ];
  expect(rankDockerTags(sameDay)).toEqual(["2026.12.6-a1b2c3d4e", "2026.12.6-410179429"]);
});

test("a dated image ranks by publish time across days, in any input order", () => {
  // The recorded searxng/searxng rows, deliberately given oldest-first: the strategy
  // comes from the tag set, not from the order Docker Hub happened to answer in.
  const tags = [
    { name: "2026.12.12-24d2ed53d", lastUpdated: ms("2026-12-12T12:37:09Z") },
    { name: "2026.12.18-d370bd309", lastUpdated: ms("2026-12-18T18:24:33Z") },
    { name: "2026.12.19-5dededd83", lastUpdated: ms("2026-12-19T15:38:19Z") },
    { name: "2026.12.19-d32e8c0b9", lastUpdated: ms("2026-12-19T15:41:36Z") },
    { name: "latest", lastUpdated: ms("2026-12-19T15:41:38Z") },
  ];
  expect(rankDockerTags(tags)[0]).toBe("2026.12.19-d32e8c0b9");
  expect(rankDockerTags(tags)).toContain("2026.12.18-d370bd309");
  expect(rankDockerTags(tags)).not.toContain("latest");
});

test("a versioned image ranks by version, not publish order", () => {
  // A backport rebuild gives an older version a newer `last_updated`; version order
  // must still win, or the checker points a sync at a stale number.
  const tags = [
    { name: "0.34.105", lastUpdated: ms("2026-12-10T00:00:00Z") },
    { name: "0.34.102", lastUpdated: ms("2026-12-18T00:00:00Z") },
  ];
  expect(rankDockerTags(tags)).toEqual(["0.34.105", "0.34.102"]);
});

test("behind-ness for dated tags compares the date, not the sha suffix", () => {
  expect(isBehind("2026.12.6-410179429", "2026.12.19-d32e8c0b9")).toBe(true);
  // Same day, different build: current. The pin watch files flows for a newer date,
  // not for a newer sha on the date it already runs.
  expect(isBehind("2026.12.19-5dededd83", "2026.12.19-d32e8c0b9")).toBe(false);
  expect(isBehind("2026.12.19-d32e8c0b9", "2026.12.6-410179429")).toBe(false);
});

test("behind-ness for versioned tags is the old comparison", () => {
  expect(isBehind("0.34.102", "0.34.105")).toBe(true);
  expect(isBehind("0.34.105", "0.34.105")).toBe(false);
  expect(isBehind("0.34.105", "0.34.99")).toBe(false);
});

test("compare still orders versions", () => {
  expect(compare("0.34.105", "0.34.99")).toBeGreaterThan(0);
  expect(compare("v1.2.3", "1.2.3")).toBe(0);
});
