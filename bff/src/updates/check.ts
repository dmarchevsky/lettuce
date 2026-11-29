/**
 * The one question Settings → About answers about the future: is there a newer
 * release than this?
 *
 * The container cannot apply an answer — the upgrade is `scripts/update-prod.sh`
 * on the host, and nothing in here recreates its own stack — so this reports and
 * never acts. What it reports is GitHub's newest published release, compared to
 * the tag this image was built from.
 *
 * Two things make the comparison ours rather than GitHub's. Our tags are not
 * valid semver (`-letta_0.34.70` is not a legal prerelease identifier, since it
 * carries an underscore), so whatever "latest" means to GitHub is not something
 * to order by; and the running version carries build metadata
 * (`v0.51.1-letta_0.34.70+e41026bd` — `build-info.ts` reports the commit even
 * when a tag points at it), which is a fact about the build, not a newer or
 * older release. So: strip the metadata, parse the tag, compare numbers.
 *
 * The request is lazy by construction. Nothing here runs on a timer: the cache
 * is filled when something asks (About opening, or `Check now`) and refilled
 * once the TTL expires, so a host that never opens About never asks GitHub, and
 * the anonymous 60-requests-an-hour quota is not a thing a page poll can spend.
 */

/** The published repository releases come from. Public, so no credential is sent. */
export const RELEASE_REPO = "dmarchevsky/lettuce";
const LATEST_URL = `https://api.github.com/repos/${RELEASE_REPO}/releases/latest`;

/** `v0.51.1-letta_0.34.70` — the release tag shape (`lettuce-releasing` skill). */
const TAG_RE = /^v(\d+)\.(\d+)\.(\d+)-letta_(\d+)\.(\d+)\.(\d+)$/;

/** How stale a cached answer may be before a read refills it. Release cadence is days. */
export const UPDATE_TTL_MS = 6 * 60 * 60_000;
/**
 * How often `Check now` may actually reach GitHub. Five minutes, not seconds: the
 * anonymous quota is sixty requests an hour per address, and a forced floor of
 * thirty seconds would let one tapping hand spend two hours' worth of it. At this
 * floor even a held button is twelve asks an hour, and the TTL's own refill is four
 * a day.
 */
export const MANUAL_MIN_INTERVAL_MS = 5 * 60_000;
/** How long a failed ask is held before a read tries again. A hiccup is not a six-hour verdict. */
export const FAILURE_TTL_MS = 15 * 60_000;
/** GitHub answers in well under a second; a hung request must not hang the pane. */
export const FETCH_TIMEOUT_MS = 10_000;

export type UpdateState =
  /** A newer release is published. */
  | "available"
  /** This is the newest release. */
  | "current"
  /** GitHub could not be asked, or answered something unusable. */
  | "unreachable"
  /** A release tag neither side can be placed by. */
  | "unknown"
  /** This build has no release tag at all (a checkout with no `VERSION`). */
  | "development"
  /** The operator turned the check off; there is nothing to show. */
  | "off";

export interface UpdateStatus {
  state: UpdateState;
  /** Whether the check is switched on at all. */
  enabled: boolean;
  /** This build's version, metadata included — what About already shows. */
  running: string;
  /** The tag half of `running`, null when there is none to compare. */
  tag: string | null;
  /** The newest release tag GitHub published, when an answer named one. */
  latest: string | null;
  /** That release's page, so "available" is one tap from its notes. */
  url: string | null;
  /** When GitHub was last asked (successfully or not), ISO. */
  checked_at: string | null;
  /** Why the last attempt failed, in the words for the operator. */
  error: string | null;
  /** Whether this answer came from asking GitHub now, or from the cache. */
  asked: boolean;
}

/** The tag split into the numbers a comparison needs. */
export interface ReleaseTag {
  core: [number, number, number];
  /** The letta-code pin. Only a tie-break: two releases never differ by it alone. */
  letta: [number, number, number];
}

/** Drop the SemVer build metadata, which says who built this, not how new it is. */
export function stripBuildMetadata(version: string): string {
  const cut = version.indexOf("+");
  return (cut < 0 ? version : version.slice(0, cut)).trim();
}

export function parseReleaseTag(tag: string): ReleaseTag | null {
  const match = TAG_RE.exec(stripBuildMetadata(tag));
  if (!match) return null;
  const numbers = match.slice(1).map((part) => Number(part));
  return {
    core: [numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0],
    letta: [numbers[3] ?? 0, numbers[4] ?? 0, numbers[5] ?? 0],
  };
}

/** Negative when `a` is the older release. Unknown tags sort nowhere (null). */
export function compareReleaseTags(a: string, b: string): number | null {
  const left = parseReleaseTag(a);
  const right = parseReleaseTag(b);
  if (!left || !right) return null;
  const groups: [number[], number[]][] = [
    [left.core, right.core],
    [left.letta, right.letta],
  ];
  for (const [mine, theirs] of groups) {
    for (let i = 0; i < 3; i += 1) {
      const [x, y] = [mine[i] ?? 0, theirs[i] ?? 0];
      if (x !== y) return x < y ? -1 : 1;
    }
  }
  return 0;
}

export interface UpdateCheckDeps {
  /** This build's version string (`readUiVersion()`). */
  runningVersion: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  ttlMs?: number;
  manualMinIntervalMs?: number;
  /** A GitHub request longer than this is abandoned. */
  timeoutMs?: number;
  log?: (message: string) => void;
}

interface Cached {
  state: UpdateState;
  latest: string | null;
  url: string | null;
  checkedAt: number | null;
  error: string | null;
  /** How long this answer stays acceptable. A failure is short: see `FAILURE_TTL_MS`. */
  ttlMs: number;
}

export class UpdateChecker {
  private cache: Cached | null = null;
  /** The request in flight, so two tabs opening About ask once. */
  private pending: Promise<Cached> | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly manualMinIntervalMs: number;
  private readonly timeoutMs: number;

  constructor(private readonly deps: UpdateCheckDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? (() => Date.now());
    this.ttlMs = deps.ttlMs ?? UPDATE_TTL_MS;
    this.manualMinIntervalMs = deps.manualMinIntervalMs ?? MANUAL_MIN_INTERVAL_MS;
    this.timeoutMs = deps.timeoutMs ?? FETCH_TIMEOUT_MS;
  }

  /**
   * The answer to show, refilling a stale cache on the way. `force` is `Check now`:
   * it ignores the TTL but not the manual throttle, because the throttle is what
   * keeps an anonymous quota from being spent on a double-click.
   */
  async status(options: { enabled: boolean; force?: boolean }): Promise<UpdateStatus> {
    const { enabled, force = false } = options;
    const tag = stripBuildMetadata(this.deps.runningVersion);
    const knownTag = parseReleaseTag(tag) ? tag : null;
    const answer = (state: UpdateState, asked: boolean, cached?: Cached): UpdateStatus => ({
      state,
      enabled,
      running: this.deps.runningVersion,
      tag: knownTag,
      latest: cached?.latest ?? null,
      url: cached?.url ?? null,
      checked_at: cached?.checkedAt ? new Date(cached.checkedAt).toISOString() : null,
      error: cached?.error ?? null,
      asked,
    });

    if (!enabled) return answer("off", false);
    if (!knownTag) return answer("development", false);

    const at = this.now();
    const age = this.cache ? at - (this.cache.checkedAt ?? 0) : Number.POSITIVE_INFINITY;
    // A forced read beats the TTL, but never the manual throttle: the throttle is
    // what keeps a tapping hand from spending the anonymous quota. A failed ask
    // refills on its own shorter clock, so one dead minute is not a six-hour verdict.
    const held = force ? this.manualMinIntervalMs : (this.cache?.ttlMs ?? this.ttlMs);
    if (this.cache && age < held) return answer(this.cache.state, false, this.cache);

    this.pending ??= this.check(tag).finally(() => {
      this.pending = null;
    });
    const fresh = await this.pending;
    this.cache = fresh;
    return answer(fresh.state, true, fresh);
  }

  /** Ask GitHub, and keep what the last answer established when this one fails. */
  private async check(tag: string): Promise<Cached> {
    const previous = this.cache;
    // A failed ask keeps the previous release, and keeps the word that goes with it
    // when that word was `available`: a release cannot become unavailable without
    // this build being replaced, so an older ask still says something true, while
    // an older "up to date" would be a false all-clear.
    const keep = (failure: UpdateState, error: string | null): Cached => ({
      state: previous?.state === "available" ? "available" : failure,
      latest: previous?.latest ?? null,
      url: previous?.url ?? null,
      checkedAt: this.now(),
      error,
      ttlMs: FAILURE_TTL_MS,
    });
    try {
      const response = await this.fetchImpl(LATEST_URL, {
        headers: {
          accept: "application/vnd.github+json",
          // GitHub requires a UA and this is the one line that says who is asking.
          "user-agent": "lettuce-update-check",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) {
        this.deps.log?.(`update check: GitHub answered ${response.status}`);
        return keep("unreachable", `GitHub answered ${response.status}`);
      }
      const body = (await response.json()) as { tag_name?: unknown; html_url?: unknown };
      const latest = typeof body.tag_name === "string" ? body.tag_name : null;
      // The page comes back over the wire, so it is only trusted as far as its own
      // host: anything else is dropped rather than rendered as an href.
      const url =
        typeof body.html_url === "string" && body.html_url.startsWith("https://github.com/")
          ? body.html_url
          : null;
      if (!latest) {
        this.deps.log?.("update check: the answer named no release");
        return {
          state: "unknown",
          latest: null,
          url: null,
          checkedAt: this.now(),
          error: null,
          ttlMs: FAILURE_TTL_MS,
        };
      }
      const order = compareReleaseTags(tag, latest);
      if (order === null) {
        this.deps.log?.(`update check: cannot compare ${tag} with ${latest}`);
        return {
          state: "unknown",
          latest,
          url,
          checkedAt: this.now(),
          error: null,
          ttlMs: FAILURE_TTL_MS,
        };
      }
      this.deps.log?.(`update check: ${tag} vs ${latest} → ${order < 0 ? "behind" : "current"}`);
      return {
        state: order < 0 ? "available" : "current",
        latest,
        url,
        checkedAt: this.now(),
        error: null,
        ttlMs: this.ttlMs,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.deps.log?.(`update check failed: ${message}`);
      return keep("unreachable", message);
    }
  }
}
