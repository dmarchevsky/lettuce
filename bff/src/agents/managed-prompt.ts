/**
 * Whether an agent's system prompt is its owner's or letta-code's.
 *
 * letta-code refreshes a prompt it manages on every version bump and records which it is
 * in `settings.json`: a preset, plus the hash of the text it last wrote. The rule here is
 * its own (`agent/system-prompt-versioning.ts`, `decideManagedSystemPromptUpdate`):
 * marked `custom`, or no longer hashing to what was recorded. Copying a managed prompt
 * would pin the copy to today's text, so only the owner's is worth copying. Records older
 * than the hash cannot tell, and count as the owner's: a pinned text beats a lost edit.
 */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

function hashSystemPrompt(content: string): string {
  return `sha256:${createHash("sha256").update(content).digest("base64url")}`;
}

export async function usesCustomSystemPrompt(
  settingsFile: string,
  agentId: string,
  agent: Record<string, unknown>,
): Promise<boolean> {
  if (typeof agent.system !== "string" || !agent.system) return false;
  const settings = JSON.parse(await readFile(settingsFile, "utf8")) as { agents?: unknown };
  const entries = Array.isArray(settings.agents) ? settings.agents : [];
  const tracked = entries.find(
    (entry): entry is { systemPromptPreset?: unknown; systemPromptHash?: unknown } =>
      entry?.agentId === agentId && typeof entry.systemPromptPreset === "string",
  );
  // Untracked: letta-code has no claim on the text, so it is copied as it stands.
  if (!tracked?.systemPromptPreset || tracked.systemPromptPreset === "custom") return true;
  return tracked.systemPromptHash !== hashSystemPrompt(agent.system);
}
