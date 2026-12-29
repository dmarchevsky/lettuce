/**
 * Whether the proxy may spend the ChatGPT plan: workers enabled, in subscription
 * mode. A copy of what the user last saved, kept on the `bff-auth` volume because
 * the settings file itself (`lettuce.json` in Codex's home) is writable by every
 * agent shell — reading the answer from there would let an agent switch it back on.
 */
import { join } from "node:path";
import { readIfPresent, writePrivate } from "./private-file.ts";

export interface ProxySwitch {
  isOn(): Promise<boolean>;
  set(on: boolean): Promise<void>;
}

export function createProxySwitch(dir: string): ProxySwitch {
  const file = join(dir, "codex-proxy.json");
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
