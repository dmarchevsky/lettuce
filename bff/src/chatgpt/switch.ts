/**
 * What the user allowed the ChatGPT plan to be spent on: one file per consumer,
 * on the `bff-auth` volume. Not next to the settings each one belongs to, because
 * those files are writable by every agent shell — reading the answer from there
 * would let an agent switch it back on.
 */
import { join } from "node:path";
import { readIfPresent, writePrivate } from "./private-file.ts";

export interface PlanSwitch {
  isOn(): Promise<boolean>;
  set(on: boolean): Promise<void>;
}

function createSwitch(file: string): PlanSwitch {
  return {
    async isOn() {
      try {
        return JSON.parse((await readIfPresent(file)) ?? "{}")?.on === true;
      } catch {
        return false;
      }
    },
    set: (on) => writePrivate(file, `${JSON.stringify({ on })}\n`),
  };
}

/** Codex workers enabled, in subscription mode: what their proxy obeys. */
export const createWorkerSwitch = (dir: string) => createSwitch(join(dir, "codex-proxy.json"));

/** The ChatGPT plan is a main-model provider: what `provider-sync.ts` obeys. */
export const createProviderSwitch = (dir: string) =>
  createSwitch(join(dir, "chatgpt-provider.json"));
