/**
 * The composer's model button, which is the only place the level shows without
 * opening the sheet. The name is the claim here: the button's visible text is the
 * model alone (it has 14 characters on desktop and none on a phone), so the level
 * has to be in what the button *says* — both the tooltip and the accessible name,
 * because a phone reaches one and a screen reader the other.
 */
import { describe, expect, test } from "bun:test";
import { mount, settle } from "../test/harness.tsx";
import { Composer, modelDescription, type TurnSnapshot } from "./Composer.tsx";

const TURN: TurnSnapshot = {
  entries: [],
  queue: [],
  cwd: null,
  turnStartedAt: null,
  lastActivityAt: null,
  usage: null,
  modelCallActive: false,
  liveSubagents: {},
};

function composer(modelLabel: string | null, modelLevel: string | null) {
  return mount(
    <Composer
      disabled={false}
      processing={false}
      draftKey="agent-1::conv-1"
      onSend={() => {}}
      attachments={[]}
      onAttachmentsChange={() => {}}
      structuredText=""
      structuredEnabled={false}
      structuredSupported={false}
      onStructuredChange={() => {}}
      onAbort={() => {}}
      stopping={false}
      turn={TURN}
      filters={new Set()}
      hiddenDetails={new Set()}
      onToggleFilter={() => {}}
      onToggleDetail={() => {}}
      onClearFilters={() => {}}
      showTimestamps={false}
      onShowTimestamps={() => {}}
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
    // The visible label stays the model's own name: adding the level there is how
    // the chip starts clipping on desktop and wrapping on a phone.
    expect(btn?.querySelector(".model-name")?.textContent).toBe("Qwen3.8-Flash-Next");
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
