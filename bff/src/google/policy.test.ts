import { describe, expect, test } from "bun:test";
import {
  coveredPermissions,
  IDENTITY_SCOPES,
  NO_PERMISSIONS,
  narrows,
  permissionArgs,
  scopesForLevel,
  scopesForPermissions,
} from "./policy.ts";

const G = "https://www.googleapis.com/auth/";

describe("scopes", () => {
  test("levels are cumulative", () => {
    expect(scopesForLevel("gmail", "readonly")).toEqual([`${G}gmail.readonly`]);
    expect(scopesForLevel("gmail", "drafts")).toEqual([
      `${G}gmail.readonly`,
      `${G}gmail.labels`,
      `${G}gmail.modify`,
      `${G}gmail.compose`,
    ]);
    expect(scopesForLevel("gmail", null)).toEqual([]);
  });

  test("read-only Gmail never asks for a sending scope", () => {
    const scopes = scopesForPermissions({
      gmail: "readonly",
      calendar: "full",
      tasks: "manage",
      contacts: null,
    });
    expect(scopes).not.toContain(`${G}gmail.send`);
    expect(scopes).not.toContain(`${G}gmail.compose`);
    expect(scopes).not.toContain(`${G}gmail.modify`);
    expect(scopes).toContain(`${G}tasks`);
    expect(scopes).toContain(`${G}calendar.events`);
    for (const scope of IDENTITY_SCOPES) expect(scopes).toContain(scope);
  });

  test("tasks manage and full need the same scope", () => {
    expect(scopesForLevel("tasks", "manage")).toEqual(scopesForLevel("tasks", "full"));
  });

  test("contacts full adds the write scope to the read scope", () => {
    expect(scopesForLevel("contacts", "readonly")).toEqual([`${G}contacts.readonly`]);
    expect(scopesForLevel("contacts", "full")).toEqual([`${G}contacts.readonly`, `${G}contacts`]);
  });
});

// The mirror of workspace-mcp 2.9.0's own `SERVICE_PERMISSION_LEVELS`
// (`auth/permissions.py`), pinned level by level so a bump cannot drift it in
// silence. gmail, calendar and tasks are upstream's rows verbatim; the contacts
// `readonly` row is the one deliberate difference — upstream adds
// `contacts.other.readonly` there from 2.7.0 and we do not ask for it, for the
// reason written on `PERMISSION_LEVELS`.
test("the level table is workspace-mcp 2.9.0's for the four services", () => {
  expect(scopesForLevel("gmail", "readonly")).toEqual([`${G}gmail.readonly`]);
  expect(scopesForLevel("gmail", "organize")).toEqual([
    `${G}gmail.readonly`,
    `${G}gmail.labels`,
    `${G}gmail.modify`,
  ]);
  expect(scopesForLevel("gmail", "drafts")).toEqual([
    `${G}gmail.readonly`,
    `${G}gmail.labels`,
    `${G}gmail.modify`,
    `${G}gmail.compose`,
  ]);
  expect(scopesForLevel("gmail", "send")).toEqual([
    `${G}gmail.readonly`,
    `${G}gmail.labels`,
    `${G}gmail.modify`,
    `${G}gmail.compose`,
    `${G}gmail.send`,
  ]);
  expect(scopesForLevel("gmail", "full")).toEqual([
    `${G}gmail.readonly`,
    `${G}gmail.labels`,
    `${G}gmail.modify`,
    `${G}gmail.compose`,
    `${G}gmail.send`,
    `${G}gmail.settings.basic`,
  ]);
  expect(scopesForLevel("calendar", "readonly")).toEqual([`${G}calendar.readonly`]);
  expect(scopesForLevel("calendar", "full")).toEqual([
    `${G}calendar.readonly`,
    `${G}calendar`,
    `${G}calendar.events`,
  ]);
  expect(scopesForLevel("tasks", "readonly")).toEqual([`${G}tasks.readonly`]);
  expect(scopesForLevel("tasks", "manage")).toEqual([`${G}tasks.readonly`, `${G}tasks`]);
  expect(scopesForLevel("tasks", "full")).toEqual([`${G}tasks.readonly`, `${G}tasks`]);
  expect(scopesForLevel("contacts", "readonly")).toEqual([`${G}contacts.readonly`]);
  expect(scopesForLevel("contacts", "full")).toEqual([`${G}contacts.readonly`, `${G}contacts`]);
  expect(
    scopesForPermissions({ gmail: null, calendar: null, tasks: null, contacts: "readonly" }),
  ).not.toContain(`${G}contacts.other.readonly`);
});

describe("coveredPermissions", () => {
  const wanted = { gmail: "send", calendar: "full", tasks: "full", contacts: null } as const;

  test("everything granted runs at the wanted levels", () => {
    expect(coveredPermissions(wanted, scopesForPermissions(wanted))).toEqual(wanted);
  });

  test("a scope unticked on the consent screen lowers that service only", () => {
    const granted = scopesForPermissions(wanted).filter((scope) => scope !== `${G}gmail.send`);
    expect(coveredPermissions(wanted, granted)).toEqual({ ...wanted, gmail: "drafts" });
  });

  test("never goes above what is wanted, even if the token allows it", () => {
    const granted = scopesForPermissions(wanted);
    expect(coveredPermissions({ ...NO_PERMISSIONS, gmail: "readonly" }, granted)).toEqual({
      ...NO_PERMISSIONS,
      gmail: "readonly",
    });
  });
});

test("narrows", () => {
  const current = { gmail: "send", calendar: null, tasks: "manage", contacts: "full" } as const;
  expect(narrows(current, { ...current, gmail: "readonly" })).toBe(true);
  expect(narrows(current, { ...current, tasks: null })).toBe(true);
  expect(narrows(current, { ...current, calendar: "full" })).toBe(false);
  expect(narrows(current, { ...current, contacts: "readonly" })).toBe(true);
});

test("permissionArgs lists enabled services only", () => {
  expect(
    permissionArgs({ gmail: "readonly", calendar: null, tasks: "manage", contacts: null }),
  ).toEqual(["gmail:readonly", "tasks:manage"]);
  expect(
    permissionArgs({ gmail: "readonly", calendar: null, tasks: "manage", contacts: "full" }),
  ).toEqual(["gmail:readonly", "tasks:manage", "contacts:full"]);
});
