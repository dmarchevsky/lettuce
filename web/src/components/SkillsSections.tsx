import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../lib/errors.ts";
import {
  fetchSkills,
  groupSkills,
  type SkillList,
  type SkillSource,
  type SkillSummary,
  summarizeSkills,
} from "../lib/skills.ts";
import type { SessionApi } from "../state/use-session.ts";
import { Icon } from "./Icon.tsx";
import { SkillReader } from "./SkillReader.tsx";

/**
 * The skills one agent can load, from the BFF rather than device status:
 * upstream only reports skills on a live conversation runtime, which is evicted
 * between turns (see bff/src/skills/). `version` moves on every skills_updated
 * frame — an agent's own shell can enable or disable a skill too.
 */
function useSkillList(
  session: SessionApi,
  agentId: string | null,
  cwd: string | null,
  version: number,
) {
  const [list, setList] = useState<SkillList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!agentId) return;
    setLoading(true);
    try {
      setList(await fetchSkills(agentId, cwd));
      setError("");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [agentId, cwd]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the refresh trigger
  useEffect(() => {
    if (session.ready) void load();
  }, [session.ready, load, version]);

  return { list, loading, error, load };
}

interface AgentSkillsProps {
  session: SessionApi;
  agentId: string | null;
  cwd: string | null;
  version: number;
  /** Adding or removing a skill for every agent lives in global Settings. */
  onOpenGlobal: () => void;
}

/** Agent → Skills: every skill this agent sees, from every scope. Read-only. */
export function AgentSkills({ session, agentId, cwd, version, onOpenGlobal }: AgentSkillsProps) {
  const { list, loading, error, load } = useSkillList(session, agentId, cwd, version);
  /** Bundled is long and rarely what you came for, so it starts closed. */
  const [collapsed, setCollapsed] = useState<Set<SkillSource>>(() => new Set(["bundled"]));
  /** One reader at a time, whichever row was pressed last. */
  const [reading, setReading] = useState<SkillSummary | null>(null);

  const toggleGroup = (source: SkillSource) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(source)) next.delete(source);
      else next.add(source);
      return next;
    });

  const skills = list?.skills ?? [];

  return (
    <>
      <div className="pane-bar">
        <span className="spacer" />
        <span className="muted small">
          {agentId ? (list ? summarizeSkills(skills) : "Loading skills…") : "Pick an agent first"}
        </span>
        <button
          type="button"
          className="link"
          disabled={loading || !agentId}
          onClick={() => void load()}
          title="Refresh skills"
          aria-label="Refresh skills"
        >
          <Icon name="refresh" />
        </button>
      </div>
      {error ? (
        <p className="warning small" role="alert">
          <span>{error}</span>
        </p>
      ) : null}

      {groupSkills(skills).map((group) => {
        const open = !collapsed.has(group.source);
        return (
          <section key={group.source} className="skill-group">
            <button
              type="button"
              className="tool-head skill-group-head"
              aria-expanded={open}
              onClick={() => toggleGroup(group.source)}
            >
              <span className="tag">
                {group.label} ({group.skills.length})
              </span>
              <span className="muted small skill-group-hint">{group.hint}</span>
              <Icon name={open ? "chevron-down" : "chevron-right"} />
            </button>
            {open ? (
              <ul className="list compact skill-list">
                {group.skills.map((skill) => (
                  <SkillRow key={skill.id} skill={skill} onRead={() => setReading(skill)} />
                ))}
              </ul>
            ) : null}
          </section>
        );
      })}

      <SkillErrors list={list} />

      {reading && agentId ? (
        <SkillReader skill={reading} agentId={agentId} cwd={cwd} onClose={() => setReading(null)} />
      ) : null}

      <p className="section-note">Installing for this agent</p>
      <p className="muted small pad">
        The browser has no shell, so ask the agent in Chat to clone it into its working directory:
      </p>
      <pre className="tool-args pad-x">
        Clone https://github.com/me/my-skill into .agents/skills/my-skill in your working directory.
      </pre>
      <p className="muted small pad">
        Global skills are shared by every agent, and are enabled and disabled in{" "}
        <button type="button" className="link inline" onClick={onOpenGlobal}>
          Settings → Global skills
        </button>
        .
      </p>
    </>
  );
}

interface GlobalSkillsProps {
  session: SessionApi;
  /**
   * `/api/skills` resolves one agent's view; the global scope is the same for
   * every agent, so any agent will do. A global skill a project or agent skill
   * of the same name overrides is not listed.
   */
  agentId: string | null;
  cwd: string | null;
  version: number;
}

/** Settings → Global skills: the `/root/.letta/skills` links, for every agent. */
export function GlobalSkills({ session, agentId, cwd, version }: GlobalSkillsProps) {
  const { list, loading, error, load } = useSkillList(session, agentId, cwd, version);
  const [status, setStatus] = useState("");
  const [path, setPath] = useState("");
  const [reading, setReading] = useState<SkillSummary | null>(null);

  /**
   * `skill_enable` does exactly one thing: symlink the directory it is given
   * into `/root/.letta/skills`, which is the GLOBAL scope — every agent, every
   * conversation. There is no protocol command for any narrower scope, so the
   * label says global rather than pretending otherwise.
   */
  const enable = async () => {
    const skillPath = path.trim();
    if (!skillPath) return;
    setStatus(`Enabling ${skillPath}…`);
    try {
      const response = await session.request<{ success?: boolean; error?: string }>(
        "skill_enable",
        { skill_path: skillPath },
      );
      if (response?.success === false) {
        setStatus(response.error ?? "Failed");
        return;
      }
      setStatus("Enabled for every agent.");
      setPath("");
      void load();
    } catch (cause) {
      setStatus(errorMessage(cause));
    }
  };

  // `skill_disable` takes the symlink's name in /root/.letta/skills and refuses
  // anything that is not a symlink — so only linked global skills offer it.
  const disable = async (skill: SkillSummary) => {
    if (!skill.link) return;
    setStatus(`Disabling ${skill.name}…`);
    try {
      const response = await session.request<{ success?: boolean; error?: string }>(
        "skill_disable",
        { name: skill.link },
      );
      if (response?.success === false) {
        setStatus(response.error ?? "Failed");
        return;
      }
      setStatus("");
      void load();
    } catch (cause) {
      setStatus(errorMessage(cause));
    }
  };

  const global = (list?.skills ?? []).filter((skill) => skill.source === "global");

  /** The one sentence the Installed group says while it has no rows. */
  const empty = !agentId
    ? "Create an agent to list skills."
    : !list
      ? "Loading skills…"
      : "No skill is enabled for every agent yet.";

  return (
    <>
      {/* The bar is verbs only: a count says what a list below it is, so it lives in
          that list's title. */}
      <div className="pane-bar">
        <span className="spacer" />
        <button
          type="button"
          className="link"
          disabled={loading || !agentId}
          onClick={() => void load()}
          title="Refresh skills"
          aria-label="Refresh skills"
        >
          <Icon name="refresh" />
        </button>
      </div>
      {status ? (
        <p className="pane-status" role="status">
          {status}
        </p>
      ) : null}
      {error ? (
        <p className="warning small" role="alert">
          <span>{error}</span>
        </p>
      ) : null}

      <section className="pane-section">
        <p className="pane-section-title">
          Installed{list ? <span className="count">{global.length}</span> : null}
        </p>
        {global.length > 0 ? (
          <ul className="list compact skill-list">
            {global.map((skill) => (
              <SkillRow
                key={skill.id}
                skill={skill}
                onRead={() => setReading(skill)}
                onDisable={() => void disable(skill)}
              />
            ))}
          </ul>
        ) : (
          <ul className="list">
            <li className="muted pad">{empty}</li>
          </ul>
        )}

        <SkillErrors list={list} />

        {reading && agentId ? (
          <SkillReader
            skill={reading}
            agentId={agentId}
            cwd={cwd}
            onClose={() => setReading(null)}
          />
        ) : null}
      </section>

      <section className="pane-section">
        <p className="pane-section-title">Enable for every agent</p>
        <p className="section-copy">
          Links a directory under <code>/work</code> that contains a <code>SKILL.md</code> into{" "}
          <code>/root/.letta/skills</code>. The files stay where they are, so edits to them take
          effect on the agent's next turn. Disable removes only the link.
        </p>
        <div className="pad-x">
          <label className="field">
            Skill directory
            <input
              value={path}
              placeholder="/work/shared-skills/my-skill"
              onChange={(event) => setPath(event.target.value)}
            />
          </label>
          <div className="button-row">
            <button
              type="button"
              className="button"
              disabled={!path.trim()}
              onClick={() => void enable()}
            >
              Enable globally
            </button>
          </div>
        </div>
      </section>

      <section className="pane-section">
        <p className="pane-section-title">Installing from git</p>
        <p className="section-copy">
          The browser has no shell, so ask an agent in Chat to clone it outside any one agent's
          directory, then enable that path above:
        </p>
        <pre className="tool-args pad-x">
          Clone https://github.com/me/my-skill into /work/shared-skills/my-skill.
        </pre>
      </section>
    </>
  );
}

function SkillErrors({ list }: { list: SkillList | null }) {
  if (!list || list.errors.length === 0) return null;
  return (
    <p className="warning small">
      {list.errors.length} skill file{list.errors.length === 1 ? "" : "s"} could not be read:{" "}
      {list.errors.map((error) => `${error.path} (${error.message})`).join("; ")}
    </p>
  );
}

/**
 * One skill: name and a one-line description, and the row itself opens the file.
 *
 * The row used to expand to show the unclamped description and the directory. The reader shows both of those
 * and the body as well, so the expansion was a second, weaker copy of the same verb in the same tap target;
 * the chevron is now permanent and means only "opens". `Disable` stays a sibling button, so the two verbs
 * never share a press.
 */
function SkillRow({
  skill,
  onDisable,
  onRead,
}: {
  skill: SkillSummary;
  onDisable?: () => void;
  onRead: () => void;
}) {
  const badges = [
    ...(skill.overrides?.length ? [`overrides ${skill.overrides.join(", ")}`] : []),
    ...(skill.managedBy ? [`managed by ${skill.managedBy}`] : []),
  ];

  return (
    <li className="skill-item">
      <div className="skill-row">
        <button
          type="button"
          className="skill-main"
          onClick={onRead}
          title={`Read ${skill.name}'s SKILL.md`}
        >
          <span className="skill-title">
            <strong>{skill.name}</strong>
            {badges.map((badge) => (
              <span key={badge} className="tag muted">
                {badge}
              </span>
            ))}
            <Icon name="chevron-right" className="chevron" />
          </span>
          <span className="skill-desc muted">{skill.description}</span>
        </button>
        {onDisable && skill.link && !skill.managedBy ? (
          <button type="button" className="link danger" onClick={onDisable}>
            Disable
          </button>
        ) : null}
      </div>
    </li>
  );
}
