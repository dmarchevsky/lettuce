/**
 * The `ui-check` section list and its `--section` filter, pure.
 *
 * The list is the contract for both halves of the flag: `--list` prints it and
 * `--section` selects from it. It lives here rather than beside the call sites so
 * a test can pin the filter against the titles the suite really walks.
 *
 * Matching is whole-title on purpose. Substring matching let `--section settings`
 * select the two titles that happen to contain the word, skip the rest, and print
 * `✓ ui-check passed` — a filter that meant the Settings bodies and measured two
 * other things is worse than no filter, because the green reads as proof
 * (reflection r133, 2026-12-13: a `flow verify` step recorded it green).
 */

/**
 * The section titles, in the order the suite walks them.
 *
 * Derived from the two viewport widths rather than written out, because four titles
 * name their viewport in the title itself and a title that lies about what it
 * measures is worse than no filter. Hand-kept in order rather than collected from
 * the call sites, because `--list` must answer without launching a browser; the
 * verdict compares this list against what actually ran, so a renamed section fails
 * the next run instead of turning `--section` into a filter that matches nothing.
 */
export function sectionTitles(phoneWidth: number, desktopWidth: number): string[] {
  return [
    `Phone (${phoneWidth}px)`,
    `Desktop (${desktopWidth}px)`,
    "Activity indicators",
    "Context gauge",
    "Enter on a touch device",
    "Settings deep link",
    "About update row",
    "Image generation settings",
    "Providers & models",
    "ChatGPT plan provider",
    "Memory link graph",
    "Form controls share one height",
    "Tasks pane bar holds verbs",
    "Sidebar conversation menu",
    "Delete conversation",
    "Agent model sheet",
    "Remote pi runs (seeded)",
    `Skill reader (${phoneWidth} and ${desktopWidth})`,
  ];
}

/**
 * The one name a filter may use for a title: the whole title, or the part before its
 * parenthetical. `Phone` stands for `Phone (390px)` and `Skill reader` for
 * `Skill reader (390 and 1200)`, which is how a driver names a section after reading
 * `--list` or a failing assertion's own prefix; the parenthetical is the viewport,
 * not the name.
 */
export function sectionName(title: string): string {
  const cut = title.indexOf(" (");
  return (cut === -1 ? title : title.slice(0, cut)).trim().toLowerCase();
}

/** The titles a filter selects, in suite order. An empty filter selects everything. */
export function matchedSections(filters: string[], titles: string[]): string[] {
  const needles = filters.map((f) => f.trim().toLowerCase()).filter((f) => f !== "");
  if (needles.length === 0) return [...titles];
  return titles.filter(
    (title) => needles.includes(title.trim().toLowerCase()) || needles.includes(sectionName(title)),
  );
}

/** The filter entries that name no section — the mistake, named before it runs. */
export function unmatchedFilters(filters: string[], titles: string[]): string[] {
  const known = new Set<string>();
  for (const title of titles) {
    known.add(title.trim().toLowerCase());
    known.add(sectionName(title));
  }
  return filters.map((f) => f.trim().toLowerCase()).filter((f) => f !== "" && !known.has(f));
}
