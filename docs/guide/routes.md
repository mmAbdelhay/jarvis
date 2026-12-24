# The routes

Nine, along the top: Dashboard, People, Changes, Reviews, Tracker, Todos, Session, Workspace and Settings. Only one is visible at a time, and the Workspace's hosted
pages are native views floating over the window — which is why leaving that
route explicitly hides them rather than merely covering them up.

Jarvis opens **maximised**: it is the surface you work from, not a panel
beside something else. Un-maximising restores it to 1440×900.

## Dashboard

What every agent is doing, and what the machine is doing.

<p align="center">
  <img src="../media/shots/dashboard-hero.webp" width="100%" alt="The Dashboard: machine load on the left, the JARVIS core with orbiting agents and threads down to the project cards in the middle, provider capacity on the right, sessions and the conversation below.">
</p>

<p align="center">
  <sub>A demo setup: three projects, three running sessions, and each provider's remaining capacity.</sub>
</p>


- **Sessions** — each running agent, its project, its model and its state.
- **Providers** — each configured account, whether it is reachable, and how
  much capacity is left. Every figure is read for free — never from a billed
  query: a Claude account from the snapshot its status-line hook writes
  (`scripts/claude-usage-snapshot.sh`, [Setup §5](../../SETUP.md#5-optional-tools)),
  Codex from the rate limits it records in its own session logs, Copilot
  from GitHub's quota endpoint through the signed-in `gh` (premium
  requests, resetting monthly, so its reset shows as a day). Each row says
  "as of HH:MM", when its figure was actually taken. Under each meter, a line
  shows where it has been over the last day — every reading the panel has
  shown is kept (in `sessions.db`, for 30 days), so the history costs no
  query of its own. Hover a point for its time and value. Three different unknowns are reported as three different sentences,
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
- **A session waiting on you** — a permission menu, a `(y/n)`, a "Press
  Enter" — shows the agent's own question under its row, with one button per
  option it offers. A button types exactly what you would: for a menu, Down
  to that option and Enter. The prompt is read again at the moment you
  answer, and if it has changed or gone (you answered it in the terminal),
  nothing is typed and the row says so. The phone's session screen has the
  same card, and by voice, "answer yes to acme" chooses an option the same
  way.
- **Sessions** carries a row of small bars in its header: sessions started on
  each of the last 14 days, hover for the day and count.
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

The top bar has a presence stack of who is online, the **Inbox** bell next to
History (⌘⇧A, Ctrl+Shift+A elsewhere, from anywhere except while a web page tab
has the keyboard) and your avatar. The avatar menu holds your status (Available
or Do Not Disturb), copying your device key, Add person, Collaboration
settings, View on GitHub and Sign out. Machine metrics are in a status bar at
the bottom of the window.

## Changes

The working tree of a session's project: which files changed, the diff for
each (side by side or unified), staging, and committing.

A session that has ended still shows its repository's *current* state, and the
view says so — it is not a snapshot of what that agent did, and pretending
otherwise would be the more comfortable lie.

A row under the header carries the rest of the loop:

- **The branch picker** switches branch; **New branch** creates one from where
  you are and switches to it. Uncommitted changes come along, as they do with
  `git switch`, and git itself refuses a switch they would be lost in.
- **Where the branch stands** — `origin/main ↑2 ↓1` is two commits to push and
  one to pull; a branch that tracks nothing yet says so.
- **Pull** is fast-forward only. It never starts a merge or leaves conflicts
  in the tree; a branch that has diverged from its remote is reported, to be
  settled in the terminal.
- **Push** pushes the current branch, and a branch's first push goes to
  `origin` (or the only remote) and starts tracking it. It is never forced.
- **Pull request** opens the branch's open pull request, or creates one with
  `gh pr create --fill`, pushing first if the remote is missing commits. It
  opens in the project's own browser tab. It needs the
  [GitHub CLI](https://cli.github.com/), signed in.

A session running in a [worktree of its own](configuration.md) also gets
**Merge into** (the branch the project's main checkout has out) and **Remove
worktree** (once the session has ended; the branch is kept).

None of these ever waits on a password prompt: git and gh run with prompts
switched off, so a remote that needs credentials it does not have says so at
once instead of hanging. Credential helpers and SSH keys you already use work
as they do in your terminal.

## Reviews

The pull requests Jarvis watches for you, grouped by what needs you: review requests, your PRs with changes requested, approved, waiting, reviewed and drafts. Each row shows CI, conflicts, size and age. Select one to read its comments beside the list. Comments can be pasted into the Terminal session linked to the PR's branch, and the page links to that Terminal pane. When you track the PR in a chat, it also links to the PR thread. See [Reviews](reviews.md).

## Tracker

The branches and pull requests of the GitHub repositories you follow, and which environment each has reached. It keeps its own repositories, environments and workspaces, set up in Settings → Tracker, and syncs them every few minutes. See [Tracker](tracker.md).

## Todos

Your tasks, one list per project or your own, linked to sessions and shareable into a chat. See [Todos](todos.md).

## Session

One agent's real terminal, under a pty. Every byte the agent writes goes to
xterm.js untouched and every keystroke goes back untouched, which is what makes
slash commands, permission prompts and plan mode work at all.

<p align="center">
  <img src="../media/shots/sessions-list.webp" width="100%" alt="The Session route's table: every session across every project, with its agent, its state and when it was last active.">
</p>

<p align="center">
  <sub>The table every session lands in, searchable and filterable by project and agent. Running and finished sessions, with their agent, state and last activity.</sub>
</p>


While this route is open, **⌥Space** talks to *this session* rather than to the
brain. The badge in the corner says so, because it is the one thing about voice
that the terminal itself cannot show.

## Workspace

A browser with tabs, per project — and the tabs are not only web pages. See
**[Workspace tabs](workspace-tabs.md)**. The **Room** tab is the project's
partyline room; the Editor tab has a live-session strip above it. The chevron
beside the button also opens the **Office**, a floor plan of every tab and agent.

## Settings

Every key of `jarvis.yaml`, edited in place: agents, routing, projects,
databases, editor roots, the brain, voice and Whisper. There is no Save
button: a change is written when you commit it (leave the field, press
Enter, flip a switch), the status line says so, and **Undo last change**
puts the previous value back. A change the file refuses is not written; the
reason is shown and the edit stays on screen to be corrected.

Most changes apply at once. The brain, voice, Whisper and terminal services
are built at startup, so after changing one of those a **Restart Jarvis**
button stays until you restart — restarting is left to you, because it ends
running sessions.

**Collaboration** is deliberately short: your GitHub identity and device key,
how people reach you (your relay), Do Not Disturb and the blocked list. Rooms, chat, calls
and live sessions moved to People and Workspace.

Path fields have a **Browse…** button that opens the system's folder or
file picker; a path can still be typed or pasted.

A per-agent **Test** button runs the health probe against the command as it
is shown.

**Updates**, under General, shows the version you are running, when Jarvis
last asked GitHub for a newer one, and — when there is one — its notes and an
**Install update** button. [Updates](updates.md) covers what it checks, when,
and what installing does.

## Next

[Workspace tabs](workspace-tabs.md).
