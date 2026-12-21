/**
 * The local secrets gate (r88) must fire on the shape CI's gitleaks fires on —
 * a high-entropy fake next to a credential name — and stay silent on the
 * low-entropy fakes and committed allowlisted values the repo already uses.
 * The whole-file plant-and-restore proof ran by hand at implementation; this
 * pins the unit rules of `scanFixture`.
 */
import { expect, test } from "bun:test";
import { scanFixture } from "../scripts/check-secrets.ts";

const ALLOW = ["a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p67"];
const hits = (line: string) => scanFixture("a.test.ts", line, ALLOW);

test("a high-entropy token next to its key name is flagged", () => {
  expect(hits('const cfg = { CF_TUNNEL_TOKEN: "aX9kQ2mLpR7vN4bYdZ8w" };')).toHaveLength(1); // check-secrets: allow
});

test("the repo's own low-entropy fakes pass", () => {
  expect(hits('const cfg = { CF_TUNNEL_TOKEN: "tok123456789" };')).toHaveLength(0);
  expect(hits('secret: "config-tests-session-secret-0123456789"')).toHaveLength(0);
  expect(hits('token: "xapp-1-A07QK9-throwaway-app-token"')).toHaveLength(0);
});

test("an allowlisted .gitleaks.toml value passes even truncated", () => {
  expect(hits('sessionSecret("a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p67")')).toHaveLength(0);
  expect(hits('sessionSecret("a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6")')).toHaveLength(0);
});

test("an explicit allow comment exempts the line", () => {
  expect(hits('const k = "aX9kQ2mLpR7vN4bYdZ8w"; // check-secrets: allow')).toHaveLength(0); // check-secrets: allow
});

test("an allowlisted fake elsewhere on the line cannot hide a fresh one", () => {
  // Review should-fix: the old line-scoped exemption returned zero for a
  // high-entropy secret sitting next to the allowlisted fake.
  const line =
    'const cfg = { sessionSecret: "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6", api_token: "sk_live_Qw8zX2mLpR7vN4bYdZ8wKg" };'; // check-secrets: allow — this line IS the fixture the test feeds scanFixture
  expect(hits(line)).toHaveLength(1);
});

test("a high-entropy string with no credential name in the line passes", () => {
  expect(hits('const slug = "Zk9XqWpLmTrYvBnHcSdF.jpg";')).toHaveLength(0);
});
