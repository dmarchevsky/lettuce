# cross-agent-routing Specification

## Purpose

This install holds several agents, each with its own persona, memory, model and per-agent tool access, and one
of them may be the one the user actually talks to. This capability is an agent putting a job on **another**
agent of its own choosing and getting the result back into its own conversation, and the shipped global skill
that tells every agent when that is the right move and how to write the hand-off so a specialist who shares no
context with it can still finish the job. It uses upstream's own machinery — `Agent`/`launch_subagent` with
`agent_id`, `SendAgentMessage`, and the completion notification queued to the caller's scope — and adds no
protocol command, no BFF endpoint and no setting.

## Requirements

### Requirement: An agent can put a job on another agent and have its report come back

An agent SHALL be able to start a fresh conversation with an existing agent of this install by `agent_id` and
be woken in its **own** conversation with that agent's final report, with no browser and no second chat open.
The dispatched agent SHALL keep its own identity — its persona, memory, model and per-agent tool access — and
SHALL NOT be tagged as a child of the caller.

#### Scenario: Hand off and carry on

- **WHEN** an agent starts a job for another agent with the `Agent` tool and that agent's `agent_id`
- **THEN** it gets a receipt naming the conversation it started, keeps working or answers the user meanwhile,
  and does not poll or sleep waiting for it

#### Scenario: The report arrives where the user is

- **WHEN** the dispatched agent finishes, minutes later, with no browser open anywhere
- **THEN** the caller's conversation receives a task notification naming the status and carrying the report, and
  the caller can pass it on in its next message

#### Scenario: The specialist stays itself

- **WHEN** the dispatched agent's own conversation list is opened in the app
- **THEN** the job appears as a new conversation **of that agent**, answered in its own voice with its own memory
  and its own tool access, not as a subagent under the caller

#### Scenario: Follow-up work on the same job

- **WHEN** the caller has more to ask about a job that already ran
- **THEN** it sends it with `SendAgentMessage` to that `agent_id` and the full conversation id from the receipt,
  resuming the same thread with what it already found

### Requirement: The other agents are discoverable from inside the container

An agent SHALL be able to list the agents of this install — id, name and description — from its own shell, with
no new tooling, so a hand-off can be chosen by what an agent is for rather than by a hardcoded id.

#### Scenario: Pick a specialist by what it is called

- **WHEN** an agent runs `letta agents list` in its shell
- **THEN** it gets the agents of this install as JSON with `id`, `name` and `description`, and can narrow the
  search with `--query <text>`

#### Scenario: Nothing fits

- **WHEN** no listed agent fits the request, or the command is unavailable in that shell
- **THEN** the agent says so and asks the user which agent to use, rather than inventing an id or quietly doing
  the job itself

### Requirement: How to delegate is a shipped global skill, not a per-agent note

The rules for handing work to another agent SHALL ship under `docker/agent-skills/` and reach every agent
through the existing global-skills install, so a deploy or an app-server restart leaves the shipped version in
place, and the skill SHALL be conditional — written for an agent that may or may not be the one the user is
talking to.

#### Scenario: The skill reaches the agents

- **WHEN** the BFF connects to an app-server
- **THEN** `delegating-to-other-agents` is written into `/root/.letta/skills` beside the other shipped skills and
  is listed as managed by this app, so it cannot be disabled from Settings

#### Scenario: The hand-off prompt has to stand alone

- **WHEN** the skill tells an agent what to put in a hand-off prompt
- **THEN** it requires the job, the facts the user did not say out loud, what "done" means, what to report, and an
  explicit "do not ask questions — state your assumptions in the report", because a question the specialist asks
  reaches nobody

#### Scenario: The wrong tool for the job

- **WHEN** an agent reaches for a coding-CLI hand-off to delegate to a Letta agent, or for `Agent` to start Codex
- **THEN** the skill names the split: `Agent` is for a Letta agent, `Handoff` is for the coding CLIs, and a
  follow-up to either goes through `SendAgentMessage`
