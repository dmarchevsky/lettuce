/**
 * The Claude section's dirty rule, which is deliberately *not* "every field on the screen":
 * the section shows one auth mode at a time and its save sends only that mode's fields, so a
 * value typed in the other mode and then hidden must neither be sent nor asked about. That
 * asymmetry is the whole reason this has a mount test — the rule lives in what the footer offers.
 */
import { afterEach, expect, test } from "bun:test";
import type { ClaudeSettings } from "../lib/claude.ts";
import { click, mount, pick, settle, type } from "../test/harness.tsx";
import { ClaudeSection } from "./ClaudeSection.tsx";
import { ToastLayer } from "./Toast.tsx";

interface Fixture {
  handle: Awaited<ReturnType<typeof mount>>;
  puts: unknown[];
  field(label: string): HTMLElement;
  enableToggle(): HTMLElement;
  modeSelect(): HTMLSelectElement;
  save(): HTMLButtonElement | null;
  marker(): string;
}

function stored(over: Partial<ClaudeSettings> = {}): ClaudeSettings {
  return {
    enabled: true,
    mode: "endpoint",
    baseUrl: "http://192.0.2.5:4000",
    model: "claude-sonnet",
    subscriptionModel: "",
    hasAuthToken: false,
    hasOauthToken: false,
    ...over,
  };
}

async function setup(options: { settings?: ClaudeSettings } = {}): Promise<Fixture> {
  const settings = options.settings ?? stored();
  const puts: unknown[] = [];

  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { method?: string; body?: string }) => {
    if ((init?.method ?? "GET") === "PUT") {
      puts.push(JSON.parse(String(init?.body)));
      return Response.json({ settings });
    }
    return Response.json({ settings });
  }) as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previousFetch;
  });

  const handle = await mount(
    <>
      <ClaudeSection />
      <ToastLayer />
    </>,
  );
  await settle();

  const field = (label: string) =>
    handle.all("label.field").find((el) => (el.textContent ?? "").startsWith(label)) ??
    (() => {
      throw new Error(`no field labelled ${label}`);
    })();

  return {
    handle,
    puts,
    field,
    enableToggle: () =>
      handle
        .all("button.menu-row")
        .find((el) => (el.textContent ?? "").includes("Allow Claude Code workers")) ??
      (() => {
        throw new Error("no enable toggle");
      })(),
    modeSelect: () => field("Sign in with").querySelector("select") as HTMLSelectElement,
    save: () => handle.button("Save"),
    marker: () => handle.byText("Unsaved changes")?.textContent?.trim() ?? "",
  };
}

test("the save row follows the auth mode whose fields the save actually sends", async () => {
  const f = await setup();

  // Endpoint mode is what is stored, so the endpoint fields are shown and nothing is dirty.
  expect(f.save()).toBeNull();

  // Picking the other mode is itself a change to the record: Save, with the marker.
  await pick(f.modeSelect(), "subscription");
  expect(f.save()).not.toBeNull();
  expect(f.marker()).toBe("Unsaved changes");

  // Typing the subscription model keeps it dirty — that field is now the visible one.
  await type(f.field("Model").querySelector("input") as HTMLInputElement, "sonnet");
  expect(f.save()).not.toBeNull();

  // Switching back hides that field again, and its save drops it — so the draft is clean again
  // and the section must not offer to save a value it would not send.
  await pick(f.modeSelect(), "endpoint");
  expect(f.save()).toBeNull();
  expect(f.marker()).toBe("");

  // The enable switch is part of the record like every other field.
  await click(f.enableToggle());
  expect(f.save()).not.toBeNull();
  expect(f.puts.length).toBe(0);
  f.handle.unmount();
});

test("the fields sit under the three group titles", async () => {
  const f = await setup();

  const titles = f.handle.all(".pane-section-title").map((el) => (el.textContent ?? "").trim());
  expect(titles).toEqual(["Worker", "Where it runs", "Endpoint"]);

  // Which group a control belongs to is the DOM, not the eye (the Codex section
  // says why): the mode select is the whole difference between the last two.
  const groupOf = (el: HTMLElement) =>
    (el.closest(".pane-section")?.querySelector(".pane-section-title")?.textContent ?? "").trim();
  expect(groupOf(f.enableToggle())).toBe("Worker");
  expect(groupOf(f.field("Sign in with"))).toBe("Where it runs");
  expect(groupOf(f.field("Endpoint URL"))).toBe("Endpoint");

  // The grammar's parts: no `.section-note` heading, one prose block per group
  // that has prose.
  expect(f.handle.all(".section-note").length).toBe(0);
  expect(f.handle.all(".section-copy").length).toBe(2);

  // Picking the subscription mode leaves two groups (there is no endpoint to
  // name) and moves the draft's verbs, and the token's two warnings are the
  // field's own `.field-help` lines.
  await pick(f.modeSelect(), "subscription");
  expect(f.handle.all(".pane-section-title").map((el) => (el.textContent ?? "").trim())).toEqual([
    "Worker",
    "Where it runs",
  ]);
  expect(groupOf(f.field("OAuth token"))).toBe("Where it runs");
  expect(f.field("OAuth token").querySelector(".field-help")?.textContent).toContain(
    "claude setup-token",
  );
  expect(f.save()).not.toBeNull();

  f.handle.unmount();
});
