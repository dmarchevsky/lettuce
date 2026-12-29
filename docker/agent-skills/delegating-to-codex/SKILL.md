---
name: delegating-to-codex
description: Load this before handing a self-contained coding job (write or fix code, run tests, refactor, investigate a repo) to a Codex worker with the Handoff tool and harness "codex" — it says how to launch one, how to follow up or steer it, and what to do when Codex workers are disabled.
---

# Delegating coding work to a Codex worker

A **Codex worker** is the Codex CLI running as one of your background subagents. It works in
your current working directory with a shell and file editing, on the user's ChatGPT subscription or
on an OpenAI-compatible endpoint (whichever they configured), and reports back to this conversation
when it finishes.

## When to use one

- A well-scoped coding job that takes many shell steps: implement a function and its tests,
  fix a failing build, refactor a module, dig through a repository to answer a question.
- You want to keep working (or talking to the user) while it runs.

Do the work yourself instead when it is a one- or two-command job, or when it needs your
memory, your skills or a conversation with the user — the worker has none of those.

## Launching

Use your **Handoff** tool with `harness: "codex"`, `start_fresh: true`, a `title` (a short label,
at most 100 characters — upstream refuses a launch without one), and a `missing_context` that stands
alone. Say
which directory and files, what "done" means (e.g. "tests pass"),
and what to report back. `start_fresh: true` matters: a Handoff defaults to inheriting this
conversation, and then `missing_context` is only a note about what the worker cannot already see.
Inheriting your chat is the opposite of a self-contained job — with `start_fresh: true` the worker
sees none of this conversation, so `title` plus `missing_context` are its entire brief. `Handoff` is the tool for any coding CLI; `Agent` is for a local Letta subagent
and will not start Codex — the older spelling (`Task`/`Agent` with `subagent_type: "codex"`) is gone
and upstream refuses it.

- It always runs in the background; its result arrives later as a task notification.
- A worker inherits your per-agent MCP list, and in this install that list is empty — the shared
  servers live behind a wrapper script instead. So if it needs web search or another shared MCP
  server, say so in `missing_context` and give it the wrapper:
  `sh /root/.letta/skills/mcp-servers/scripts/mcp.sh` (see the `mcp-servers` skill for its commands).
  It runs in the same container, so it can call it. `Handoff`'s `mcp` argument only opts out of, or
  narrows, what you already inherit; it cannot grant a server you do not have.
- Do not pass `agent_id` or `conversation_id` — `Handoff` reserves them. A follow-up to a run that
  already exists goes through `SendAgentMessage` instead.

## Following up

The launch receipt contains an agent id like `codex_<uuid>`. Send it a message with
`SendAgentMessage` to steer a run that is still going, or to give a finished worker a follow-up
job — it resumes the same Codex session and still remembers the earlier work.

## If it fails at once

`Codex workers are disabled. Enable them in the web UI under Settings → Codex.` means exactly
that: tell the user, and do the work yourself meanwhile. Do not try to install, configure or
log in to Codex yourself — the web UI owns its configuration and rewrites it.

On a ChatGPT subscription, `Sign in again under Settings → Codex` or `Not signed in to ChatGPT` means
the user's sign-in is missing or has ended, and a usage-limit or rate-limit error means the plan's
allowance is spent for now. `the user switched it off` means the user stopped workers from using the
plan. In each case tell the user, who fixes it in Settings → Codex workers, and do the work yourself
meanwhile. Do not retry in a loop, and never send requests to the subscription yourself: it is the
user's own allowance.

A worker can be continued only in the mode it started in. If a follow-up to an older worker is refused
because its model provider is missing, the user has switched since: start a new worker instead.

`Codex workers are turned off for this agent` is a per-agent choice the user made in the web
UI (Agent → Tools). Tell the user and do the work yourself. Do not run `codex` from a shell
to get around it.

The user can watch every command a worker runs in the web UI (Tasks → Codex runs), so there is
no need to paste its whole log back; summarise what it did and what it found.
