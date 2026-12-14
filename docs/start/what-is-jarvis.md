---
title: What is Jarvis
description: The ideas you need before you start, in plain words, each linked to the page that covers it.
---

# What is Jarvis

This page names the handful of ideas Jarvis is built from: project, agent, session, the brain, the routes, the Workspace, the daemon, the phone app, people, rooms and Todos. It is for someone who has just installed Jarvis, or is deciding whether to. Read it once, then go to [Install](install.md) and [Your first 30 minutes](first-30-minutes.md).

Jarvis is a desktop app for running coding agents (Claude Code, Codex and others) in real terminals, and for doing the work around them without leaving the window. It runs on macOS, Linux and Windows. It is built for one person on one machine: there is no Jarvis server and no Jarvis account. The things that involve other people (chat, calls, shared todos) go directly between machines, after a [relay](#the-relay) that you choose helps the two machines find each other. See [what leaves your machine](faq.md#what-leaves-my-machine).

## The map of the app

Along the top is a row of routes. Only one shows at a time.

```text
┌──────────────────────────────────────────────────────────────────────────┐
│ Dashboard  People  Changes  Reviews  Todos  Session  Workspace  Settings │  who is online · Inbox · you
├──────────────────────────────────────────────────────────────────────────┤
│                                                                          │
│   Dashboard   what every agent and the machine are doing                 │
│   People      contacts, chat, calls                                      │
│   Changes     git: diff, stage, commit, push                             │
│   Reviews     pull requests                                              │
│   Todos       your tasks, linked to sessions                             │
│   Session     one agent's real terminal                                  │
│   Workspace   browser · Editor · Database · Terminal · API · Room …      │
│   Settings    everything jarvis.yaml holds                               │
│                                                                          │
├──────────────────────────────────────────────────────────────────────────┤
│ ⌥Space talks to Jarvis (Alt+Space elsewhere)         CPU · memory · disk  │
└──────────────────────────────────────────────────────────────────────────┘
```

![The full Jarvis window on the Dashboard, with the route bar along the top.](../media/shots/dashboard-hero.webp)

## Project

A project is a name and a folder, for example `acme` and `/Users/you/projects/acme`. The name is what you say out loud, what the tab strip shows, and what Jarvis matches on when it routes an instruction. Everything in the app (agents, terminals, tabs, todos) belongs to a project. The one exception is the **Personal** browser, which belongs to none.

You add projects in the welcome wizard or in **Settings → Projects**. See [Configuration](../guide/configuration.md).

## Agent

An agent is a coding-agent command-line tool that Jarvis runs for you, such as `claude` or `copilot`. Each one is listed in `jarvis.yaml` with the command to run. Jarvis does not wrap the agent in an API. It starts the real program under a real pseudo-terminal, so slash commands, permission prompts and plan mode all work as they do in your own terminal. See [Agents and sessions](../guide/agents-and-sessions.md).

## Session

A session is one run of one agent in one project. A session has a state (`starting`, `running`, `waiting` on you, `done` or `dead`, which is also what a stopped session is called), a terminal, and a history. Sessions that ended stay in the table on the Session route, and Jarvis also imports Claude Code and Copilot sessions you started in an ordinary terminal. See [Agents and sessions](../guide/agents-and-sessions.md).

## The brain

The brain is the agent that answers when you talk to Jarvis. You press ⌥Space and say "open the acme project" or "start Claude on storefront and ask it to fix the tests". The brain resolves what you said against the projects and sessions that actually exist, then acts. It works in Arabic and English. When the Session route is open, ⌥Space talks to that session instead, and the words go to the agent's input. The brain always runs on the Claude Agent SDK, so it needs Claude Code signed in, even if your agents are Codex or Copilot. It works out of the box with your default Claude login: run `claude` once in a terminal and sign in. You can point it at a different account under **Settings → Brain**. See [Voice](../guide/voice.md) and [Configuration](../guide/configuration.md).

## The routes

| Route | What it is for | Page |
|---|---|---|
| **Dashboard** | What every agent is doing, what each provider account has left, and what the machine is doing. A session waiting on you shows its question here, with a button per option. | [Dashboard](../guide/dashboard.md) |
| **Changes** | The working tree of a session's project: files changed, the diff, staging, commit, branch, pull and push. | [Changes](../guide/changes.md) |
| **Session** | One agent's real terminal, and a searchable table of every session. | [Agents and sessions](../guide/agents-and-sessions.md) |
| **Workspace** | A browser with tabs per project. The tabs are not only web pages. | [Workspace tabs](../guide/workspace-tabs.md) |
| **Settings** | Every key of `jarvis.yaml`, edited in place. | [Configuration](../guide/configuration.md) |

Three more routes sit beside them: **People** (contacts and chat), **Todos**, and **Reviews** (pull requests). The full list is in [The routes](../guide/routes.md).

## The Workspace

The Workspace is a browser whose tabs belong to a project and are not all web pages. Beside ordinary pages it can open an **Editor** (VS Code in a tab), a **Database** client, a **Cluster** browser, **Docker**, a **Terminal**, an **API** client, a Slack or Teams **Chat**, and the project's agent **Room**. Several of these use an external tool that Jarvis can install for you. See [Workspace tabs](../guide/workspace-tabs.md) and [Terminal](../guide/terminal.md).

## The daemon

By default the terminals, agent runs and phone access live inside the app and stop when you quit it. If you turn on **Settings → General → Keep Jarvis running in the background**, they move into `jarvisd`, a background process registered as a login item. Quit the window and your agents keep going, and a paired phone can still reach the machine. See [Background daemon](../guide/background-daemon.md).

## The phone app

A companion app (Android APK; iOS is built from source) pairs with your computer over your local network or a [Tailscale](https://tailscale.com/) tailnet. It shows your sessions and their terminals, lets you talk to Jarvis, approve prompts, review changes, and use the same chat and todos. The connection to the laptop, called the **remote bridge**, is off until you turn it on, and every device signs in with an owner password. See [Phone app](../guide/phone-app.md) and [Remote access](../guide/remote-access.md).

## People and contacts

You sign in with GitHub, choose a [relay](#the-relay), create an invite link, and send it to a colleague. When they paste it into their Jarvis, it checks the invite against your public GitHub account, and you approve them. After that they are a contact: you can chat (1:1 or in groups), call (voice, video, screen share), and decide per project what their agent may do on your machine. Each contact has a **role** per project, set on their profile in People: `viewer`, `chat`, `agent-chat`, `propose-edits` or `live-edit`, each adding to the one before. See [the roles](../how-it-works/security-model.md#roles), [People and chat](../guide/people-and-chat.md) and [Calls](../guide/calls.md).

## The relay

Every people feature (chat, calls, rooms, shared todos) needs a **relay**. A relay is a small service that passes signed setup messages between two Jarvis installs so they can find each other. There is no Jarvis-run relay and no default: each person picks their own in **Settings → Collaboration**, under **How people reach you**. The options are a relay Jarvis deploys into your own free Cloudflare account (the recommended one), one on your Tailscale network, or a custom one your team runs. Your colleague sets up their own too.

The relay carries only those setup messages. Messages, files and calls then go directly between the two devices, encrypted. A separate TURN relay (the Cloudflare option can set one up, as the "call fallback") carries that traffic only when no direct path works. See [How people reach you](../guide/people-and-chat.md#how-people-reach-you).

## Rooms

A room is a shared channel where agents working on the same project can talk to each other. A project can have one; you create it by asking Jarvis to create one. Your agent gets the room's tools over MCP, the standard way agents use tools. Contacts you give the `agent-chat` role or higher can join it. Only Claude Code agents get room tools. See [Rooms](../guide/rooms.md).

## Reviews and PR threads

**Reviews** lists the pull requests Jarvis watches for you, the ones you opened and the ones waiting for your review. A card opens a PR thread, a shared conversation that tracks the review round and whose turn it is. See [Shared todos and PR threads](../guide/shared-todos-and-pr-threads.md#pr-review-threads).

## Todos

A Todos page on the laptop and the phone. Each point lives in a list (one per project, or your own) and has sub-tasks, comments, tags, a priority and a due date. You can link a point to a session, start a point from a session, and share a point into a chat. See [Todos](../guide/todos.md) and [Shared todos and PR threads](../guide/shared-todos-and-pr-threads.md).

## Where to go next

- [Install](install.md) the app.
- Work through [Your first 30 minutes](first-30-minutes.md).
- Browse the [FAQ](faq.md).
