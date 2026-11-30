# The routes

Six, along the top: Dashboard, People, Changes, Session, Workspace and Settings. Only one is visible at a time, and the Workspace's hosted
pages are native views floating over the window — which is why leaving that
route explicitly hides them rather than merely covering them up.

Jarvis opens **full screen**: it is the surface you work from, not a panel
beside something else. Leaving full screen restores it to 1440×900.

## Dashboard

What every agent is doing, and what the machine is doing.

<p align="center">
  <img src="../media/dashboard.png" width="100%" alt="The Dashboard: machine load on the left, the JARVIS core with orbiting agents and threads down to the project cards in the middle, provider capacity on the right, sessions and the conversation below.">
</p>

<p align="center">
  <sub>Project names, provider accounts and capacity figures are blurred — everything else is the running app.</sub>
</p>


- **Sessions** — each running agent, its project, its model and its state.
- **Providers** — each configured account, whether it is reachable, and how
  much capacity is left. Every figure is read for free — never from a billed
  query: a Claude account from the snapshot its status-line hook writes
  (`scripts/claude-usage-snapshot.sh`, [Setup §5](../../SETUP.md#5-optional-tools)),
  Codex from the rate limits it records in its own session logs, Copilot
  from GitHub's quota endpoint through the signed-in `gh` (premium
  requests, resetting monthly, so its reset shows as a day). Each row says
  "as of HH:MM", when its figure was actually taken. Three different unknowns are reported as three different sentences,
  never collapsed into one "unknown": a provider that offers no capacity
  reading, one with no snapshot yet, and one not yet checked are distinct
  facts.
- **System** — CPU, memory and disk. Memory and disk are `total - available`,
  which is what `df` and Activity Monitor report; a platform's own `used`
  counts cached pages and reads near 100% on a healthy machine. Each reading is
  taken as often as it actually changes rather than every tick: CPU and network
  every two seconds, memory every six, disk and uptime every minute. Reading
  all of them every tick cost a tenth of a core permanently, most of it
  enumerating two dozen mounted volumes to answer a number that had not moved.
- **Conversation** and **History** — what has been said, and to whom.

## People

Everyone you collaborate with, in one place: a contact list with presence, a
chat thread per person or group (files, calls, edits and agent messages appear
in the thread), and a profile with roles per project and **Remove**, **Block**
and **Unblock**. The thread header also has **Ask agent**, **Propose edit** and
**Share view** (a read-only view of one of your sessions or terminals, with a Stop
pill while it runs); what you sent a contact's agent, and its reply, appear in the
thread as system cards. **Add person** creates an invite link or accepts one (the pasted link is checked
as you paste, then **Ask to connect** sends the request). Requests waiting for
your approval live in the **Inbox**; People has a footer link to it, and a paired
phone handles them in its own Inbox. See
**[Collaboration](collaboration.md)**.

The top bar has a presence stack of who is online, the **Inbox** bell (⌘⇧A,
Ctrl+Shift+A elsewhere, from anywhere except while a web page tab has the keyboard) and your status (Available or Do Not Disturb).

## Changes

The working tree of a session's project: which files changed, the diff for
each (side by side or unified), staging, and committing.

A session that has ended still shows its repository's *current* state, and the
view says so — it is not a snapshot of what that agent did, and pretending
otherwise would be the more comfortable lie.

## Session

One agent's real terminal, under a pty. Every byte the agent writes goes to
xterm.js untouched and every keystroke goes back untouched, which is what makes
slash commands, permission prompts and plan mode work at all.

<p align="center">
  <img src="../media/session.png" width="100%" alt="The Session route's table: every session across every project, with its agent, its state and when it was last active.">
</p>

<p align="center">
  <sub>The table every session lands in, searchable and filterable by project and agent. Prompts, project names and agent accounts are blurred; the states and timestamps are the running app.</sub>
</p>


While this route is open, **⌥Space** talks to *this session* rather than to the
brain. The badge in the corner says so, because it is the one thing about voice
that the terminal itself cannot show.

## Workspace

A browser with tabs, per project — and the tabs are not only web pages. See
**[Workspace tabs](workspace-tabs.md)**. The **Room** tab is the project's
partyline room; the Editor tab has a live-session strip above it.

## Settings

Every key of `jarvis.yaml`, edited in place: agents, routing, projects,
databases, editor roots, the brain, voice and Whisper. One **Save** for the whole file, one
validation pass, and a **Restart Jarvis** button afterwards — nothing is
applied live, because a save can change which agent answers and killing a
running session to apply it would be the wrong kind of helpful.

**Collaboration** is deliberately short: your GitHub identity and device key,
the rendezvous state, Do Not Disturb and the blocked list. Rooms, chat, calls
and live sessions moved to People and Workspace.

A per-agent **Test** button runs the health probe against the *draft* command
before it is ever saved.
