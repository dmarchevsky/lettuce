/**
 * The composer's model button, which is the only place the level shows without
 * opening the sheet: painted after the model name on desktop, and in what the button
 * *says* — tooltip and accessible name — because the phone layout is an icon alone.
 */
import { describe, expect, test } from "bun:test";
import type { PreparedFile, PreparedImage } from "../lib/attachments.ts";
import { click, mount, settle } from "../test/harness.tsx";
import { Composer, modelDescription } from "./Composer.tsx";

function composer(
  modelLabel: string | null,
  modelLevel: string | null,
  extra: {
    cwd?: string;
    files?: PreparedFile[];
    attachments?: PreparedImage[];
    onFilesChange?: (files: PreparedFile[]) => void;
    processing?: boolean;
  } = {},
) {
  return mount(
    <Composer
      disabled={false}
      processing={extra.processing ?? false}
      draftKey="agent-1::conv-1"
      onSend={() => {}}
      attachments={extra.attachments ?? []}
      onAttachmentsChange={() => {}}
      files={extra.files ?? []}
      onFilesChange={extra.onFilesChange ?? (() => {})}
      structuredText=""
      structuredEnabled={false}
      structuredSupported={false}
      onStructuredChange={() => {}}
      onAbort={() => {}}
      stopping={false}
      cwd={extra.cwd ?? null}
      filters={new Set()}
      hiddenDetails={new Set()}
      onToggleFilter={() => {}}
      onToggleDetail={() => {}}
      onClearFilters={() => {}}
      showTimestamps={false}
      onShowTimestamps={() => {}}
      compactSteps
      onCompactSteps={() => {}}
      permissionMode="acceptEdits"
      onPermissionMode={() => {}}
      commands={[]}
      onRunCommand={() => {}}
      onNewConversation={() => {}}
      onOpenModels={() => {}}
      modelsDisabled={false}
      modelLabel={modelLabel}
      modelLevel={modelLevel}
      history={[]}
      prefill={null}
      onPrefillApplied={() => {}}
    />,
  );
}

const button = (h: Awaited<ReturnType<typeof composer>>) => h.find(".model-btn");

describe("the model button names the level it is running at", () => {
  test("the tooltip and the accessible name both carry it", async () => {
    const h = await composer("Qwen3.8-Flash-Next", "High");
    await settle();
    const btn = button(h);
    expect(btn?.getAttribute("title")).toBe("Model: Qwen3.8-Flash-Next · High");
    expect(btn?.getAttribute("aria-label")).toBe("Model: Qwen3.8-Flash-Next · High");
  });

  test("the level is painted after the name, and only when there is one", async () => {
    const h = await composer("Qwen3.8-Flash-Next", "Extra High");
    await settle();
    // Its own element beside the name: the name is what gets cut at 14 characters, so a
    // level inside it would be the first thing a long name hides.
    const [name, level] = Array.from(button(h)?.querySelectorAll("span") ?? []);
    expect(name?.className).toBe("model-name");
    expect(name?.textContent).toBe("Qwen3.8-Flash-Next");
    expect(level?.className).toBe("model-level muted");
    expect(level?.textContent).toBe("Extra High");

    const none = await composer("gemma3n-e4b", null);
    await settle();
    expect(none.find(".model-name")?.textContent).toBe("gemma3n-e4b");
    expect(none.find(".model-level")).toBeNull();
    // No model yet: a level with nothing to belong to is not shown either.
    const unnamed = await composer(null, "High");
    await settle();
    expect(unnamed.find(".model-level")).toBeNull();
  });

  test("with no level stored it names the model alone", async () => {
    const h = await composer("gemma3n-e4b", null);
    await settle();
    expect(button(h)?.getAttribute("title")).toBe("Model: gemma3n-e4b");
    expect(button(h)?.getAttribute("aria-label")).toBe("Model: gemma3n-e4b");
  });

  test("the description is one sentence however it is built", () => {
    expect(modelDescription("Gemma", "Off")).toBe("Model: Gemma · Off");
    expect(modelDescription("Gemma", null)).toBe("Model: Gemma");
    // No model yet: the button is a question, not a statement about nothing.
    expect(modelDescription(null, "High")).toBe("Model for this conversation");
    expect(modelDescription(null, null)).toBe("Model for this conversation");
  });
});

const FILES: PreparedFile[] = [
  {
    name: "q4-report.csv",
    path: "/work/agent-1/attachments/2026-12-09-143022-q4-report.csv",
    bytes: 84012,
  },
  {
    name: "handoff-notes.md",
    path: "/work/agent-1/attachments/2026-12-09-143022-notes.md",
    bytes: 4096,
  },
];

describe("the tray carries files as well as images", () => {
  test("a waiting file shows as a pill with its size and one count line", async () => {
    const h = await composer(null, null, { cwd: "/work/agent-1", files: FILES });
    await settle();
    const chips = h.all(".attach-chip.file");
    expect(chips.length).toBe(2);
    expect(chips[0]?.textContent).toContain("q4-report.csv");
    expect(chips[0]?.textContent).toContain("82 KB");
    // The tooltip is the workspace path — what the agent will be told.
    expect(chips[0]?.getAttribute("title") ?? "").toContain(FILES[0]?.path ?? "");
    expect(h.text(".attach-count")).toBe("2 files");
  });

  test("a picture and its workspace copy are one row, not two", async () => {
    // The pick is one thing the user did; the copy exists so a worker can open it,
    // and the tray would otherwise show the same file twice.
    const shot: PreparedImage = {
      name: "shot.png",
      mediaType: "image/jpeg",
      base64: "AAA",
      previewUrl: "data:image/jpeg;base64,AAA",
    };
    const h = await composer(null, null, {
      cwd: "/work/agent-1",
      attachments: [shot],
      files: [
        ...FILES,
        { name: "shot.png", path: "/work/agent-1/attachments/shot.png", bytes: 4096, image: true },
      ],
    });
    await settle();
    expect(h.all(".attach-chip:not(.file)").length).toBe(1);
    expect(h.all(".attach-chip.file").length).toBe(2);
    expect(h.text(".attach-count")).toBe("1 image · 2 files");
  });

  test("taking a picture back takes its workspace copy — and only that one", async () => {
    // Two pasted screenshots arrive as two `image.png`. Each owns a copy, so
    // removing one must leave the other's path in the message: the surviving
    // picture sends with a file behind it, not inline alone.
    const shot = (name: string): PreparedImage => ({
      name,
      mediaType: "image/jpeg",
      base64: "AAA",
      previewUrl: "data:image/jpeg;base64,AAA",
    });
    const copies = (name: string): PreparedFile[] => [
      { name, path: `/work/agent-1/attachments/1-${name}`, bytes: 10, image: true },
      { name, path: `/work/agent-1/attachments/2-${name}`, bytes: 10, image: true },
    ];
    let staged: PreparedFile[] | null = null;
    const h = await composer(null, null, {
      cwd: "/work/agent-1",
      attachments: [shot("shot.png"), shot("shot.png")],
      files: copies("shot.png"),
      onFilesChange: (next) => {
        staged = next;
      },
    });
    await settle();
    await click(h.find(".attach-chip:not(.file) .attach-remove") as HTMLElement);
    expect(staged).not.toBeNull();
    expect((staged as unknown as PreparedFile[]).length).toBe(1);
  });

  test("a picture whose copy never landed does not take another one's with it", async () => {
    // The refused write leaves one thumbnail with no copy. Taking that one back
    // must not spend the copy belonging to the picture still in the tray.
    const shot = (name: string): PreparedImage => ({
      name,
      mediaType: "image/jpeg",
      base64: "AAA",
      previewUrl: "data:image/jpeg;base64,AAA",
    });
    let staged: PreparedFile[] | null = null;
    const h = await composer(null, null, {
      cwd: "/work/agent-1",
      attachments: [shot("shot.png"), shot("shot.png")],
      files: [
        { name: "shot.png", path: "/work/agent-1/attachments/1-shot.png", bytes: 10, image: true },
      ],
      onFilesChange: (next) => {
        staged = next;
      },
    });
    await settle();
    await click(h.find(".attach-chip:not(.file) .attach-remove") as HTMLElement);
    expect(staged).toBeNull();
  });

  test("a write the route refuses is a line, not a chip", async () => {
    // The scenario that matters is the one nobody can pre-check: the browser is
    // happy with the file and the route is not. Nothing may be staged for a path
    // that does not exist, because the message would then name a file no one can
    // open — so the refusal is a line in the tray and nothing new arrives.
    //
    // The socket is a stub, not a refused connection: the answer is the route's
    // own, and a test must not depend on nothing else listening on this port.
    const real = globalThis.XMLHttpRequest;
    class Refused {
      status = 403;
      responseText = "that path is outside the workspace";
      upload: Record<string, unknown> = {};
      open() {}
      send() {
        // Synchronously: an answer arriving after this test unmounts lands its
        // state update inside whichever test runs next, which is a cross-file
        // failure nobody reading the red file would trace back here.
        this.onload();
      }
      abort() {}
      addEventListener() {}
      onload() {}
    }
    // The global is what `upload.ts` constructs from, in this harness as in a tab.
    // biome-ignore lint/suspicious/noExplicitAny: the stub is only what upload.ts touches
    globalThis.XMLHttpRequest = Refused as any;
    try {
      let staged = -1;
      const h = await composer(null, null, {
        cwd: "/work/agent-1",
        onFilesChange: (next) => {
          staged = next.length;
        },
      });
      await settle();
      const input = h.find("input.attach-input");
      expect(input).not.toBeNull();
      const file = new File([new Uint8Array(16)], "notes.md", { type: "text/markdown" });
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      await settle(() => input?.dispatchEvent(new window.Event("change", { bubbles: true })));
      // Wait inside act for the add to finish rather than assuming one flush is
      // enough: the rejection lands over several microtasks, and a state update
      // that arrives after this test unmounts corrupts React for the next file.
      for (let i = 0; i < 40 && !h.find(".attach-error"); i++) await settle();
      expect(h.all(".attach-chip.file").length).toBe(0);
      // The route's own sentence, not a generic failure.
      expect(h.find(".attach-error")?.textContent).toContain("outside the workspace");
      expect(staged).toBe(-1);
      expect(h.all(".attach-count").length).toBe(0);
      // The in-flight row goes with it, so nothing keeps the composer busy.
      await settle();
      expect(h.all(".attach-chip").length).toBe(0);
    } finally {
      globalThis.XMLHttpRequest = real;
    }
  });

  test("the picker is no longer image-only, so a phone offers Files", async () => {
    const h = await composer(null, null, { cwd: "/work/agent-1" });
    await settle();
    const input = h.find("input.attach-input");
    expect(input?.getAttribute("accept")).toBeNull();
    expect(input?.getAttribute("multiple")).not.toBeNull();
  });

  test("with no conversation there is nowhere to write, and the button says so", async () => {
    const h = await composer(null, null);
    await settle();
    const attach = h
      .all(".icon-button.flat")
      .find((node) => (node.getAttribute("aria-label") ?? "").startsWith("Attach"));
    // A file needs a workspace to be written into, and the button is honest about
    // that before anything is picked. (Images still ride the message itself.)
    expect(attach?.getAttribute("title")).toContain("open a conversation first");
  });
});

test("no working line while a turn runs", async () => {
  // The status left the composer with the live activity line: above the box
  // there is nothing but the box. The red stop button is still the composer's.
  const h = await composer("gemma3n-e4b", null, { processing: true });
  await settle();
  expect(h.find(".working-line")).toBeNull();
  expect(h.find(".steps.live")).toBeNull();
});
