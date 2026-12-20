/**
 * The pure tag-ordering behind `scripts/check-pin-upstream.ts` — the half that decides
 * which upstream tag is "the newest" and whether a pin is behind.
 *
 * It lives here because the honest order of a dated image tag (SearXNG's
 * `2026.12.6-410179429`) is the order the registry *published* them, and only Docker
 * Hub's `last_updated` carries that: a build suffix is a commit sha, and its digits
 * made `compare` rank a same-day *older* build above the newest one, so the checker
 * called a current pin "behind" and would have filed a flow to move back (r110).
 * `tests/pin-upstream.test.ts` pins this logic down offline against a recorded
 * Docker Hub answer.
 */

export function isSemverish(tag: string): boolean {
  return /^\d+\.\d+\.\d+(?:[-+].*)?$/.test(tag.replace(/^v/, ""));
}

export function compare(a: string, b: string): number {
  const parts = (v: string) =>
    v
      .replace(/^v/, "")
      .split(/[.\-_]/)
      .map((p) => (/^\d+$/.test(p) ? Number(p) : 0));
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** A calendar-date tag with an optional build suffix: `2026.12.6-410179429`, `2026-12-06`. */
export function isDatedTag(tag: string): boolean {
  return /^\d{4}[.-]\d{1,2}[.-]\d{1,2}(?:[-_.].*)?$/.test(tag.replace(/^v/, ""));
}
export interface DockerTag {
  name: string;
  /** Unix ms from Docker Hub's `last_updated`; an answer without one counts as 0. */
  lastUpdated: number;
}

/**
 * The release tags (no `latest`, no `lts`, no strays) newest-first. The strategy comes
 * from the set, not from the input order: an image whose every release tag is a
 * calendar date (SearXNG) ranks by publish time, because a sha suffix is not an order;
 * everything else ranks by version, because a rebuild of an older version — which a
 * backport does — would otherwise jump the queue in `last_updated` order. (Dashed
 * dates like `2026-12-06` satisfy `isDatedTag` for the pin side of `isBehind`, but
 * `isSemverish` admits only dotted dates into the ranking itself.)
 */
export function rankDockerTags(tags: DockerTag[]): string[] {
  const releases = tags.filter((t) => t.name !== "latest" && isSemverish(t.name));
  if (releases.length === 0) return [];
  if (releases.every((t) => isDatedTag(t.name)))
    return [...releases]
      .sort((a, b) => b.lastUpdated - a.lastUpdated || compare(b.name, a.name))
      .map((t) => t.name);
  return releases.map((t) => t.name).sort((a, b) => compare(b, a));
}

/**
 * Whether `pinned` is older than `latest`. Two dated tags compare by their date alone:
 * a same-day older build counts as current — what a pin watch should file a flow over
 * is a newer date, not a newer sha on the same date.
 */
export function isBehind(pinned: string, latest: string): boolean {
  if (isDatedTag(pinned) && isDatedTag(latest)) {
    const key = (t: string) =>
      t
        .replace(/^v/, "")
        .split(/[.\-_]/)
        .slice(0, 3)
        .map(Number);
    const [p, l] = [key(pinned), key(latest)];
    for (let i = 0; i < 3; i += 1) {
      const d = (p[i] ?? 0) - (l[i] ?? 0);
      if (d !== 0) return d < 0;
    }
    return false;
  }
  return compare(pinned, latest) < 0;
}
