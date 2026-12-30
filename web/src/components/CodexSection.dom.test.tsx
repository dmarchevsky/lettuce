/**
 * The save model of a drafted Settings section, proved in a mount: the Save exists only while the
 * draft differs from what the server holds, and nothing is written until it is pressed.
 *
 * Codex shipped without either half — its Save was always there and always PUT whatever was on the
 * screen, so a section that had been left alone still offered a write, and an edit could be made and
 * silently kept by pressing nothing. A pure test of the section cannot see either claim: the first is
 * what the footer shows, the second is what never leaves the page. The fake `fetch` below is the
 * whole seam — the section reads and writes one route, so the PUT list is the record of what it sent.
 */
import { afterEach, expect, test } from "bun:test";
import type { ChatGptLogin } from "../lib/chatgpt.ts";
import type { CodexSettings } from "../lib/codex.ts";
import { click, mount, pick, settle, type } from "../test/harness.tsx";
import { CodexSection } from "./CodexSection.tsx";
import { ToastLayer } from "./Toast.tsx";

const usedBy = { mainModel: false, codexWorkers: false };

interface Fixture {
  handle: Awaited<ReturnType<typeof mount>>;
  /** Every PUT body the section has sent, in order. */
  puts: unknown[];
  /** Every sign-in call, as "METHOD path". */
  logins: string[];
  /** The Endpoint URL / Model inputs, by their labels. */
  field(label: string): HTMLElement;
  /** The "Allow Codex workers" toggle row. */
  enableToggle(): HTMLElement;
  save(): HTMLButtonElement | null;
  marker(): string;
}

function stored(over: Partial<CodexSettings> = {}): CodexSettings {
  return {
    enabled: false,
    mode: "endpoint",
    baseUrl: "http://192.0.2.10:8080/v1",
    model: "qwen3-coder",
    subscriptionModel: "",
    hasApiKey: true,
    reasoningEffort: null,
    contextWindow: null,
    streamIdleTimeoutSeconds: null,
    ...over,
  };
}

async function setup(
  options: {
    settings?: CodexSettings;
    suggestedBaseUrl?: string | null;
    /** What the sign-in routes answer: the last one repeats. */
    login?: (ChatGptLogin | Response)[];
  } = {},
): Promise<Fixture> {
  const settings = options.settings ?? stored();
  const puts: unknown[] = [];
  const logins: string[] = [];
  const answers = [
    ...(options.login ?? [{ state: "signed_out", error: null, writable: true, usedBy } as const]),
  ];

  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init?: { method?: string; body?: string }) => {
    if (String(url).startsWith("/api/chatgpt")) {
      logins.push(`${init?.method ?? "GET"} ${String(url)}`);
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      return answer instanceof Response ? answer : Response.json(answer);
    }
    if ((init?.method ?? "GET") === "PUT") {
      puts.push(JSON.parse(String(init?.body)));
      return Response.json({ settings });
    }
    return Response.json({
      settings,
      suggestedBaseUrl: options.suggestedBaseUrl ?? null,
    });
  }) as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previousFetch;
  });

  const handle = await mount(
    <>
      <CodexSection />
      <ToastLayer />
    </>,
  );
  await settle();

  return {
    handle,
    puts,
    logins,
    field: (label) =>
      handle.all("label.field").find((el) => (el.textContent ?? "").startsWith(label)) ??
      (() => {
        throw new Error(`no field labelled ${label}`);
      })(),
    enableToggle: () =>
      handle
        .all("button.menu-row")
        .find((el) => (el.textContent ?? "").includes("Allow Codex workers")) ??
      (() => {
        throw new Error("no enable toggle");
      })(),
    save: () => handle.button("Save"),
    marker: () => handle.byText("Unsaved changes")?.textContent?.trim() ?? "",
  };
}

test("the Save row appears only with unsaved changes", async () => {
  const f = await setup();

  // Nothing touched: no Save at all, so nothing can be pressed.
  expect(f.save()).toBeNull();
  expect(f.marker()).toBe("");

  // Retyping exactly what is stored is not a change — the draft is compared to the
  // stored settings, not to what was typed.
  await type(f.field("Model").querySelector("input") as HTMLInputElement, "qwen3-coder");
  expect(f.save()).toBeNull();

  // The enable switch is part of the draft like every other field: flipping it alone is enough.
  await click(f.enableToggle());
  const save = f.save();
  expect(save).not.toBeNull();
  expect(save?.disabled).toBe(false);
  expect(f.marker()).toBe("Unsaved changes");

  // Flipping it back is not dirty again: the comparison is to the stored value, both ways.
  await click(f.enableToggle());
  expect(f.save()).toBeNull();
  f.handle.unmount();
});

test("nothing reaches the server until Save is pressed", async () => {
  const f = await setup();

  await click(f.enableToggle());
  await type(
    f.field("Endpoint URL").querySelector("input") as HTMLInputElement,
    "http://192.0.2.20:8080/v1",
  );

  // The draft lives only in the page: an edit that never pressed Save wrote nothing, and
  // undoing it in the page changes that fact retroactively rather than retro-writing.
  await click(f.enableToggle());
  expect(f.puts.length).toBe(0);
});

test("an endpoint the server only suggests is not an unsaved change", async () => {
  // A fresh install: nothing stored, but the BFF offers this machine's own endpoint and the form
  // shows it. The baseline is what the form started from, so the section is still pristine.
  const f = await setup({
    settings: stored({ baseUrl: "", hasApiKey: false }),
    suggestedBaseUrl: "http://192.0.2.10:8080/v1",
  });
  expect((f.field("Endpoint URL").querySelector("input") as HTMLInputElement).value).toBe(
    "http://192.0.2.10:8080/v1",
  );
  expect(f.save()).toBeNull();
  f.handle.unmount();
});

test("the fields sit under their group titles", async () => {
  const f = await setup();

  const titles = f.handle.all(".pane-section-title").map((el) => (el.textContent ?? "").trim());
  expect(titles).toEqual(["Worker", "Where it runs", "Endpoint", "Model behaviour"]);

  // Which group a control belongs to is the DOM, not the eye: markup that drifted
  // out of its `<section>` would read fine and group wrong.
  const groupOf = (el: HTMLElement) =>
    (el.closest(".pane-section")?.querySelector(".pane-section-title")?.textContent ?? "").trim();
  expect(groupOf(f.enableToggle())).toBe("Worker");
  expect(groupOf(f.field("Endpoint URL"))).toBe("Endpoint");
  expect(groupOf(f.field("Stream idle timeout (seconds)"))).toBe("Model behaviour");

  // The grammar's parts, not a neighbour's: the old heading class nowhere, one
  // prose block per group that has prose, and a field hint is a `.field-help`.
  expect(f.handle.all(".section-note").length).toBe(0);
  expect(f.handle.all(".section-copy").length).toBe(2);
  expect(f.field("Context window (tokens)").querySelector(".field-help")?.textContent).toContain(
    "Codex knows only OpenAI",
  );

  f.handle.unmount();
});

const signedIn = {
  state: "signed_in",
  email: "you@example.com",
  plan: "plus",
  writable: true,
  usedBy,
} as const;
const waiting = {
  state: "waiting",
  url: "https://auth.openai.com/codex/device",
  code: "ABCD-1234",
  expiresAt: "2026-12-29T14:32:00Z",
  writable: true,
  usedBy,
} as const;
const modeSelect = (f: Fixture) => f.field("Run on").querySelector("select") as HTMLSelectElement;

test("an endpoint install is not asked about ChatGPT, and saves what it always did", async () => {
  const f = await setup();
  expect(modeSelect(f).value).toBe("endpoint");
  await click(f.enableToggle());
  await click(f.save() as HTMLButtonElement);
  expect(f.puts).toEqual([
    {
      enabled: true,
      mode: "endpoint",
      baseUrl: "http://192.0.2.10:8080/v1",
      model: "qwen3-coder",
      reasoningEffort: null,
      contextWindow: null,
      streamIdleTimeoutSeconds: null,
    },
  ]);
  expect(f.logins).toEqual([]);
  f.handle.unmount();
});

test("the subscription hides the endpoint's fields and sends none of them", async () => {
  const f = await setup({ login: [signedIn] });
  await type(f.field("Endpoint URL").querySelector("input") as HTMLInputElement, "http://other/v1");
  await pick(modeSelect(f), "subscription");
  await settle();

  // One explanation per group, under its title: the plan's limits belong to this one.
  expect(f.handle.all(".section-copy").length).toBe(2);
  const text = f.handle.el.textContent ?? "";
  expect(text).toContain("Signed in as you@example.com · Plus plan");
  for (const label of ["Endpoint URL", "API key", "Context window", "Stream idle timeout"]) {
    expect(text).not.toContain(label);
  }
  await type(f.field("Model").querySelector("input") as HTMLInputElement, "gpt-x");
  await click(f.save() as HTMLButtonElement);
  expect(f.puts).toEqual([
    { enabled: false, mode: "subscription", reasoningEffort: null, subscriptionModel: "gpt-x" },
  ]);
  f.handle.unmount();
});

test("signing in shows the code, can be cancelled, and never waits for Save", async () => {
  const f = await setup({
    settings: stored({ mode: "subscription" }),
    login: [
      { state: "signed_out", error: null, writable: true, usedBy },
      waiting,
      { state: "signed_out", error: null, writable: true, usedBy },
    ],
  });
  await click(f.handle.button("Sign in to ChatGPT") as HTMLButtonElement);
  await settle();
  expect((f.field("One-time code").querySelector("input") as HTMLInputElement).value).toBe(
    "ABCD-1234",
  );
  expect(f.save()).toBeNull();
  await click(f.handle.button("Cancel") as HTMLButtonElement);
  await settle();
  expect(f.handle.button("Sign in to ChatGPT")).not.toBeNull();
  expect(f.logins).toEqual([
    "GET /api/chatgpt",
    "POST /api/chatgpt/login",
    "DELETE /api/chatgpt/login",
  ]);
  expect(f.puts).toEqual([]);
  f.handle.unmount();
});

test("a sign-in the ChatGPT plan provider also runs on says it is shared, and what a sign-out stops", async () => {
  const f = await setup({
    settings: stored({ mode: "subscription" }),
    login: [{ ...signedIn, usedBy: { mainModel: true, codexWorkers: true } }],
  });
  expect(f.handle.el.textContent).toContain("Plus plan · shared with Providers & models");
  expect(f.handle.el.textContent).toContain("does give agents an access token they can read");
  await click(f.handle.button("Sign out") as HTMLButtonElement);
  const asked = f.handle.text("[role=dialog]");
  expect(asked).toContain("Workers on the subscription stop");
  expect(asked).toContain("Agents on the ChatGPT plan move to the default model");
  f.handle.unmount();
});

test("a dead sign-in says so and offers the way back", async () => {
  const f = await setup({
    settings: stored({ mode: "subscription", enabled: true }),
    login: [{ ...signedIn, state: "expired", error: "The code expired." }],
  });
  expect(f.handle.el.querySelector("[role=alert]")?.textContent).toContain("no longer valid");
  expect(f.handle.button("Sign in again")).not.toBeNull();
  expect(f.handle.button("Sign out")).not.toBeNull();
  f.handle.unmount();
});

test("signing in again and failing says why", async () => {
  const f = await setup({
    settings: stored({ mode: "subscription" }),
    login: [{ ...signedIn, state: "expired", error: "The code expired." }],
  });
  expect(f.handle.el.textContent).toContain("The last attempt failed: The code expired.");
  f.handle.unmount();
});

test("a failed sign-in is a warning with its reason and a way to try again", async () => {
  const f = await setup({
    settings: stored({ mode: "subscription" }),
    login: [
      {
        state: "signed_out",
        error: "The code expired before it was approved.",
        writable: true,
        usedBy,
      },
      waiting,
    ],
  });
  const warning = f.handle.el.querySelector("p.warning.small[role=alert]");
  expect(warning?.textContent).toContain("The code expired before it was approved.");
  expect(f.handle.all(".pane-status").length).toBe(0);
  await click(f.handle.button("Try again") as HTMLButtonElement);
  await settle();
  expect(f.logins.at(-1)).toBe("POST /api/chatgpt/login");
  f.handle.unmount();
});

test("a sign-in that cannot be checked is a warning with a way to try again", async () => {
  const f = await setup({
    settings: stored({ mode: "subscription" }),
    login: [new Response("no answer", { status: 502 }), signedIn],
  });
  expect(f.handle.el.querySelector("p.warning.small[role=alert]")?.textContent).toContain(
    "no answer",
  );
  await click(f.handle.button("Try again") as HTMLButtonElement);
  await settle();
  expect(f.handle.el.textContent).toContain("Signed in as you@example.com");
  f.handle.unmount();
});

/** The confirmation's own danger button, not the section's. */
const confirmSignOut = (f: Fixture) =>
  f.handle
    .all("[role=dialog] button")
    .find((el) => el.textContent === "Sign out") as HTMLButtonElement;

test("signing out asks first, and Cancel ends nothing", async () => {
  const f = await setup({
    settings: stored({ mode: "subscription" }),
    login: [signedIn, { state: "signed_out", error: null, writable: true, usedBy }],
  });
  await click(f.handle.button("Sign out") as HTMLButtonElement);
  expect(f.logins).toEqual(["GET /api/chatgpt"]);
  await click(f.handle.button("Cancel") as HTMLButtonElement);
  expect(f.logins).toEqual(["GET /api/chatgpt"]);
  await click(f.handle.button("Sign out") as HTMLButtonElement);
  await click(confirmSignOut(f));
  await settle();
  expect(f.logins).toEqual(["GET /api/chatgpt", "DELETE /api/chatgpt"]);
  expect(f.handle.all("[role=dialog]").length).toBe(0);
  expect(f.handle.button("Sign in to ChatGPT")).not.toBeNull();
  f.handle.unmount();
});

test("a sign-out that fails says why and re-reads the sign-in", async () => {
  const f = await setup({
    settings: stored({ mode: "subscription" }),
    login: [
      signedIn,
      new Response("timed out", { status: 502 }),
      { state: "signed_out", error: null, writable: true, usedBy },
    ],
  });
  await click(f.handle.button("Sign out") as HTMLButtonElement);
  await click(confirmSignOut(f));
  await settle();
  expect(f.handle.text("[role=dialog]")).toContain("timed out");
  expect(f.handle.button("Sign in to ChatGPT")).not.toBeNull();
  f.handle.unmount();
});

test("where nobody signs in, the ChatGPT sign-in is read-only and says why", async () => {
  const f = await setup({
    settings: stored({ mode: "subscription" }),
    login: [{ state: "signed_out", error: null, writable: false, usedBy }],
  });
  expect(f.handle.text("p.warning")).toContain("SIGNIN=password");
  expect(f.handle.button("Sign in to ChatGPT")?.disabled).toBe(true);
  f.handle.unmount();
});

/** What the Save row's group reports; the sign-in's own line is in another group. */
const note = (f: Fixture) =>
  f.handle
    .all(".pane-section")
    .find((el) => el.textContent?.startsWith("Model behaviour"))
    ?.querySelector(".pane-status")?.textContent ?? "";

test("leaving the subscription says what happens to its workers", async () => {
  const f = await setup({
    settings: stored({ mode: "subscription", enabled: true }),
    login: [signedIn],
  });
  expect(note(f)).toBe("");
  await click(f.enableToggle());
  expect(note(f)).toContain("stops");
  expect(note(f)).not.toContain("switch back");
  await click(f.enableToggle());
  await pick(modeSelect(f), "endpoint");
  expect(note(f)).toContain("stops");
  expect(note(f)).toContain("switch back");
  f.handle.unmount();
});

test("leaving an endpoint warns about the context window only when one is set", async () => {
  const bare = await setup();
  await pick(modeSelect(bare), "subscription");
  await settle();
  expect(note(bare)).toBe("");
  bare.handle.unmount();

  const f = await setup({ settings: stored({ contextWindow: 32768 }) });
  await pick(modeSelect(f), "subscription");
  await settle();
  expect(note(f)).toContain("context window");
  f.handle.unmount();
});
