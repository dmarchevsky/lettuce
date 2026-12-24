import { useState } from "react";
import { useBackToClose } from "../state/use-back-to-close.ts";
import type { PendingApproval } from "../state/use-conversation.ts";

interface Props {
  approval: PendingApproval;
  onRespond: (requestId: string, approve: boolean, reason?: string) => void;
  /**
   * How many approvals are queued behind this one. The sheet shows one at a time, so a script that
   * wants six writes raises six prompts and the person answering has no way to see that coming.
   */
  waiting?: number;
}

interface DiffHunkLine {
  type: "context" | "add" | "remove";
  content: string;
}

function DiffView({ diffs }: { diffs: unknown[] }) {
  return (
    <>
      {diffs.map((raw, index) => {
        const diff = raw as {
          mode?: string;
          fileName?: string;
          hunks?: { lines?: DiffHunkLine[] }[];
          reason?: string;
        };
        return (
          // A diff carries no id, and its position in the list is its identity.
          // biome-ignore lint/suspicious/noArrayIndexKey: no id to key on; the list is never reordered
          <div className="diff" key={`${diff.fileName ?? "diff"}-${index}`}>
            <div className="diff-file">{diff.fileName ?? "(file)"}</div>
            {diff.mode === "advanced" && Array.isArray(diff.hunks) ? (
              <pre>
                {diff.hunks.flatMap((hunk, hunkIndex) =>
                  (hunk.lines ?? []).map((line, lineIndex) => (
                    // The diff body is one fixed sequence of lines; nothing is
                    // inserted into it while it is on screen.
                    // biome-ignore lint/suspicious/noArrayIndexKey: positional by nature, static while rendered
                    <span className={`dl ${line.type}`} key={`${hunkIndex}-${lineIndex}`}>
                      {line.type === "add" ? "+" : line.type === "remove" ? "-" : " "}
                      {line.content}
                      {"\n"}
                    </span>
                  )),
                )}
              </pre>
            ) : (
              <p className="muted">{diff.reason ?? "No preview available"}</p>
            )}
          </div>
        );
      })}
    </>
  );
}

/** What the queue line says: one more, or several, without reading like a machine. */
function waitingLine(waiting: number): string {
  return waiting === 1
    ? "1 more approval is waiting after this one."
    : `${waiting} more approvals are waiting after this one.`;
}

/**
 * The lines of an upstream-written preview, when the input is exactly one.
 *
 * `TrustWorkspace` (letta-code 0.34.113) takes no arguments; upstream puts the on-disk
 * settings preview — the whole thing the person is deciding on — in `input` as
 * `{ description }`. A JSON block quotes every line and escapes every newline, so
 * that preview renders as the text it was written as instead. Anything else keeps
 * the JSON block.
 */
function previewLines(input: unknown): string[] | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const entries = Object.entries(input);
  const only = entries.length === 1 ? entries[0] : undefined;
  if (!only || only[0] !== "description") return null;
  return typeof only[1] === "string" ? only[1].split("\n") : null;
}

/**
 * A tool approval — the `control_request` that a mid-approval-mode call raises.
 *
 * Structured questions are NOT here: since letta-code 0.34.1 `AskUserQuestion`
 * is asynchronous (an immediate receipt, answered from the transcript via
 * `QuestionCard`), and upstream no longer classifies it as an interactive
 * approval at all. An `AskUserQuestion` approval frame can therefore no longer
 * reach this sheet.
 *
 * Undismissable on purpose, and that is what the origin line is for: an approval has to be answered,
 * so this card is the only place anyone can learn what it is answering.
 */
export function ApprovalSheet({ approval, onRespond, waiting = 0 }: Props) {
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState("");
  // A diff already shows what a call would change; a lone `description` shows what a
  // no-argument ask would enable. Both replace the JSON; neither sits beside it.
  const preview = approval.diffs.length === 0 ? previewLines(approval.input) : null;
  // Undismissable by design — an approval has to be answered. Back is
  // swallowed so it neither hides the prompt nor exits the app beneath it.
  useBackToClose(() => false);

  return (
    <div className="sheet">
      <div className="sheet-panel sheet-spacious" role="dialog" aria-modal="true">
        <header className="sheet-head">
          <h2>Approve {approval.toolName}?</h2>
        </header>
        <div className="sheet-body">
          {approval.fromScript || waiting > 0 ? (
            <p className="approval-origin">
              {approval.fromScript ? (
                <>
                  <span className="tag">Code Mode script</span>
                  <span>
                    asked for while a script is running — it is not a step of its own in the
                    transcript.
                  </span>
                </>
              ) : null}
              {waiting > 0 ? <span className="waiting">{waitingLine(waiting)}</span> : null}
            </p>
          ) : null}

          {approval.blockedPath ? (
            <p className="warning small">
              Blocked path: <code>{approval.blockedPath}</code>
            </p>
          ) : null}

          {approval.diffs.length > 0 ? (
            <DiffView diffs={approval.diffs} />
          ) : preview ? (
            <div className="approval-preview">
              {preview.map((line, index) => (
                // The preview is one fixed block of upstream text; its line order is
                // its identity and nothing inserts into it while it is on screen.
                // biome-ignore lint/suspicious/noArrayIndexKey: positional by nature, static while rendered
                <p key={index}>{line}</p>
              ))}
            </div>
          ) : (
            <pre className="tool-args">{JSON.stringify(approval.input, null, 2)}</pre>
          )}

          {approval.suggestions.length > 0 ? (
            <ul className="suggestions">
              {approval.suggestions.map((suggestion) => (
                <li key={suggestion.id}>{suggestion.text}</li>
              ))}
            </ul>
          ) : null}

          {denying ? (
            <textarea
              className="textarea-tall"
              placeholder="Why? (optional — the agent sees this)"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          ) : null}
        </div>

        <div className="sheet-actions">
          {denying ? (
            <>
              <button type="button" className="button ghost" onClick={() => setDenying(false)}>
                Back
              </button>
              <button
                type="button"
                className="button danger"
                onClick={() => onRespond(approval.requestId, false, reason.trim() || undefined)}
              >
                Deny
              </button>
            </>
          ) : (
            <>
              <button type="button" className="button ghost" onClick={() => setDenying(true)}>
                Deny
              </button>
              <button
                type="button"
                className="button"
                onClick={() => onRespond(approval.requestId, true)}
              >
                Approve
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
