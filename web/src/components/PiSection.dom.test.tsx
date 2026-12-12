/**
 * What Remote Pi reports, and where it says it: the host's answer is the section's
 * status line above the groups (the amber failure line keeps its own repair verb),
 * and the form underneath is three named groups — Worker, Host, Trust — rather than
 * one headless column of eight fields.
 *
 * The fake `fetch` is the whole seam: `/api/pi/settings` answers the record and the
 * last word about the host, `/api/pi/check` and `/api/pi/generate-key` answer a press.
 */
import { afterEach, expect, test } from "bun:test";
import type { PiCheck, PiSettings } from "../lib/pi.ts";
import { click, mount, settle } from "../test/harness.tsx";
import { PiSection } from "./PiSection.tsx";
import { ToastLayer } from "./Toast.tsx";

interface Fixture {
  handle: Awaited<ReturnType<typeof mount>>;
  field(label: string): HTMLElement;
  enableToggle(): HTMLElement;
  button(text: string): HTMLButtonElement | null;
  /** Which group's title a control sits under ("" when it is not inside a group). */
  groupOf(el: HTMLElement): string;
  /** The first `.pane-status`, or null. */
  statusLine(): HTMLElement | null;
}

function stored(over: Partial<PiSettings> = {}): PiSettings {
  return {
    enabled: true,
    host: "pi.example.com",
    port: 22,
    user: "worker",
    publicKey: null,
    keySource: "generated",
    pathPrepend: "/opt/pi/bin",
    command: "pi",
    workdir: "/home/worker/pi",
    model: null,
    hasKey: false,
    ...over,
  };
}

/** A check is about a target: the same target the form says, so it is not stale. */
function check(over: Partial<PiCheck> = {}): PiCheck {
  return {
    target: "worker@pi.example.com:22",
    state: "ready",
    ok: true,
    detail: "pi 1.2.3",
    at: new Date().toISOString(),
    piVersion: "1.2.3",
    pinnedFingerprint: null,
    ...over,
  };
}

async function setup(options: { check?: PiCheck | null } = {}): Promise<Fixture> {
  const settings = stored();
  const lastCheck = options.check === undefined ? check() : options.check;

  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { method?: string }) => {
    if ((init?.method ?? "GET") === "POST") {
      return Response.json({
        settings: { ...settings, publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5 test" },
        check: lastCheck,
      });
    }
    return Response.json({ settings, check: lastCheck, agents: [] });
  }) as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previousFetch;
  });

  const handle = await mount(
    <>
      <PiSection />
      <ToastLayer />
    </>,
  );
  await settle();

  return {
    handle,
    field: (label) =>
      handle.all("label.field").find((el) => (el.textContent ?? "").startsWith(label)) ??
      (() => {
        throw new Error(`no field labelled ${label}`);
      })(),
    enableToggle: () =>
      handle
        .all("button.menu-row")
        .find((el) => (el.textContent ?? "").includes("Allow Remote Pi")) ??
      (() => {
        throw new Error("no enable toggle");
      })(),
    button: (text) => handle.button(text),
    groupOf: (el) =>
      (el.closest(".pane-section")?.querySelector(".pane-section-title")?.textContent ?? "").trim(),
    statusLine: () => handle.find(".pane-status"),
  };
}

test("the check's answer is the status line", async () => {
  const f = await setup();

  // The grammar first: three groups, and the eight fields are in the one named
  // for what they are about (the ssh explanation is Trust's own prose now).
  expect(f.handle.all(".pane-section-title").map((el) => (el.textContent ?? "").trim())).toEqual([
    "Worker",
    "Host",
    "Trust",
  ]);
  expect(f.groupOf(f.enableToggle())).toBe("Worker");
  expect(f.groupOf(f.field("Workdir"))).toBe("Host");
  expect(f.groupOf(f.field("Deploy key"))).toBe("Trust");
  expect(f.handle.all(".section-note").length).toBe(0);
  expect(
    f.handle.all(".pane-section").at(-1)?.querySelector(".section-copy")?.textContent,
  ).toContain("Checking runs a real ssh");

  const firstGroup = () => f.handle.find(".pane-section") as HTMLElement;
  // Document order is the claim here, so it is what the assertion reads: the
  // report lines come first, then the groups they sit above.
  const flow = () => f.handle.all(".pane-status, .pi-status, .pane-section");
  const aboveGroups = (el: HTMLElement) => flow().indexOf(el) < flow().indexOf(firstGroup());

  // The host's answer is a status line, and it sits above the groups rather than
  // buried under the field it is about.
  const answer = f.handle.find('[role="status"]');
  expect(answer?.textContent).toContain("Ready");
  expect(answer?.textContent).toContain("worker@pi.example.com:22");
  expect(answer ? aboveGroups(answer) : null).toBe(true);

  // And what the section itself reports — here the key pair it just made — is the
  // tinted status line, not a stray paragraph inside a group.
  await click(f.button("Generate key pair") as HTMLButtonElement);
  const report = f.statusLine();
  expect(report?.textContent).toContain("Generated a fresh key pair");
  expect(report ? aboveGroups(report) : null).toBe(true);

  f.handle.unmount();

  // A failed check, by contrast, is still amber and still carries the verb that
  // fixes it: the report line is for what the section has to say, not for ssh.
  const bad = await setup({
    check: check({
      state: "unreachable",
      ok: false,
      detail: "ssh: connect to host port 22",
      piVersion: null,
    }),
  });
  expect(bad.handle.find("p.warning")?.textContent).toContain("ssh: connect to host port 22");
  expect(bad.handle.byText("Try again")).not.toBeNull();
  expect(bad.statusLine()).toBeNull();
  bad.handle.unmount();
});
