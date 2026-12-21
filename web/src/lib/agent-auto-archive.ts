/**
 * One agent's auto-archive rule: an age in whole days and/or a keep-open count,
 * either side null for off. Kept and enforced by the BFF
 * (`bff/src/agents/auto-archive.ts`), which sweeps hourly; Agent → General
 * stages it. Mirrors `lib/agent-step-limit.ts`: one route per agent, GET reads
 * and PUT writes the same body.
 */

export type AutoArchiveField = "days" | "keepOpen";

export interface AutoArchiveSetting {
  days: number | null;
  keepOpen: number | null;
}

function url(agentId: string): string {
  return `/api/agents/auto-archive/${encodeURIComponent(agentId)}`;
}

async function readSetting(response: Response): Promise<AutoArchiveSetting> {
  if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
  const body = (await response.json()) as { days?: unknown; keepOpen?: unknown };
  return {
    days: typeof body.days === "number" ? body.days : null,
    keepOpen: typeof body.keepOpen === "number" ? body.keepOpen : null,
  };
}

/** The agent's rule; `{ days: null, keepOpen: null }` when it has none (off). */
export async function fetchAgentAutoArchive(agentId: string): Promise<AutoArchiveSetting> {
  return readSetting(await fetch(url(agentId)));
}

export async function saveAgentAutoArchive(
  agentId: string,
  setting: AutoArchiveSetting,
): Promise<AutoArchiveSetting> {
  return readSetting(
    await fetch(url(agentId), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(setting),
    }),
  );
}

/**
 * One rule field's text as its number: "" is off, a whole number in the
 * field's range is that rule, and anything else is undefined — not a value
 * Save may send. Days are 1–365, keep-open 1–999 (the BFF refuses the rest).
 */
export function parseAutoArchiveInput(
  text: string,
  field: AutoArchiveField,
): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  const max = field === "days" ? 365 : 999;
  return Number.isSafeInteger(value) && value >= 1 && value <= max ? value : undefined;
}

/** What a field accepts — shown in its help line when the typed text is not that. */
export function autoArchiveInputHint(field: AutoArchiveField): string {
  return field === "days"
    ? "A whole number 1–365, or empty to turn this rule off."
    : "A whole number 1–999, or empty to turn this rule off.";
}
