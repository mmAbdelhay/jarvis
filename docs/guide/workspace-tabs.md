# Workspace tabs

The Workspace is a browser whose tabs are not all web pages. Each tab belongs
to a project — or to the **Personal** browser, which behaves like a project
but belongs to none of yours, so it has no folder, terminal or agents — and its kind decides what chrome makes sense around
it.

| Kind | What it is | Address bar & bookmarks |
|---|---|---|
| `web` | An ordinary page | shown |
| `editor` | code-server, one instance per project *root* | hidden |
| `database` | DbGate, one instance per project | hidden |
| `terminal` | A login shell under a pty | hidden |
| `api` | The API client | hidden |
| `cluster` | A Kubernetes cluster browser | hidden |
| `docker` | The project's containers | hidden |
| `chat` | The project's Slack or Teams, on the web | hidden |
| `room` | The project's agent room | hidden |

Browser chrome belongs to browser tabs: anything that is not a plain page hides
the address bar and the bookmarks sidebar beside it, because nobody navigates
an editor or a shell the way they navigate a website.

## Vertical layout

The tabs can sit in a strip along the top, or in a tree down the side that
groups them under their project and shows what each agent is doing. Choose with
**Settings → General → Workspace layout**: **Horizontal tabs** (the default) or
**Vertical tree**. It applies as soon as it is saved, and nothing running is
restarted.

In the vertical layout the tree takes the first column (on the right in a
right-to-left layout), with the project selector at the top and the status line
at the bottom. The strip and the row of tool buttons above it are gone.

### The tree

The tree lists every project that has an open tab, and the selected project even
when it has none. Projects keep the order they have in Settings, whichever tabs
you open or close.

- A project's **arrow** expands or collapses it without changing the tab you are
  on. A collapsed project shows how many tabs it has.
- A project's **name** switches to it, opens the tab you last used there and
  expands it.
- A project's **+**, or a right-click on its name, opens the menu for a new tab
  (below).

Each tab has a row under its project. Click to open it, double-click to rename,
**×** to close, right-click for its menu, and drag up or down to reorder within
the project. A tab in its own window keeps its row and its window mark. The
project's name is left out of a tab's label, and labels do not pulse while a tab
loads.

A Terminal tab with two or more agents in split panes also gets a row for each
agent. Click one to go to its pane.

With the keyboard, **↑** and **↓** move, **→** and **←** expand and collapse,
and **Enter** opens.

### Agent status

A terminal that runs an agent carries a mark:

| Mark | Status | Meaning |
|---|---|---|
| Amber **?** | Waiting for you | A question or a permission menu is on screen. The row is tinted; hover it to read the question. |
| Spinning ring | Working | The agent is busy. |
| Green **✓** | Done, not seen yet | The agent finished and you have not looked at that terminal since. |
| Faint dot | Idle | Nothing new. |

A tab, a project and a badge on the thin strip show the most urgent status under
them: waiting, then done, working, idle. **✓** clears when the terminal is on
screen in a focused window (in a split, when its pane has the focus), or when a
new turn starts.

The marks are read from the terminal screen, so:

- A change can take about 3 seconds to show, and a newly started agent up to 15.
- A turn too short to be noticed leaves no **✓**.
- **✓** means the turn ended, not that the work is right. A question asked in
  plain text, with no menu, shows as done.
- An update to an agent's own screen can make the marks wrong until Jarvis
  catches up.

### The + menu

**Claude session**, **Terminal**, **Editor**, **Room**, **Database**, **API**,
**Cluster**, **Docker**, **Chat** and **Web page**. Cluster, Docker and Chat
appear only for a project that has them configured. A project with several editor
folders, clusters or chats gets a submenu. The Room item shows its unread count,
and so does an open Room tab's row. **Personal** offers only **Web page**.

**Claude session** opens a terminal in the project and starts Claude in it, with
the command of your Claude agent in Settings. With several Claude agents it is a
submenu, the default agent first; with none it is left out.

### Column width and the thin strip

Drag the column's edge to resize it; double-click the edge for the default
width. **«**, or **⌘B** (Ctrl+Shift+B on Linux and Windows), shrinks the column
to a thin strip with one badge per project: its initial, colour and status.
Click a badge to switch to that project, and **»** to bring the column back.

The shortcut works only on the Workspace in the vertical layout. It does nothing
while a page (a web page, Editor, Database, Cluster or Chat tab) has the
keyboard. On macOS, **⌘B** in the Room's message box or the plan editor still
makes text bold.

The column's width, the strip and the collapsed projects are remembered.

On a large screen, make everything in the column bigger with
**Settings → General → Tree size**, from 80% to 200%. The setting is shown only
for the vertical layout. Until you drag the edge, the column's default width
grows with it.

## The browser

<p align="center">
  <img src="../media/shots/workspace-browser.webp" width="100%" alt="The Workspace browser: a project's tab strip, address bar and a bookmark, around an ordinary web page.">
</p>

An address bar, back/forward/reload, and per-project bookmarks kept in
`~/.config/jarvis/bookmarks.json`. Clicking a bookmark the project already has
open activates that tab rather than opening a second copy.

Bookmarks sit in a sidebar down the left of the Workspace, in two parts. The
**essentials** are up to twelve pinned bookmarks shown as a grid of icons —
the handful you open daily, reachable without reading. Everything else is
listed below them, each row showing its icon too, then its title.

Pin a bookmark with the **⊞** on its row, or by dragging it from the list
into the grid; take one back out with the **⊟** in the corner of its tile, or
by dragging it down into the list. Drag within either group to reorder. A
thirteenth pin is refused rather than pushing one out: the grid is a fixed
twelve.

Icons come from the site itself. Jarvis keeps the favicon Chromium resolved
when you last visited a page, and for a bookmark you have never opened it
asks that site for its own icon, trying again every few days if it has
none — never a third-party icon service, so no list of the sites you
bookmark ever leaves your machine. A site with no icon gets a coloured tile
bearing the first letter of its title.

The sidebar is a fixed width beside the hosted page, not a resizable split —
its width is the page's left inset. **☰** collapses it out of the way.

In the [vertical layout](#vertical-layout) **☰** sits beside the address bar,
the sidebar starts closed, and your choice is remembered.

**⚙** opens DevTools for the current
page — the real DevTools front end, network and application panels included,
rendered into a panel you can drag to size rather than a detached window.

**▣** floats the page's video in a small always-on-top window — the "play
popup". It appears only while the page actually has a video playing, so it is
never a dead button; a second press puts the video back in the tab. The window
is Chromium's own Picture-in-Picture window, so it stays above the Workspace,
above Jarvis's other routes, and above other applications entirely. See
[the spike](../../spikes/pip/FINDINGS.md) for why it is that window and not one
of ours.

In the horizontal layout, tabs from other projects collapse into a counted,
coloured pill; the selected project's tabs expand. Eight hosted pages is the cap — each is a Chromium
process — and terminal and API tabs are exempt, since they are neither.

## Tabs you are not looking at

A hosted page is 80–150 MB of Chromium, and the eight-tab cap only fires when
you open a ninth. A tab left alone for **fifteen minutes** therefore gives its
renderer back: the tab keeps its place in the strip, its title and its
address, and clicking it builds the page again. What you see is a reload.

Two tabs are never given back. The one you are looking at, and one whose page
is playing video — the tab you left playing is the last one anybody meant to
reclaim.

A hosted app is more than its address, so resuming one is not just a reload.
Its sidecar may have been stopped underneath it (below) and come back on a
different port, so Jarvis asks the manager where it went and loads *that*.
A Cluster tab resumes without ever starting an AWS login: a resume happens
because Jarvis reclaimed memory, not because you asked to sign in, and a login
is a real `saml2aws` and an MFA push to your phone. If the session has expired
the page says so and the Cluster button is right there.

**The sidecars stop too.** A `code-server`, `dbgate-serve` or
`headlamp-server` that no open, unsuspended tab still needs is stopped after
**ten minutes** — code-server alone is 150–250 MB — and started again the next
time something opens it. Nothing about a running instance is state you own,
which is what makes stopping it safe.

Both timings are [`performance:` in jarvis.yaml](configuration.md), and `0`
turns either off.

## Personal — the browser that belongs to no project

The last entry in the project selector is **Personal**: somewhere to keep tabs
that are not work. Its tabs stay open, in place and logged in as the project
selection changes around them, exactly as any other project's do — switching
away collapses them into a counted pill, switching back finds them as they
were.

It is a project as far as the tab strip, the tab store, the bookmark file and
the cookie jar are concerned. The one thing it does not have is a **directory
on disk**, and everything follows from that:

- **Editor, Database, Terminal and API are disabled**, with the reason shown
  beside them. There is no folder to edit, no cwd for a shell, and no
  collection tree to read.
- **Cluster and Docker are disabled too, but for a different reason**: Personal
  has no `clusters:` entry and no `docker:` entry, not because it has no
  directory. The reason shown beside each button says so — "No clusters
  configured for this project", "No containers configured for this project" —
  the same message any ordinary project gets when it declares none.
- **It never appears where "a project" means "a repo".** The Changes view, git
  polling, session routing and the Dashboard's project list all resolve a
  project through `projects:` in `jarvis.yaml`, which it is deliberately absent
  from. `jarvis.yaml` is refused at load time if it tries to declare a project
  under the reserved name.
- **Its logins are its own.** It gets its own persistent session partition,
  like every project, so a page opened by a work project cannot ride the
  accounts you are signed into here. The cost is signing in twice where you use
  the same site for both, which is the right way round.
- **Bookmarks** work exactly as a project's do, kept under their own key in the
  same `bookmarks.json`.
- **Its tabs count against the eight-page cap** like any other. The cap bounds
  Chromium renderer processes and these are Chromium renderer processes; a long
  personal session is exactly the thing the cap exists to survive.

## Editor

<p align="center">
  <img src="../media/shots/workspace-editor.webp" width="100%" alt="The Editor tab: code-server running inside Jarvis, with the project's file tree on the left and a TypeScript source file open.">
</p>

<p align="center">
  <sub>code-server, in the window, on whichever project the Workspace is pointed at.</sub>
</p>

Spawns `code-server` on a free loopback port and opens it as a tab. One
instance per (project, root), reused, and killed when Jarvis quits.

**A project can name the folders it wants edited.** A large project is usually
worked on two folders at a time, not thirty, so the `editors:` section of
`jarvis.yaml` (see [configuration](configuration.md)) lists the roots the
Editor button offers for a project:

```yaml
editors:
  acme:
    - { name: portal-vue, path: portal-vue }
    - { name: api, path: api }
```

With no entry — which is most projects — the button opens the project
directory, exactly as it always did. With one root it opens straight into that
folder. With two or more it drops a small menu under the button to pick from;
picking one opens it, and clicking the button again puts the menu away.

Each root is its own editor: its own code-server instance, its own tab, and a
title that says which one (`acme — Editor · api`), so two editors of the
same project are tellable apart in the tab strip. Asking for a root that is
already open activates its tab instead of starting a second instance.

A root's path is relative to the project and must stay inside it; the config
refuses anything else at load, and the manager refuses it again before
spawning.

**Starting is not instant, and the toolbar says so.** code-server takes about a
second to boot when its files are warm in the page cache and closer to nine
when they are not; that is its own start-up and nothing here makes it faster.
What the button does is stop pretending otherwise: it disables itself and the
toolbar reads *Starting the editor…* until a tab exists.

**Hovering the button starts it.** The pointer arriving is the first evidence
you want an editor, a few hundred milliseconds before the click, so the spawn
begins then. It costs nothing extra if you do click — the manager shares one
start per (project, root), so the click joins the start already running rather
than beginning a second — and costs exactly what clicking later would have if
you do not. Measured on a warm machine: about 5.4s from a cold click, about
90ms from a click after a hover. Keyboard focus counts as a hover, and a
project whose editor is already open is not warmed again.

## Database

<p align="center">
  <img src="../media/shots/workspace-database.webp" width="100%" alt="The Database tab: DbGate running inside Jarvis, showing a table's rows and columns and the table list.">
</p>

Spawns `dbgate-serve` for the project — a full SQL client: schema tree, data
grid, query editor. Connections come from the `databases:` section of
`jarvis.yaml` (see [configuration](configuration.md)), and a project that
declares none gets an instance that manages its own.

DbGate is the slower of the two to start — a second or so warm, and twenty or
more cold — so the Database button behaves like the Editor one: it disables
itself, the toolbar reads *Starting the database browser…* for the whole wait,
and hovering the button begins the start early.

**Every instance is guarded by a generated login**, shown in the status line
when the tab opens. DbGate always listens on `0.0.0.0` and offers no way to
bind to loopback, unlike code-server; the credential is the mitigation. It is
a per-spawn random value and changes when Jarvis restarts.

## Cluster

<p align="center">
  <img src="../media/workspace-cluster.png" width="100%" alt="The Cluster tab: Headlamp running inside Jarvis — cluster overview, pod counts and warning events. Cluster and workload names are blurred.">
</p>

Spawns `headlamp-server` for the project and opens it as a tab — a Kubernetes
cluster browser in the shape of Lens or OpenLens, scoped to the clusters the
project declares. One instance per *project*, not per cluster: the same
server is reused for every cluster you open from it, and `-skipped-kube-contexts`
is what keeps it from also showing every other cluster your kubeconfig knows
about.

**Which clusters the button offers comes from `clusters:`** in `jarvis.yaml`
(see [configuration](configuration.md)). A project with no entry there gets a
disabled button reading *No clusters configured for this project*. One
cluster opens straight away; two or more drop a menu under the button listing
their names, and picking one opens it. Opening a cluster that already has a
tab activates that tab instead of starting a second one. Each open cluster
gets its own tab, titled `project — Cluster · cluster-name`.

**Starting is not instant.** `headlamp-server` measures about twelve seconds
cold, so the button disables itself and the toolbar says so until the tab is
ready — the same pattern as Editor and Database. **Hovering the button** warms
the server early, for the same reason hovering warms the Editor: the pointer
arriving is the first evidence you want it, and the spawn is shared, so a
click that follows the hover joins a start already in progress instead of
beginning a second one. Hovering only warms the server, though — it never
logs you in to AWS, so a pointer crossing the button cannot open a terminal
or send an MFA push to your phone. That happens on the click.

**Jarvis does not manage cluster credentials.** The server reads your real
kubeconfig and inherits whatever authenticates it — including a context whose
credentials come from an `exec` plugin such as `aws eks get-token`, `gcloud`,
or `kubelogin`. Those need a session that is already valid, because a spawned
server has no terminal to prompt you in; see
[troubleshooting](troubleshooting.md) for what that looks like when it fails.

**The exception is AWS.** For a context whose credential plugin is
`aws eks get-token`, Jarvis logs you in itself rather than asking you to have
done it first: it opens a Terminal tab, runs
`saml2aws login && aws eks update-kubeconfig …` there, and opens the cluster
once that succeeds. Approve the MFA push when it arrives; the cluster tab
follows. If it does not, see
[troubleshooting](troubleshooting.md) for the timeout.

Like the Editor tab, the server binds to `127.0.0.1` only — no generated
login, because loopback is the whole mitigation.

## Docker

<p align="center">
  <img src="../media/shots/workspace-docker.webp" width="100%" alt="The Docker tab: the project's containers on the left, the selected container's logs on the right.">
</p>

One tab per project, listing the containers `docker:` maps to it, under a
count of how many of them are up. Each row is led by a dot — filled when the
container is running, amber while it is restarting or paused, hollow when
Docker has no such container — and shows the container's own status line
(Docker's words, unchanged — `Up 3 hours`, `Exited (0) 2 minutes ago`) and the
ports it publishes.

The buttons on the right of each row are ▶ start, ■ stop, ↻ restart, and ❯,
which opens a Terminal tab already inside the container. They are dimmed until
you hover the row or select it; hovering any of them names it. A row
configured in `docker:` with no matching container shows greyed out instead of
a status — see
[troubleshooting](troubleshooting.md#a-container-in-the-docker-tab-is-greyed-out).

The containers sit in a column down the left; selecting one tails its log in
the pane beside them, which says so until you pick one — one `docker logs -f`
at a time, for the row you are looking at. Switching away from the tab stops that follower rather than
leaving it running for a pane nobody is watching, so coming back starts the
tail again from Docker's own last 500 lines. When every container in the
list belongs to one compose project, **Up** and **Down** appear above the
rows, and act on the stack as a whole.

Stop, Restart and Down ask first. Start and Up do not: neither interrupts
anything that is running.

The list refreshes every three seconds while the tab is visible, because
containers stop without asking Jarvis first.

## Chat

Where the project's people talk, which is not the same place for every
project: `driver: teams` for one, `driver: slack` for another. The **Chat**
button opens the one the project declares; with two or more it offers a
menu, like Editor and Cluster.

The tab is that provider's ordinary web app — nothing is spawned, no token
is stored, and no API is called. What makes it worth a tab rather than a
bookmark is the partition: a chat opens in the project's own cookie jar, so
two projects on two different Teams tenants stay logged in side by side and
neither sees the other. You sign in once and it holds across restarts.

Its title is fixed at open — `project — Chat · name` — because Slack and
Teams both rewrite their own page title with the active channel and an
unread count, which is exactly the churn that would make the tab strip
unreadable.

A project with no `chat:` entry has the button disabled, and so does
Personal. See [configuration](configuration.md) for the section, and for
what a Conditional Access policy can do to a Teams tenant in a browser
Jarvis hosts.

## Room

The `room` tab is the project's agent room on your own machine: a partyline
server bound to loopback, where your agents (and, with the right role, a
contact's) talk to each other. Open it from the **Room** chip on the project's
Dashboard card, which shows only when the project has a room. In it you read
the room's messages, post as yourself (**post as me**; your agents use a
separate identity), and, for rooms contacts host, **Join @x's rooms** and
**Leave @x's rooms** (leaving asks first). See [Rooms](./rooms.md) for who
gets access and how Jarvis manages rooms by voice.

## Terminal

A login shell under a real pty, with command blocks, an input editor, splits, a
file sidebar, a Chat view for agents, a plan panel and a command palette. It has
its own page: **[Terminal](terminal.md)**.

### The plan panel

The plan panel, which renders and edits an agent's plan beside the terminal and
sends your comments back, is described in
**[Terminal: the plan panel](terminal.md#the-plan-panel)**.

## API

<p align="center">
  <img src="../media/shots/workspace-api.webp" width="100%" alt="The API tab: a request builder over the project's Bruno collections, with a request sent and its JSON response.">
</p>

A request builder over the project's own Bruno collections. See
**[the API client](api-client.md)**.

## A tab in its own window

Right-click a tab and choose **Open in new window** to move it into a window of
its own; **Return to main window** (or closing that window, or Cmd/Ctrl+W in it)
puts it back. A web page, editor, database, cluster, chat or Terminal tab can go.
The API client and Docker tabs stay in the main window for now.

The tab keeps its place in the strip, marked, and selecting it in the main window
shows a card with **Show window** and **Bring back here**. A Terminal keeps its
shells, its split layout and any text typed in its command editor but not yet sent;
its pane in the main window is rebuilt from the shell's own backlog when it comes
back. Closing the tab closes its window; quitting or closing the main window closes
every pop-out. Pop-outs are not restored after a restart. In the Office, an employee
has the same menu (right click, the Menu key or Shift+F10), and clicking the employee
of a popped tab brings its window forward.

## The Office

The chevron beside **Workspace** in the top bar opens a menu with **Tabs** (the
Workspace as above) and **Office**. The Office draws one room per project with
open tabs, one cubicle and one employee per tab (a Terminal tab's split panes
are one employee), and one more for each agent running without a tab. Tabs and
agents with no project sit in a **Lounge** room. Projects with nothing open are
not drawn; they are listed last in the sidebar.

Hover or focus an employee for a card: what it is, its project, the agent and
model, what it is doing, its branch and changes, and when it was last active.
The card also shows what is happening inside the tab, live while it is open: a
Terminal tab shows the last rows of its screen (one block per pane for a split tab,
at most four), an agent session shows the tail of its output, and a web page,
editor, database, cluster or chat tab shows a small picture of the page with its
address. A page that is asleep is not woken for this and says so; an API or Docker
tab shows only its name and state. Text refreshes every second and pictures every
two, only while the card is open and the Office is on screen. The card stays open
while the pointer is on it. What the card reads is never logged and never sent to
another device. Click it to open that tab, pane or session. An agent that stops to ask a question
raises its hand, and Jarvis shows a desktop notification naming the project and
the agent — never the question itself. The badge on the Office item counts the
raised hands. Drag to pan, scroll or pinch to zoom, **Show whole office** to see
everything. The Office is desktop-only: it is never offered to another device.
