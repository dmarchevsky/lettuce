import { useState } from "react";
import { AgentGeneralSection } from "../components/AgentGeneralSection.tsx";
import { AgentToolsSection } from "../components/AgentToolsSection.tsx";
import { ReflectionSection } from "../components/ReflectionSection.tsx";
import { SecretsSection } from "../components/SecretsSection.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { AgentSkills } from "../components/SkillsSections.tsx";
import type { FeatureFlags } from "../lib/features.ts";
import type { AgentsApi } from "../state/use-agents.ts";
import type { SessionApi } from "../state/use-session.ts";
import { MemoryTab } from "./MemoryTab.tsx";

interface Props {
  session: SessionApi;
  agents: AgentsApi;
  /** Which shared tool families exist on this deployment, which is what decides
   * whether the Tools chip has anything to narrow. */
  features?: FeatureFlags;
  /** Reflection settings resolve against the conversation's working directory. */
  conversationId: string | null;
  /** The conversation's working directory — where project-scope skills live. */
  cwd: string | null;
  /** Changes whenever the app-server reports a skill enabled or disabled. */
  skillsVersion: number;
  /** Settings shared by every agent live behind the rail's foot cell (the phone's
   * bar slot). The Tools section names the family's own section, so this takes any
   * section id. */
  onOpenGlobalSettings: (section?: string) => void;
  /** The agent's model or thinking level was saved, which the composer shows. */
  onModelSaved: () => void;
}

export type AgentSection = "general" | "tools" | "secrets" | "reflection" | "skills" | "memory";

const SECTION_LABELS: Record<AgentSection, string> = {
  general: "General",
  tools: "Tools",
  secrets: "Secrets",
  reflection: "Reflection",
  skills: "Skills",
  memory: "Memory",
};

/**
 * Everything that belongs to the selected agent, and nothing else. Settings
 * shared by every agent (providers, web, MCP, Google, Codex, global skills) and
 * this device's notifications are in the global Settings screen — this tab used
 * to hold both, told apart only by a grey line under the chips.
 *
 * Tools is a section here and not a pane of its own for the same reason the rest
 * of them are: the record behind it is keyed by `agent_id`, so it belongs to the
 * agent, not to the navigation.
 */
export function AgentTab({
  session,
  agents,
  features,
  conversationId,
  cwd,
  skillsVersion,
  onOpenGlobalSettings,
  onModelSaved,
}: Props) {
  const [section, setSection] = useState<AgentSection>("general");
  const agentId = agents.agentId;

  // Secrets need upstream's agent management; the chip is pointless without it.
  const agentManagement = session.appServerInfo?.capabilities.agent_management ?? false;
  const visibleSections = (Object.keys(SECTION_LABELS) as AgentSection[]).filter(
    (name) => name !== "secrets" || agentManagement,
  );

  if (!agentId) {
    return (
      <div className="pane">
        <p className="muted pad">No agent selected. Pick one from the agent list.</p>
      </div>
    );
  }

  return (
    <div className="pane">
      <Segmented
        className="pane-bar section-tabs"
        label="Agent sections"
        value={section}
        options={visibleSections.map((name) => ({
          value: name,
          label: SECTION_LABELS[name],
        }))}
        onChange={setSection}
      />
      {/* No scope line here: every section below belongs to this agent alone, and
          the rail's Settings cell is the way to the shared settings. A link that
          read "Settings for every agent" above a per-agent section was read as a
          heading claiming the opposite. */}

      {section === "general" ? (
        <AgentGeneralSection
          key={agentId}
          session={session}
          agents={agents}
          agentId={agentId}
          onModelSaved={onModelSaved}
        />
      ) : null}
      {section === "tools" ? (
        <AgentToolsSection
          key={agentId}
          agents={agents}
          features={features}
          onOpenGlobalSettings={onOpenGlobalSettings}
        />
      ) : null}
      {section === "secrets" ? <SecretsSection session={session} agentId={agentId} /> : null}
      {section === "reflection" ? (
        <ReflectionSection session={session} agentId={agentId} conversationId={conversationId} />
      ) : null}
      {section === "skills" ? (
        <AgentSkills
          session={session}
          agentId={agentId}
          cwd={cwd}
          version={skillsVersion}
          onOpenGlobal={() => onOpenGlobalSettings("skills")}
        />
      ) : null}
      {/* The agent's own memory — persona.md and the rest — lives here, not in
          the tab strip: it is per-agent through and through. */}
      {section === "memory" ? (
        <MemoryTab key={agentId} session={session} agentId={agentId} />
      ) : null}
    </div>
  );
}
