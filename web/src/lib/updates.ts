/**
 * Settings → About's update check (`bff/src/updates/`): GitHub's newest release
 * against the tag this build was made from. The BFF reports; applying a release is
 * a command on the host (`scripts/update-prod.sh`), so nothing here downloads or
 * restarts anything.
 */

export type UpdateState =
  | "available"
  | "current"
  | "unreachable"
  | "unknown"
  | "development"
  | "off";

export interface UpdateStatus {
  state: UpdateState;
  /** Whether the check is switched on. Off means the row is not shown at all. */
  enabled: boolean;
  running: string;
  /** This build's release tag, null on a build that has none. */
  tag: string | null;
  latest: string | null;
  /** That release's GitHub page, when the answer carried one. */
  url: string | null;
  /** ISO timestamp of the last attempt, successful or not. */
  checked_at: string | null;
  error: string | null;
  /** Whether this answer came from asking GitHub now, or from the cache. */
  asked: boolean;
}

async function ok(response: Response): Promise<Response> {
  if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
  return response;
}

/** The cached answer, refilled by the BFF when it has gone stale. */
export async function fetchUpdateStatus(): Promise<UpdateStatus> {
  return (await ok(await fetch("/api/updates"))).json();
}

/** `Check now`: bypasses the cache's age, not the throttle that protects the quota. */
export async function checkForUpdatesNow(): Promise<UpdateStatus> {
  return (await ok(await fetch("/api/updates/check", { method: "POST" }))).json();
}

/** The switch. The response is the status as it now stands, so the row updates itself. */
export async function saveUpdateCheckEnabled(checkEnabled: boolean): Promise<UpdateStatus> {
  return (
    await ok(
      await fetch("/api/updates/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ checkEnabled }),
      }),
    )
  ).json();
}
