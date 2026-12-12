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
import { Icon } from "./Icon.tsx";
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
 * Everything the update check has to say fits in one row of that sheet: its answer,
 * the way to ask again, and the switch that turns it on, because the answer, the
 * age line and the switch each in a row of their own cost the pane four rows to
 * state one fact. The answer is the newest tag when there is a newer one — a link to
 * that release, and nothing beside it — and a word for every other case; a switched-off
 * check says nothing in words at all, since the box is the whole statement. The age of
 * the answer is the button's tooltip, and a press the throttle answered from the cache
 * says it out loud. The answer is reported and never acted on: upgrading is
 * `scripts/update.sh` on the host, and a container cannot recreate the stack it is
 * running in.
 */
export function AboutSection({ user, signin, version, components }: Props) {
  const [updates, setUpdates] = useState<UpdateStatus | null>(null);
  const [loading, setLoading] = useState(true);
  /** Which press is in flight: a check asks GitHub, a save only writes the switch. */
  const [busy, setBusy] = useState<"check" | "save" | null>(null);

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
    setBusy("check");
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
      setBusy(null);
    }
  }, []);

  const toggle = useCallback(async (next: boolean) => {
    setBusy("save");
    try {
      setUpdates(await saveUpdateCheckEnabled(next));
    } catch (error) {
      toast(`Could not save: ${error instanceof Error ? error.message : String(error)}`, "bad");
    } finally {
      setBusy(null);
    }
  }, []);

  const rows: [string, ReactNode][] = [
    ["Signed in as", identityLabel(user?.email ?? null) ?? "—"],
    ["Sign-in", SIGNIN_LABELS[signin]],
    ["lettuce", version ?? "—"],
  ];
  // One row, and only once there is an answer to speak from: a BFF that will not
  // answer shows the fact sheet and says nothing about updates, rather than
  // claiming a switch is on. Until the first answer arrives the row says what is
  // happening, so a slow request is not a hole in the sheet.
  const update = updates ? updateAnswer(updates, busy === "check") : loading ? PENDING : null;

  return (
    <>
      <section className="pane-section">
        <p className="pane-section-title">This install</p>
        <ul className="list">
          {rows.map(([label, value]) => (
            <li key={label} className="row-between pad">
              <span className="muted">{label}</span>
              <span>{value}</span>
            </li>
          ))}
          {update ? (
            <li className="row-between pad update-row">
              <span className="muted">Update</span>
              <span className="update-tail">
                <span className="update-value">
                  {typeof update.answer === "string" ? (
                    <span className="update-state">{update.answer}</span>
                  ) : (
                    update.answer
                  )}
                </span>
                {update.askable ? (
                  <button
                    type="button"
                    className="button ghost compact"
                    disabled={busy !== null}
                    title={update.age ?? undefined}
                    onClick={() => void recheck()}
                  >
                    Check now
                  </button>
                ) : null}
                {update.enabled === null ? null : (
                  /* The switch is a box, not a checkbox: the app draws its own boxes and
                   says their state with aria-pressed, as the menu rows and the tools
                   chips do — `role="checkbox"` on a button is what Biome's
                   useSemanticElements refuses, and the platform box is what the app
                   exists not to render. */
                  <button
                    type="button"
                    className="update-switch"
                    aria-pressed={update.enabled}
                    aria-label={SWITCH_LABEL}
                    title={`${SWITCH_LABEL} — ${SWITCH_HINT}`}
                    disabled={busy !== null}
                    onClick={() => void toggle(!update.enabled)}
                  >
                    <span
                      className={`menu-row-box${update.enabled ? " on" : ""}`}
                      aria-hidden="true"
                    >
                      {update.enabled ? <Icon name="check" /> : null}
                    </span>
                  </button>
                )}
              </span>
            </li>
          ) : null}
        </ul>
      </section>

      {/* What this deployment runs. The BFF decides which rows exist — it knows
          which profile tokens are on and what the app-server image really has —
          so this renders the list as given. */}
      {components && components.length > 0 ? (
        <section className="pane-section">
          <p className="pane-section-title">Components</p>
          <ul className="list">
            {components.map((component) => (
              <li key={component.name} className="row-between pad">
                <span className="muted">{component.name}</span>
                <span>{component.version}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

const SWITCH_LABEL = "Ask GitHub for a newer release";
const SWITCH_HINT = "one request every six hours at most; nothing is downloaded";

/** What the one row says, and what it offers to do about it. */
interface UpdateRow {
  /** The answer: the newer tag as a link, a word, or nothing when the check is off. */
  answer: ReactNode;
  /** Whether `Check now` could accomplish anything. */
  askable: boolean;
  /** The switch's state, or null while nothing has been said about it. */
  enabled: boolean | null;
  /** How old the answer is, which is the button's tooltip and the toast's first words. */
  age: string | null;
}

/** The first request is on its way, and its answer has not said anything yet. */
const PENDING: UpdateRow = { answer: "checking…", askable: false, enabled: null, age: null };

/**
 * What each state the BFF can answer is worth in the row: the word (or the linked
 * tag), whether `Check now` would accomplish anything, and how old the answer is.
 * A build with no release tag has no action — asking answers the same — and neither
 * does off: the BFF reports `off` even to a forced read, so the row offers the box
 * and nothing else.
 */
function updateAnswer(updates: UpdateStatus, asking: boolean): UpdateRow {
  const age = updates.checked_at ? `checked ${ago(updates.checked_at)}` : null;
  if (!updates.enabled || updates.state === "off") {
    return { answer: null, askable: false, enabled: false, age };
  }
  if (asking) return { answer: "checking…", askable: false, enabled: true, age };
  if (updates.state === "development") {
    return { answer: "development build", askable: false, enabled: true, age };
  }
  if (updates.state === "available" && updates.latest) {
    const tag = updates.latest;
    return {
      // The one state worth a link: the release page is where the answer to "should I?" is.
      answer: updates.url ? (
        <a className="link inline" href={updates.url} target="_blank" rel="noreferrer" title={tag}>
          {tag}
        </a>
      ) : (
        tag
      ),
      askable: true,
      enabled: true,
      age,
    };
  }
  // `unreachable` and `unknown` keep the last answer rather than blanking it, but the
  // word says it may be stale; an `available` with no tag to name is the same case.
  return {
    answer: updates.state === "current" ? "up to date" : "couldn't check",
    askable: true,
    enabled: true,
    age,
  };
}
