import { type ReactNode, useCallback, useEffect, useState } from "react";
import type { Component } from "../lib/protocol.ts";
import { identityLabel, SIGNIN_LABELS, type Signin } from "../lib/signin.ts";
import { ago } from "../lib/timestamps.ts";
import {
  checkForUpdatesNow,
  fetchUpdateStatus,
  saveUpdateCheckEnabled,
  type UpdateStatus,
} from "../lib/updates.ts";
import { ToggleRow } from "./MenuRow.tsx";
import { toast } from "./Toast.tsx";

interface Props {
  user: { email: string } | null;
  signin: Signin;
  /** This build's release tag from `/api/status`; absent on an untagged dev run. */
  version?: string;
  /** This deployment's components with their versions, from `/api/status`. */
  components?: Component[];
}

/**
 * Settings → About: what this deployment is, what it runs, and whether something
 * newer has been released.
 *
 * It is a fact sheet, so the version rows come from `/api/status` and are rendered
 * as given — the BFF decides which of them exist, because it knows which profile
 * tokens are on and what the app-server image really holds (`bff/src/deployment.ts`).
 *
 * The one control here is the update check's switch, and the one thing the pane
 * cannot know on its own is whether a newer release exists, so it asks the BFF
 * (`bff/src/updates/`), which asks GitHub at most every few hours. The answer is
 * reported and never acted on: upgrading is `scripts/update-prod.sh` on the host,
 * and a container cannot recreate the stack it is running in.
 */
export function AboutSection({ user, signin, version, components }: Props) {
  const [updates, setUpdates] = useState<UpdateStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    let alive = true;
    void fetchUpdateStatus()
      .then((status) => {
        if (alive) setUpdates(status);
      })
      .catch(() => {
        // No answer is an answer: the row simply does not appear. About is reached
        // to read a version, and a dead update route must not blank the pane.
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const recheck = useCallback(async () => {
    setChecking(true);
    try {
      const answer = await checkForUpdatesNow();
      setUpdates(answer);
      // The throttle can answer a press from the cache; saying so is the only way
      // the button tells the truth about whether GitHub was asked.
      if (!answer.asked) {
        toast(
          answer.checked_at
            ? `Already asked ${ago(answer.checked_at)}. Give it a few minutes.`
            : "Nothing has been asked yet to re-ask.",
        );
      }
    } catch (error) {
      toast(
        `Could not ask GitHub: ${error instanceof Error ? error.message : String(error)}`,
        "bad",
      );
    } finally {
      setChecking(false);
    }
  }, []);

  const toggle = useCallback(async (next: boolean) => {
    setChecking(true);
    try {
      setUpdates(await saveUpdateCheckEnabled(next));
    } catch (error) {
      toast(`Could not save: ${error instanceof Error ? error.message : String(error)}`, "bad");
    } finally {
      setChecking(false);
    }
  }, []);

  const rows: [string, ReactNode][] = [
    ["Signed in as", identityLabel(user?.email ?? null) ?? "—"],
    ["Sign-in", SIGNIN_LABELS[signin]],
    ["lettuce", version ?? "—"],
  ];
  // Until the first answer arrives there is nothing to show, so the row says what
  // is happening rather than leaving a hole for the length of a slow request.
  const shown =
    updatingRow(updates, checking) ??
    (loading
      ? { row: "checking…" as ReactNode, note: "asking GitHub now", checkable: false }
      : null);
  if (shown) rows.push(["Update", shown.row]);

  return (
    <>
      <ul className="list">
        {rows.map(([label, value]) => (
          <li key={label} className="row-between pad">
            <span className="muted">{label}</span>
            <span>{value}</span>
          </li>
        ))}
      </ul>
      {shown?.note ? (
        <UpdateNote
          text={shown.note}
          checking={checking}
          checkable={shown.checkable}
          onCheck={recheck}
        />
      ) : null}

      {/* What this deployment runs. The BFF decides which rows exist — it knows
          which profile tokens are on and what the app-server image really has —
          so this renders the list as given. */}
      {components && components.length > 0 ? (
        <>
          <p className="section-note">Components</p>
          <ul className="list">
            {components.map((component) => (
              <li key={component.name} className="row-between pad">
                <span className="muted">{component.name}</span>
                <span>{component.version}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {/* Both the row and its switch speak for a setting, so neither renders without
          an answer to speak from: a BFF that will not answer shows the fact sheet and
          says nothing about updates, rather than claiming a switch is on. */}
      {updates ? (
        <>
          <p className="section-note">Update check</p>
          <div className="pad-x">
            <ToggleRow
              title="Ask GitHub for a newer release"
              description="One request every six hours at most; nothing is downloaded. Off, the row above is gone."
              checked={updates.enabled}
              disabled={checking}
              onChange={(next) => void toggle(next)}
            />
          </div>
        </>
      ) : loading ? (
        <p className="section-note">Update check</p>
      ) : null}
    </>
  );
}

/**
 * What each state the BFF can answer is worth in the pane: the word in the row, the
 * line under it, and whether `Check now` would accomplish anything. A build with no
 * release tag has no action — asking again answers the same — and `off` has no row.
 */
const STATES: Record<
  Exclude<UpdateStatus["state"], "off">,
  { word: string; checkable: boolean; note: "age" | string }
> = {
  available: { word: "available", checkable: true, note: "age" },
  current: { word: "up to date", checkable: true, note: "age" },
  unreachable: { word: "couldn't check", checkable: true, note: "age" },
  unknown: { word: "couldn't check", checkable: true, note: "age" },
  development: {
    word: "development build",
    checkable: false,
    note: "no release tag to compare, so nothing is asked",
  },
};

function updatingRow(
  updates: UpdateStatus | null,
  checking: boolean,
): { row: ReactNode; note: string; checkable: boolean } | null {
  if (!updates?.enabled) return null;
  if (checking) return { row: "checking…", note: "asking GitHub now", checkable: false };
  if (updates.state === "off") return null;
  const shown = STATES[updates.state];
  const note = shown.note === "age" ? ageNote(updates) : shown.note;
  if (updates.state !== "available") return { row: shown.word, note, checkable: shown.checkable };
  // The one state worth a link: the release page is where the answer to "should I?" is.
  return {
    row: updates.url ? (
      <a className="link" href={updates.url} target="_blank" rel="noreferrer">
        {updates.latest} {shown.word}
      </a>
    ) : (
      `${updates.latest} ${shown.word}`
    ),
    note,
    checkable: shown.checkable,
  };
}

function ageNote(updates: UpdateStatus): string {
  return updates.checked_at ? `checked ${ago(updates.checked_at)}` : "not checked yet";
}

/** The age of the last attempt and the way to make it younger. */
function UpdateNote({
  text,
  checking,
  checkable,
  onCheck,
}: {
  text: string;
  checking: boolean;
  checkable: boolean;
  onCheck: () => void;
}) {
  return (
    <div className="pad-x">
      <div className="row-between">
        <span className="muted small">{text}</span>
        {checkable ? (
          <button
            type="button"
            className="button ghost compact"
            disabled={checking}
            onClick={onCheck}
          >
            Check now
          </button>
        ) : null}
      </div>
    </div>
  );
}
