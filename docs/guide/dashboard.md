---
title: Dashboard
description: "A tour of the Dashboard: machine load, provider capacity, project cards, running sessions and the voice conversation."
---

# Dashboard

The Dashboard is the first route in the top bar. It shows what every agent is doing and what the machine is doing, on one screen, and it is where you talk to Jarvis by voice or text. This page is for anyone using Jarvis day to day: it names every panel, says what each control does, and lists what to check when something looks wrong. For the other routes, see [The routes](./routes.md).

![The Dashboard: System panel on the left, the JARVIS core with orbiting agents and threads down to the project cards in the middle, Providers on the right, Sessions and Conversation below.](../media/shots/dashboard-hero.webp)

## What is on it

| Panel | What it shows |
|---|---|
| **System** | CPU (with temperature when available), memory, disk, network up and down, and uptime. |
| **Core** | The JARVIS core in the middle. It changes with voice state (idle, listening, thinking, speaking), and one chip per configured agent orbits it. |
| **Providers** | Each configured account, whether it is reachable, and how much capacity is left. |
| **Projects** | One card per project in `jarvis.yaml`, under the core, joined to it by glowing threads. |
| **Sessions** | Every session, with a running and waiting count and a small bar chart of sessions started per day. |
| **Conversation** | What you said and what Jarvis answered, with a text box and a microphone button. |

## System

Memory and disk are `total - available`, the same figure `df` and Activity Monitor report. Each reading is taken as often as it actually changes: CPU and network every two seconds, memory every six, disk and uptime every minute. The top bar and the status bar at the bottom of the window carry a short version; the full reading lives here.

## Providers

Each row is one configured account (an agent in `jarvis.yaml`). It shows whether the account is reachable and how much capacity is left. Every figure is read for free, never from a billed query:

- **Claude accounts** use the snapshot the status-line hook writes. Claude Code lets you set a **status line**, a command it runs to draw one line at the bottom of its screen and hands the current usage figures to. The hook is a small script, `scripts/claude-usage-snapshot.sh` in the Jarvis repository, that saves those figures for the Dashboard. The welcome wizard does not install it: download the script from the repository, add it to the account's `settings.json` as described in [Setup](../../SETUP.md#5-optional-tools), and open Claude Code once. Until then the row says "no usage reading yet".
- **Codex** uses the rate limits it records in its own session logs.
- **Copilot** uses GitHub's quota endpoint through the signed-in `gh`. Its premium requests reset monthly, so its reset shows as a day.

Each row says "as of HH:MM", the time its figure was actually taken. Under each meter, a line shows where it has been over the last day. Every reading the panel has shown is kept in `sessions.db` for 30 days, and you can hover a point for its time and value.

The panel keeps three different unknowns apart: a provider that offers no capacity reading, one with no snapshot yet, and one not yet checked. Press the refresh button in the panel header to read again. The orbiting chip of an agent is green, amber or red with its provider's health, and grey when no reading exists.

## Projects

Every project in `jarvis.yaml` has a card. Cards are sorted running first, then waiting, then idle, then by name, and the box in the panel header filters them by name. The header counts projects and how many are running and waiting.

A card shows:

- a status dot and the project name;
- a count (how many sessions are running, or a waiting marker) when something is live;
- a **Room** chip when the project has a room, with the unread or message count. Pressing it opens the project's Room tab;
- one status line: the most recent session's agent, summary and age, or "idle" with the number of uncommitted files;
- four shortcuts: **Terminal**, **Editor**, **Browser** and **Docker**. Each opens that tab for the project and switches to the Workspace route.

If no projects are configured, the grid says so and points at Settings.

## Sessions

The Sessions panel lists sessions with their state. Press a row to open it, **All sessions** to go to the Session route, and the refresh button to re-read. A session that is waiting on you (a permission menu, a `(y/n)`, a "Press Enter") shows the agent's own question under its row with one button per option. A button types exactly what you would: for a menu, Down to that option and Enter. The prompt is read again at the moment you answer. If it has changed or gone, because you answered it in the terminal, nothing is typed and the row says so. The phone's session screen has the same card, and you can answer by voice ("answer yes to acme").

The row of small bars in the panel header shows sessions started on each of the last 14 days. Hover a bar for the day and count.

See [Agents and sessions](./agents-and-sessions.md) for what the states mean.

## Conversation

The Conversation panel is the text side of [voice](./voice.md). Type in the box and press Enter or the send button, or press the microphone button, or the hotkey, to talk. The tag **AR · EN** says Jarvis understands both languages. A line from Jarvis that asks you to confirm something (for example inviting a contact to a room) has a **Confirm** button under it.

## Shortcuts

| Keys | What it does |
|---|---|
| ⌥Space (Alt+Space) | Start recording. |
| ⌥⇧Space (Alt+Shift+Space) | Stop recording and send it. |

On Windows, if another app holds Alt+Space, Jarvis uses Ctrl+Shift+Space to start and Ctrl+Alt+Shift+Space to stop, and every hint in the app names the keys that work. See [Voice](./voice.md#hotkeys).

## Troubleshooting

- **A provider shows no capacity.** That provider offers no reading, or no snapshot has been written yet. For Claude accounts, check the status-line hook is installed (see [Setup](../../SETUP.md#5-optional-tools)).
- **The card for a project is missing.** Only projects in `jarvis.yaml` have cards. Add one in Settings, see [Configuration](./configuration.md).
- **Pressing the microphone does nothing.** See [Voice](./voice.md#troubleshooting).
- **A project shows a Room chip you did not expect.** A contact joined or you created a room. See [Rooms](./rooms.md).

## Next

[Agents and sessions](./agents-and-sessions.md).
