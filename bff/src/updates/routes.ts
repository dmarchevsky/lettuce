import type { Hono } from "hono";
import type { UpdateChecker } from "./check.ts";
import { InvalidUpdateSettingsError, type UpdateSettingsStore } from "./settings.ts";

/**
 * Settings → About's update routes: what GitHub says, an explicit re-check, and
 * the switch. All three are BFF-local — nothing here crosses the upstream
 * connection — and all three sit behind the session gate `/api/*` installs, so an
 * anonymous visitor cannot use this deployment as a proxy to GitHub, and cannot
 * learn what it runs.
 */

export interface UpdatesRouteDeps {
  checker: UpdateChecker;
  settings: UpdateSettingsStore;
  log?: (message: string) => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function registerUpdatesRoutes<Env extends Record<string, unknown>>(
  app: Hono<Env>,
  deps: UpdatesRouteDeps,
): void {
  const { checker, settings } = deps;

  const status = async (force = false) =>
    checker.status({ enabled: (await settings.load()).checkEnabled, force });

  // Opening About. A stale cache is refilled here, so this is the only place the
  // six-hourly request gets made; a cold GitHub costs seconds at most, and the
  // request is bounded (see `check.ts`).
  app.get("/api/updates", async (c) => {
    try {
      return c.json(await status());
    } catch (error) {
      return c.text(errorMessage(error), 502);
    }
  });

  // `Check now`. `force` bypasses the cache's TTL but not the manual throttle, so
  // the button cannot be held down against the anonymous quota.
  app.post("/api/updates/check", async (c) => {
    try {
      return c.json(await status(true));
    } catch (error) {
      return c.text(errorMessage(error), 502);
    }
  });

  // The switch. Turning it off is remembered: a restart does not ask GitHub again
  // for someone who said no.
  app.put("/api/updates/settings", async (c) => {
    const body = await c.req.json().catch(() => null);
    try {
      await settings.save(body);
    } catch (error) {
      if (error instanceof InvalidUpdateSettingsError) return c.text(error.message, 400);
      deps.log?.(`update settings: save failed: ${errorMessage(error)}`);
      return c.text("Could not save the update settings", 500);
    }
    return c.json(await status());
  });
}
