/**
 * One skill's own file, read in place of guessing from its front matter.
 *
 * The body is markdown, so it is rendered with the app's own renderer on the file-preview surface —
 * `.md-document` inside a `fill size="spacious"` sheet, which is exactly how FileViewer shows a markdown file
 * and why `.sheet-panel.fill .md-document` is already the sheet's one scroll region. The scope and the
 * directory stay pinned above that region: which skill you are reading is the one thing that must not scroll
 * away.
 *
 * The front matter is *not* handed to the renderer — a leading `---` fence renders as two thematic breaks
 * around a YAML paragraph — it arrives from the BFF as ordered pairs and renders as metadata. Pairs, not a
 * chosen subset: a key the app does not know about is still part of the file.
 *
 * Read-only by construction: the route it calls takes an id and a source, never a path, and has no write twin.
 */
import { useEffect, useState } from "react";
import { formatBytes } from "../lib/download.ts";
import { errorMessage } from "../lib/errors.ts";
import {
  fetchSkillContent,
  SKILL_SCOPES,
  type SkillContent,
  type SkillSummary,
  skillDir,
} from "../lib/skills.ts";
import { Icon } from "./Icon.tsx";
import { Markdown } from "./Markdown.tsx";
import { Sheet } from "./Sheet.tsx";

const SCOPE_LABEL = new Map(SKILL_SCOPES.map((scope) => [scope.source, scope.label]));

interface Props {
  skill: SkillSummary;
  agentId: string;
  cwd: string | null;
  onClose: () => void;
}

export function SkillReader({ skill, agentId, cwd, onClose }: Props) {
  const [content, setContent] = useState<SkillContent | null>(null);
  const [error, setError] = useState("");

  // The skill's identity, not its object: the list hands out a fresh object per render, and a re-render of
  // the list behind the reader must not re-read the file.
  const skillId = skill.id;
  const skillSource = skill.source;
  useEffect(() => {
    let cancelled = false;
    setContent(null);
    setError("");
    fetchSkillContent(agentId, cwd, { id: skillId, source: skillSource })
      .then((next) => {
        if (!cancelled) setContent(next);
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [skillId, skillSource, agentId, cwd]);

  // The cap is on the file, front matter included, so the sentence counts the file: "body" would promise a
  // number this answer never measured on its own.
  const status =
    content && content.truncated
      ? `Only its first ${formatBytes(content.shownBytes)} were read, of ${formatBytes(content.totalBytes)} in the file.`
      : null;

  // The strip names what was read, so it takes the path from the answer once there is one: the list row is a
  // snapshot, and a skill whose directory moved since the list was drawn is described by the file, not the row.
  const shown = content?.path ?? skill.path;

  return (
    <Sheet title={skill.name} fill size="spacious" status={status} onClose={onClose}>
      <div className="skill-doc-meta">
        <span className="tag">{SCOPE_LABEL.get(skill.source) ?? skill.source}</span>
        <code>{skillDir(shown)}</code>
      </div>
      {error ? (
        <p className="warning small">{error}</p>
      ) : content ? (
        <div className="md-document">
          {content.frontmatter.length > 0 ? (
            <dl className="skill-fm">
              {content.frontmatter.map(([key, value]) => (
                <div className="skill-fm-row" key={key}>
                  <dt>{key}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          <Markdown text={content.body} />
        </div>
      ) : (
        <p className="muted small">
          <Icon name="refresh" /> Reading {skillDir(shown)}…
        </p>
      )}
    </Sheet>
  );
}
