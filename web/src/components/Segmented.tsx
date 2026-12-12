import type { ReactNode } from "react";

export interface SegmentedOption<T extends string> {
  value: T;
  /** What the chip says. */
  label: ReactNode;
  /**
   * Welded to the chip's left inside the same pill. One call site needs it: the
   * Agent tab's tool-family row, whose box decides allow/block — a different
   * question from "which family's pane is showing", so it stays its own press and
   * its own `aria-pressed` rather than becoming part of the choice.
   */
  attach?: ReactNode;
  disabled?: boolean;
}

interface SegmentedProps<T extends string> {
  /** The choice in force; null while nothing is chosen yet. */
  value: T | null;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  /** What the row switches ("Settings sections"), read out when the group is reached. */
  label?: string;
  /**
   * Layout from the caller, added to `.segmented` rather than wrapped in another
   * element: `pane-bar section-tabs` where the row *is* the pane's bar.
   */
  className?: string;
}

/**
 * The one view switch: a row of bordered chips, exactly one of which is current.
 *
 * Every row that switches which view is showing renders this — the Agent and
 * Settings pane bars, Memory's Tree/Graph, the avatar sheet's sources, the file
 * viewer's Preview/Edit — so one `.segmented` rule owns the look (see
 * `web/src/styles.css`, where the `.section-tabs` chip look moved).
 *
 * It is a `role="group"` of buttons marked with `aria-current="true"`, which is the
 * app's existing pick-one idiom (`MenuRow`, the rail). It is deliberately **not**
 * `role="tab"`: a tab promises `aria-selected` plus a panel wired by `aria-controls`,
 * and nothing in this app does that wiring — `AvatarSheet` claimed a bare tablist
 * with no panels until this control replaced it. `.active` goes on the same button
 * for the look, which is what the stylesheet marks and what the visual checks read.
 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: SegmentedProps<T>) {
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: Biome reads `group` as a form fieldset. It is not one: this row sits in a pane bar or a sheet body, and a fieldset would bring a legend, a border and a `disabled` that switches every chip off at once. */}
      <div
        className={className ? `segmented ${className}` : "segmented"}
        role="group"
        aria-label={label}
      >
        {options.map((option) => {
          const chip = (
            <button
              key={option.value}
              type="button"
              className={option.value === value ? "active" : undefined}
              aria-current={option.value === value ? "true" : undefined}
              disabled={option.disabled}
              onClick={() => onChange(option.value)}
            >
              {option.label}
            </button>
          );
          // The box and its chip are one pill: `.chip-pair` welds them so the box
          // reads as part of the chip rather than as a third chip.
          return option.attach ? (
            <span className="chip-pair" key={option.value}>
              {option.attach}
              {chip}
            </span>
          ) : (
            chip
          );
        })}
      </div>
    </>
  );
}
