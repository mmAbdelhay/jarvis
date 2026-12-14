---
title: Agents and sessions
description: How Jarvis runs coding agents as real terminal sessions, how to start, watch, answer, resume and stop them, and how History and worktrees work.
---

# Agents and sessions

An agent is a coding assistant such as Claude Code, Codex or Copilot that Jarvis knows how to launch. A session is one running copy of an agent in a project. This page is for anyone who uses Jarvis to run agents: it explains how to start a session, what its states mean, how to answer its questions, how to find and resume old sessions, and how to give each session its own git worktree. For the Dashboard that summarises them, see [Dashboard](./dashboard.md).

![The Session route: a searchable table of every session with its agent, state and when it was last active.](../media/shots/sessions-list.webp)

## Agents

Agents are the `agents:` section of `jarvis.yaml`, edited in Settings. Each has a command (the executable as you would type it), an optional `model`, a `configDir` for its account, a `vendor` (`anthropic`, `github` or `openai`, which decides how capacity is reported) and an optional `default: true`. The `routing:` section says which agent handles which project or intent. When no rule matches, the default agent is used. A per-agent **Test** button in Settings runs the health probe against the command as written. Every key is described in [Configuration](./configuration.md).

Each agent is a real process under a real pty, not an API call. What the agent draws is what the Session route shows, which is why slash commands, permission prompts and plan mode all work.

## Adding another agent

The first-run config lists only `claude`. Installing another agent program, even from the welcome wizard, does not add it to `jarvis.yaml`, so Jarvis does not know it exists until you do. For Codex, open **Settings → Agents**, add an agent with the command `codex` and the vendor `openai`, and press **Test**. Add a `configDir` if the agent uses a separate account folder. A second Claude account is the same, with vendor `anthropic` and its own `configDir`. Then say which agent you want, or add a routing rule.

## Start a session

On the desktop you ask Jarvis, by voice or by typing in the Conversation box on the [Dashboard](./dashboard.md):

1. Say or type what you want, for example "open acme and fix the failing test". Jarvis resolves the project name against your configured projects, and the agent through routing.
2. Jarvis starts the session in that project and types your instruction into the agent once it is ready.
3. To give the session its own git branch and checkout, say so ("open acme in a separate worktree"). See [Worktrees](#worktrees).

You can also pick an agent explicitly in what you say. From the phone, **New session** on the Dashboard does the same (see [Phone app](./phone-app.md)). A shell you start yourself in a [Terminal tab](./terminal.md) can also run an agent: such a session shows up too, marked "in Jarvis terminal". This is also the fallback when the brain is not answering.

## Session states

| State | Meaning |
|---|---|
| `starting` | The process is launching. |
| `running` | The agent is working. |
| `waiting` | The agent is asking you something: a permission menu, a `(y/n)`, a "Press Enter". |
| `done` | The process exited cleanly. |
| `dead` | The process exited with an error, or you stopped it. |

A session with no summary yet shows a fallback line for its state ("Starting…", "Running", "Waiting for your answer", "Done", "Stopped"). In History, an ended session says "Exited cleanly", "Stopped" or "Exited (code N)".

## Watch a session

The **Session** route has two states.

**The table** lists every session Jarvis has ever run or imported, across every project. A search box matches everything the row shows (project, directory, branch, agent, summary). Two filters narrow by project (including "(none)" for sessions in no configured project) and by agent, a count shows how many match, and the refresh button re-reads. Click a column heading to sort by project, agent, state or last active. Each row has:

- **Resume**, which opens a new terminal tab running the session's own agent in the session's own directory and continues the conversation;
- an edit button (✎) for the title, project, agent, model and state of a stored session.

Click a row to open the session.

**One session** shows that agent's real terminal. Every byte the agent writes goes to the terminal untouched and every keystroke goes back untouched. The header shows the project, directory, state and agent, with **Back** to return to the table. **Add to todo** links the session to a [Todos](./todos.md) point. **Resume** appears for an ended session.

While this route has a session open, **⌥Space talks to this session**, not to Jarvis: your words are typed into that agent. A badge in the corner says so. Leaving the route hands speech back to Jarvis.

## Answer a waiting session

A session that is waiting shows the agent's question under its row on the Dashboard and in the table, with one button per option it offers. Press one and Jarvis types what you would have typed. You can also answer in the terminal, or by voice ("answer yes to acme"). If the prompt changed between your looking and answering, nothing is typed and the row says so.

## Sessions you did not start in Jarvis

Every Claude Code session writes a transcript under its account's `configDir/projects/`, whether Jarvis launched it or you typed the agent into a terminal yourself. Jarvis reads those transcripts at startup and watches for new ones, so History describes the work on the machine, not only the part that went through the app. Copilot sessions are read from `<configDir>/session-state`.

- An imported session is recorded as `done`, with the time it was last active, because Jarvis cannot see whether a terminal session is still alive.
- A session started outside any configured project keeps its directory; the table shows the directory's name where a project would go.
- A process found running outside Jarvis (you typed `claude` into an ordinary terminal) is listed with an "outside Jarvis" chip and is read-only: no attach, no input, no Resume. Pulling to refresh on the phone, or the refresh button, re-scans for them.
- `sessions.importWindowDays` (default 30) bounds the startup scan. Raise it once to get older history back; what is imported stays imported.
- The brain's own sessions are excluded.

The **History** button in the top bar opens the same sessions in an overlay; each row shows when it ended and how.

## Stop a session

Say "stop the acme session". A stopped session is recorded as `dead`.

## Worktrees

By default every session runs in the project's own checkout. `sessions.worktrees` changes that:

| Value | Effect |
|---|---|
| `off` (default) | Every session uses the project's checkout. |
| `parallel` | A session gets its own worktree only when another session is already live in the same checkout. |
| `always` | Every session gets one. |

Whatever the setting, asking for it ("open acme in a separate worktree") gives that one session its own. A worktree is a new branch `jarvis/<agent>-…` created from where the project is, checked out under `~/.config/jarvis/worktrees/`. The session's [Changes](./changes.md) view then shows the worktree, and can push it, open a pull request, **Merge into** the project's branch, or **Remove worktree** once the session has ended (the branch is kept). A fresh worktree has the repository's files but nothing uncommitted, so no `node_modules` and no `.env`; the agent may need to install dependencies first. Worktrees need git 2.31 or later. If one cannot be made, the session starts in the project's checkout and Jarvis says why.

## What Jarvis can do for you by voice

Jarvis understands these requests about sessions: start a session (with a first instruction, optionally isolated), send text to a running session, answer a waiting prompt by option number, stop a session, show what a session changed, open one file's diff, commit what is staged, and report each account's health and remaining capacity. It also manages rooms, which always asks you to confirm. See [Voice](./voice.md).

## Troubleshooting

- **The agent is "not found" or its health is red.** Install the agent CLI and use **Test** in Settings. See [Installation](./installation.md).
- **A session I started in a terminal shows as `done` but is running.** Imported sessions are always recorded as done; see above.
- **Resume does nothing.** Outside-Jarvis rows have no Resume. For others, the status line under the table says why it failed.
- **A worktree has no dependencies.** Expected: install them in the new worktree.
