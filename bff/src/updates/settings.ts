import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * The switch behind the update check, on the `bff-data` volume.
 *
 * It is a preference with one field, so it is stored rather than derived: an
 * operator who turned the check off must not have GitHub asked again by the next
 * restart. `bff-data` and not the state tree because that is where the BFF's own
 * small settings live (the pin list, the image endpoint, the MCP tokens); this
 * one holds nothing secret, but it is the BFF's business, not the agents'.
 */

export interface UpdateSettings {
  /** Whether About asks GitHub for the newest release at all. */
  checkEnabled: boolean;
}

export const DEFAULT_UPDATE_SETTINGS: UpdateSettings = { checkEnabled: true };

export class InvalidUpdateSettingsError extends Error {}

/** Lenient: a missing or hand-edited file still loads, with defaults filling the gaps. */
export function parseStoredUpdateSettings(text: string | null): UpdateSettings {
  if (!text) return { ...DEFAULT_UPDATE_SETTINGS };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ...DEFAULT_UPDATE_SETTINGS };
  }
  if (!raw || typeof raw !== "object") return { ...DEFAULT_UPDATE_SETTINGS };
  const record = raw as Record<string, unknown>;
  return {
    checkEnabled:
      typeof record.checkEnabled === "boolean"
        ? record.checkEnabled
        : DEFAULT_UPDATE_SETTINGS.checkEnabled,
  };
}

/** The only field a browser may set; anything else is refused rather than ignored. */
export function applyUpdateSettingsUpdate(current: UpdateSettings, body: unknown): UpdateSettings {
  if (!body || typeof body !== "object") {
    throw new InvalidUpdateSettingsError("Expected a JSON object");
  }
  const { checkEnabled } = body as Record<string, unknown>;
  if (typeof checkEnabled !== "boolean") {
    throw new InvalidUpdateSettingsError("`checkEnabled` must be true or false");
  }
  return { ...current, checkEnabled };
}

export class UpdateSettingsStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly onWriteError: (error: unknown) => void = () => {},
  ) {}

  /** Whether the check runs at all — read by the routes on every request. */
  async checkEnabled(): Promise<boolean> {
    return (await this.load()).checkEnabled;
  }

  async load(): Promise<UpdateSettings> {
    let text: string | null = null;
    try {
      text = await readFile(this.file, "utf8");
    } catch {
      text = null;
    }
    return parseStoredUpdateSettings(text);
  }

  async save(body: unknown): Promise<UpdateSettings> {
    const run = this.queue.then(async () => {
      const next = applyUpdateSettingsUpdate(await this.load(), body);
      try {
        await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
        await writeFile(this.file, `${JSON.stringify(next, null, 2)}\n`);
      } catch (error) {
        // The switch is remembered or it is not; a failed write must still come back
        // as the saved value the caller asked for, and the log says why it is not.
        this.onWriteError(error);
      }
      return next;
    });
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
