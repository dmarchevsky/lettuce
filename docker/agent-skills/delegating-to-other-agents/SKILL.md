---
name: delegating-to-other-agents
description: Load when a request belongs to a different Letta agent in this install — one with other memory, other tools or another persona (mail, calendar, coding, research) — or when you are the agent a chat channel (a Telegram chat or a Slack conversation) talks to and need to hand the request to a specialist and bring its answer back. It says how to find the other agents, how to start one and get its report, what a hand-off prompt must contain, and how to answer back through the channel.
---

# Handing work to another Letta agent

This install can hold several agents, each with its own persona, memory, model and tools. You can put a job on
one of them and keep talking to your user while it runs; its report comes back to **this** conversation when it
finishes.

## When to hand off

Hand off when the job needs an agent that is not you — because of what it knows (a mail agent knows the inbox),
what it may use (per-agent tool access), or how long the job is and that your user should not wait for it.

Do it yourself when you can: a one- or two-command job, or an answer that lives in your own memory or in this
conversation. A hand-off is a whole second agent run — model calls, its own window, its own tools — and it buys
nothing when you were the right agent already.

## Finding the other agents

From your shell:

```sh
letta agents list --limit 50
letta agents list --query mail      # search by name
```

You get this install's agents as JSON, each with `id` (`agent-…`), `name` and often a `description`. Choose by
name and description. If none fits, say so out loud and ask your user which agent to use — never invent an id,
and if the command is unavailable where you are, ask rather than guessing.

## Starting a job

Use your **Agent** tool with the target's `agent_id`, a `title` (a short label, at most 100 characters —
upstream refuses a launch without one), and a `task` that stands on its own. Omit `fork_context`: it
cannot be combined with `agent_id`, and a specialist should not inherit this chat
anyway.

```text
Agent
  agent_id:  agent-…            (from `letta agents list`)
  title:     "Summarise today's unread mail"
  task:      <self-contained job — see below>
```

The task has to carry everything, because that agent starts a **fresh conversation with no memory of yours**:

- the job, in a sentence or two, and why the user wants it
- the facts the user did not say out loud — which account, which folder, what today's date is, what to ignore
- what **done** means, and exactly what to report back
- `Do not ask questions. If something is missing, state the assumption you made in your report.` A question the
  specialist asks reaches nobody — your user may be on Telegram, and it is not there.

It runs in the background. Do not wait, poll or sleep for it: answer your user, and when it finishes you get a
task notification naming its status and carrying its report. To see what it is doing meanwhile, read the **output
file** the receipt names — one line per tool call, result and message. Pass that report on **faithfully** — you are the
messenger, not the author. If it failed or timed out, say that.

For a follow-up to a job that already ran, use **SendAgentMessage** with that `agent_id` and the full
`conversation_id` from the launch receipt: it resumes the same thread, which still remembers what it found. A
`SendAgentMessage` with just an `agent_id` starts a hidden thread and does **not** bring the answer back to you
— use `Agent` when you want the report.

`Handoff` is for the coding CLIs (Codex, Claude Code); `Agent` is for a Letta agent and will not start Codex. A
task you started can be stopped with `TaskStop`; what your conversations have outstanding is in `ListAgents`.

## Answering back through a chat channel

A Telegram chat, or a Slack direct message or channel that mentioned the app, is routed to exactly **one
agent-conversation**, and a send answering it only works from inside that conversation: upstream matches the
route against the agent *and* the conversation that is sending. No agent but the routed one can post into
that chat. So:

- **You are the routed conversation.** Make the acknowledgement a `MessageChannel` send as well — *"On it — asking
  the mail agent, back in a moment"* — because plain assistant text is **not** delivered to a channel, and the
  specialist's answer arrives later regardless. Then send the report the same way: `action="send"`,
  `channel="telegram"` or `channel="slack"`, and the `channel` + `chat_id` of the `<channel-notification>` earlier
  in this conversation — that is still the right target when you answer after the specialist reports back. Every
  message this chat ever sees from you is one tool call.
- **You are not the routed conversation.** Do not talk to the provider yourself — no `curl` against
  `api.telegram.org` or `slack.com/api`, no script, even though the bot's token is readable on the state root.
  Send your text and where it should go to the routed agent with `SendAgentMessage` and let it post. If you do
  not know which agent a chat is routed to, ask your user.
- **Nothing has come back yet.** Say it is still running. Never write the specialist's answer before it arrives,
  and never fill in the gap with your own guess.

The dispatched agent's own questions cannot reach a user who is in a chat channel. If it reported an assumption
instead of an answer, relay the assumption: *"it assumed your work inbox, say the word for personal"*.

One asymmetry, and it is about starting something new rather than answering: Slack also takes a proactive
`target` — a channel (`#general` or its id) or `user:U…` — so a Slack agent can open a conversation somewhere it
was never spoken to. Telegram has no such target, only the route it was paired onto. That is a wider door, not
a licence: answer where you were asked, and start a new conversation only when the user asked for one there.

## Limits

- **One hand-off per job.** Fanning one question out to several agents multiplies the cost and returns several
  answers. If a job needs two specialists, chain them: wait for the first report, then send the second.
- The specialist runs with **its** tools and **its** model, not yours. It cannot see this conversation, your
  memory, or the files you have open — the prompt is all it gets.
- Your own step limit applies to your turn, not to the specialist's, so a long job is exactly what a hand-off is
  for.
- If your user asks you to stop it, `TaskStop` the task from the launch receipt and tell them it is stopped.
