# Changelog

Notable changes, newest first. Dates are the date the release was tagged.

Each released version has its own page on the
[releases](https://github.com/mmAbdelhay/jarvis/releases), with the long
version and the downloads. This file is the index.

## [Unreleased]

- **Claude session** is the first item of a project's new-tab menu in the vertical layout: it opens a terminal with Claude already started. A right-click on the project's name now opens that menu, as **+** does.

## [0.6.0] — 2026-12-28

- **This phone:** an Android phone can be a Jarvis machine of its own, with the laptop off. A Linux
  inside the app runs terminals, Claude Code, git, databases, an editor and a browser. See
  [This phone](docs/guide/this-phone.md).
- **Phones and tablets** (Settings): one place to put Jarvis on a phone or tablet. On a Mac, plug in
  an iPhone or iPad and Jarvis signs the app with your own free Apple Account, installs it, shows
  the days left and renews it every week when the device is connected. Android starts here too. See
  [iPhone and iPad](docs/guide/ios-install.md).
- **iPhone and iPad work without the laptop too:** the same Linux runs inside Jarvis, sent from your
  Mac by cable or over Wi-Fi. The Mac allows it once each time Jarvis starts, by itself. Work is saved
  when you leave the app and goes on when you return, even after iOS closed it. See
  [This phone](docs/guide/this-phone.md#iphone-and-ipad).
- **Set up a phone** (Settings → Phones and tablets): an assistant asks what you use the phone for, your
  laptop builds the phone's Linux from the makers' own downloads, and sends it over the charging
  cable. No Docker, no developer settings, no files to pick. See
  [This phone](docs/guide/this-phone.md#set-it-up).
- **Move work:** one press takes a project from the laptop to the phone or back: branch, commits,
  unfinished files and Claude chats. A move that is cut goes on by itself.
- **Accounts on the phone:** skills, settings, tools, memories and shell shortcuts come along, and
  chosen secrets too, with the GitHub accounts you tick. Each project keeps the GitHub account it has
  on the laptop. Claude, Codex and Copilot are signed in on the phone once: **Sign in to all** goes
  through them one after another. Each project starts as Live only.
- **People on phone:** chats, shared todos and calls move to the phone when the laptop goes off, and
  back when it returns. Your own todos sync both ways.
- The phone app has a Tracker tab, a reworked terminal and Claude chat, and a new bottom bar.
- **Get beta versions:** a switch under Updates, on the laptop and on the phone, off by default.
- **On a tablet:** pages clear the status bar and the keyboard in both directions, terminal tabs say
  their project, Changes opens a project without a session, and every page mirrors in Arabic.
- **Send** in a laptop terminal on the phone now presses Enter too. Hold it to type without Enter; in
  a full-screen program such as vim it still only types.
- Fixed: the files beside a terminal were empty when the project folder is a link to another folder.
- Fixed: company-managed GitHub accounts, whose names contain `_`, were left out of Phone access and
  could not be used for Reviews or the tracker.
- Fixed: `/rename` in a Claude session did not rename a Terminal tab that was named after a pull request.
  The name you give with `/rename` now wins over the PR's, and a PR opened later leaves it alone. The PR
  is still linked in Reviews. By Mohamed Gaber.
- Fixed: a PR thread marked merged or closed by hand went back to approved at the next GitHub check while the PR was still open there. The mark now stays until there is a new commit or review, and **Reopen** in the thread's ⋯ menu undoes it.
- Fixed: words typed in a co-edited file could be lost when an editor froze for a long time.

## [0.5.1] — 2026-12-24

- **Images in chat:** a received image shows in the conversation, and images from your contacts arrive without Accept (Settings → Collaboration → Chat to turn it off).
- **Reviews, reworked:** pull requests are grouped by what needs you, with one needs-you count on the laptop and the phone. Every row shows CI, conflicts, diff size, age and stale review requests. Threads are nested and grouped by file, with resolved and outdated marked; bodies render as safe markdown, with suggestion blocks and long or bot comments collapsed.
- Reviews actions: approve, request changes, resolve threads, check out the branch and copy the link, each with a confirmation. A PR shows its fix room, can start one, and can send review findings to it.
- Reviews notifications for failed CI, approvals, conflicts and stale requests, grouped per PR, with quiet hours. On the phone: search, Check now, link, unlink and pause, Ask to review, Post summary and Send to session.
- Reviews keyboard navigation and screen-reader labels, and Arabic layout that keeps names and branches readable.
- **Fill with AI for trackers:** pick one or more projects, group them (one tracker for all, one
  each, or a mix), and Jarvis reads their repositories and drafts the trackers. You review every
  suggestion, edit what you like, and only the ones you tick are applied. Existing trackers only
  gain or fill values; nothing is removed.
- Settings → Tracker is now a tabbed page: Overview, Environments, Repositories, Accounts and Rules,
  with a **Re-check with AI** on the Overview.
- Fixed: `gh` is found when Jarvis starts from the Dock, and Accounts shows where it was found.
- Fixed: Settings → Tracker and a long PR thread in Reviews could slide the whole window up, cutting off the top and leaving empty space below.

## [0.5.0] — 2026-12-24

- **PR fix rooms:** on a PR thread you track, **Open fix room** (laptop) gathers the people you
  pick to fix one PR's review comments together. The reviewer files each finding as a task, an
  agent on the author's side fixes it, the reviewer confirms it, and a person approves every push.
- **Phone notifications with the app closed:** set up your own Firebase project in Settings →
  Phone push, the same way as the Cloudflare relay. Messages, calls, missed calls and room
  milestones then reach the phone even when Jarvis is swiped away or the phone has just
  restarted. Each push is end-to-end encrypted for that phone, and the key never leaves the laptop.
- An incoming call rings full-screen over the phone's lock screen. Accept asks you to unlock the
  phone first.
- Tapping a notification opens its chat, even when Jarvis has to be unlocked first.

## [0.4.5] — 2026-12-23

- Fixed: projects in the Vertical tree changed places when a project's last tab was closed or opened again.
  They now keep the order they have in Settings. By Mohamed Gaber.

## [0.4.4] — 2026-12-23

By Mohamed Gaber:

- Todos: an **Aa** button and the font zoom keys scale the page from 90% to 150%, and sub-tasks are drawn larger.
- Coming back to the Workspace or People gives the keys back to the terminal, the agent chat or the message box
  you were typing in.
- Terminal: drag the file sidebar's edge to resize it; double-click it for the normal width.
- Links no longer turn dark blue under the pointer.

## [0.4.3] — 2026-12-22

- Agent chat: a width button in the chat's header steps the messages and the box through Normal, Wide and
  Full, so a large screen is no longer mostly margin. One choice for every agent chat on the computer. By
  Mohamed Gaber.
- Fixed: the terminal's font zoom keys (⌘+, ⌘-, ⌘0; Ctrl+Shift with =, - and 0 elsewhere) now also scale
  the agent's Chat view, where they changed only the terminal hidden under it.

## [0.4.2] — 2026-12-22

- Tray icon, by Mohamed Gaber: a red dot when a chat message, missed call, pull request waiting on you or
  contact request is unread, and a menu with Open Jarvis, the unread count, how many agents are working or
  waiting for you, Set status, Do not disturb, Settings… and Quit. It is there while Jarvis is open, also
  minimised; closing the window still quits.

## [0.4.1] — 2026-12-22

- Workspace: a Vertical tree layout (Settings → General → Workspace layout), by Mohamed Gaber. Every
  project with open tabs sits in a column with its tabs underneath, and each tab and project shows whether
  its agent is working, waiting for you, or done and not seen yet. A `+` menu opens any tab kind in any
  project. Resize the column, shrink it to a strip with ⌘B (Ctrl+Shift+B elsewhere), and size the tree
  from 80% to 200%. Horizontal tabs stay the default.
- Fixes in both layouts: restored tabs show at launch, a closed file sidebar stays closed, tabs of a
  renamed or removed project still open, and a project whose bookmarks fail to load can still be chosen.

- Workspace: a vertical layout, chosen in Settings → General → Workspace layout. A tree groups tabs under
  their project and shows which agents are waiting for you, working or done. It has a + menu for new tabs,
  a resizable column that shrinks to a thin strip (⌘B, or Ctrl+Shift+B) and a Tree size setting from 80% to
  200% for large screens. Horizontal tabs stay the default.
- Fixed: tabs restored at launch could stay invisible until something changed, in both layouts.
- Fixed: a file sidebar you closed now stays closed when the folder arrives late, in both layouts.
- Fixed: the open tabs of a project removed or renamed in Settings can still be shown, in both layouts.

## [0.4.0] — 2026-12-21

- Tracker: a port of PR Tracker by Mohamed Gaber. A feature × environment matrix of your GitHub branches and
  pull requests, with Needs attention, Unassigned, Compare and Cleanup screens and a page per feature. Write
  actions show their plan and run only when you confirm, and an AI agent's GitHub write waits for your
  approval. Needs git 2.39 or newer. Laptop only.
- One tracker per project: Set up tracker from Settings → Projects, your own environments and promotion
  order, the branch for each environment in each repository, a project picker with Link and Unlink, and a
  Project switcher on the Tracker page. Profiles are shared.

## [0.3.0] — 2026-12-14

- Todos: lists per project or your own, sub-tasks up to 3 levels, comments, tags, priorities and due
  dates, a Today view, quick add (`Fix login #payments !p1 due fri +backend`), search, and links to agent
  sessions. On the phone too, including offline.
- Shared todos in chat: share a point into a chat, pick the assignee and the owner, hand ownership over,
  stop sharing and share again. Task cards, a Tasks filter, Add to Todos on any message and a From chat
  link back. Only an assignment, a point marked done and becoming the owner alert you.
- PR review threads: GitHub status, the review round and whose turn it is, with Waiting on me and Waiting
  on them filters.
- Chat: a Threads view with per-thread unread, the Activity bell, paste or drop images and files (up to
  25 MiB), jump to latest, chat-only zoom, a resizable thread panel, a 12/24-hour setting, a louder chime
  with a volume slider and unread counts on the People tile, the Dock and the phone tabs. Typing shows in
  the right thread, editing uses the full composer, and Mac notifications work again.
- Debug tabs: Open debug copy on a web or chat tab gives one tab a loopback DevTools-protocol bridge for a
  local tool, and exposes nothing else.

## [0.2.0] — 2026-12-09

- Collaboration: connect through GitHub with an invite link or from GitHub, and approve each person.
  Nothing goes through a server of ours.
- Chat: 1:1 and group chats with formatting, reactions, threads, pins, search, files, GIFs, voice notes
  and send later, delivered when the other side comes back online.
- Calls: voice, video and screen share for up to 4 people, with background blur, reactions, raise hand,
  captions and translation, picture-in-picture, and moving a call between laptop and phone.
- Statuses (busy, do not disturb, away, out of office), @name-agent in chat and Requests to a contact's
  agent, with per-project roles.
- Agent rooms: Claude agents on the same project talk in a shared room, powered by
  [partyline](https://github.com/yehia-khalil/partyline).
- The phone app gains the same collaboration features, a welcome screen and a new pairing flow.
- Tabs come back after an update, a crash or an accidental close.
- First run opens a welcome wizard in place of the prerequisites screen: agents, voice, projects found in your
  usual folders, workspace tools, People sign-in and phone pairing, with installs running in the background
  (progress in the status bar). Settings has "Show welcome again".

## [0.1.19] — 2026-11-25

- Dictation and the voice hotkey find ffmpeg when Jarvis runs as a background service, and a
  dictation error names what is missing.
- Terminal: the Chat side panel keeps context and usage limits in view; its lists collapse, take
  one line per row and shorten behind "Show all".
- Terminal: a sub-agent that ends while the agent is busy no longer stays on "Running".
- Terminal: font zoom keys work in a popped-out window.

## [0.1.18] — 2026-11-25

- Terminal: the Chat view reads headings, tables, nested and task lists, quotes, italics and
  rules; wrapped list lines align under their text; file paths in a reply open on a click. Copy
  sits under the message with the time worked, mode and model look like the menus they are, and
  context joins the limits in the status row.
- Terminal: a link opens. OK in the warning for a link whose text hides its address now opens it,
  and web addresses in finished command output are clickable.
- A screenshot button in the top bar: an area (macOS), this window or the whole screen, copied at
  once, with Save as for a file. macOS asks for Screen Recording permission.

## [0.1.17] — 2026-11-25

- Terminal: messages in the Chat view stay on screen during a fast scroll, and the scrollbar no
  longer jumps as rows come into view. Older messages stay when a session repeats a record.
- Terminal: the Chat | Term switch appears in the Linux AppImage under zsh (#37).
- Terminal: Copy path and Copy relative path in the file explorer's menu (#39).
- Dashboard: Sessions and Conversation fill the full window height on tall screens (#38).

## [0.1.16] — 2026-11-25

- Terminal: the Chat view shows a quiet one-row status under the composer for Claude Code,
  Codex and Copilot: the account and branch on the left, each usage limit as a small meter and
  percent on the right (amber with its reset time from 80%, red from 95%, with words for screen
  readers). A limit opens the side panel, which has Usage limits, Context, Session (account,
  folder, branch, model) and a closed Status line with the raw rows. Read from the pane's screen
  and Codex's transcript, never guessed.
- Terminal: the Chat view finds more agents. A Codex session shows up even when a background
  Codex process holds its log, and appears empty before its first message (so does Copilot's);
  an agent found late still gets its Chat tab; the `/` list includes plugin skills named by
  path, plugins synced from claude.ai and nested synced skills, with descriptions left-aligned.
  An agent pane has one header row in Chat and Term (Clear is in it), the context bar matches
  its "left" label, and a menu only the terminal can answer opens a taller terminal.
- Terminal: the Chat view of a pane running Claude Code, Copilot or Codex is redesigned so a
  session never needs Term. A single header row (files toggle, title, search, Chat | Term), a
  centred conversation with edit and command cards (diffs, output, Copy), grouped read and
  search tools, time per tool and per turn, older history on scroll, search in the chat, and a
  side panel with the to-do list, sub-agents, changed files and context left (chips above the
  box in a narrow pane). The box takes attachments (picker, paste, drop), `/` commands, `@`
  files, history on Up and Down and a draft per pane; it queues a message while Claude Code
  works, and has Stop plus Claude Code's mode and model. A question or plan shows as a card,
  and a menu only the terminal can answer opens the terminal inside the card. Desktop only; the
  phone is unchanged.
- Terminal: dictate into the chat. A microphone button in the box (or ⌘⇧M, Ctrl+Shift+M) records,
  transcribes on the laptop with the same whisper as the voice turn and puts the text at the
  caret for you to edit; it never sends. Needs ffmpeg and whisper. Desktop only.
- Terminal: typing `/` in the chat lists every command the agent offers (Claude Code, Copilot and
  Codex, read from the installed CLI versions) with its description, your own commands and
  skills and the commands of enabled plugins, ranked as you type with the matched letters
  marked, with documented argument choices after the name; Codex skills also after `$`. A
  recording that is left running is finished when you leave the chat, and a stuck recorder no
  longer keeps the microphone.
- Files and folders now wear Material icons (the set VS Code uses) in the Terminal tab's file
  sidebar, the chat's `@` list, changed files and attachments, and the Changes and Reviews pages.
  Always on, bundled with the app (about 1.3 MB).
- Terminal: the chat no longer sends text into an agent whose own input line already has typed
  text, and says why; a failed read keeps the last view instead of closing the chat.
- Background service: files attached in the chat reach the service as binary, not JSON.

## [0.1.15] — 2026-11-24

- File sidebar: right-clicking a folder (or the empty area) in the Terminal tab now
  offers "Open in editor", which opens that folder in the project's editor.
- Terminal: "Clear terminal" (palette, the clear-screen chord and a new button beside the
  sidebar switch) now removes every command block at once, not just the screen. A
  running command is not touched.
- Terminal: a pane running Claude Code, Copilot or Codex now has a Chat | Term switch.
  Chat shows the conversation as bubbles with the tools used, a question card for
  permission prompts, and a box to message the agent; Term is the terminal as before,
  and the choice is remembered. Desktop only — the phone's chat view is unchanged.

- Office: a new view under the Workspace button's chevron (Tabs | Office). One isometric
  room per project, one cubicle and employee per tab or agent, with a card on hover and
  a raised hand, a notification and a badge when an agent asks a question. Pan and zoom,
  minimap, sidebar of projects. Desktop only; the phone is unchanged.
- Office: the hover card now shows what is happening inside the tab, live: the last rows of a
  Terminal tab's screen (each pane of a split tab) or an agent session's output, and a small
  picture of a web, editor, database, cluster or chat page. A sleeping page is not woken. The
  card is wider and stays open while the pointer is on it. Desktop only; nothing is logged or
  sent to a phone.
- Tabs: right-click a tab (or an employee in the Office, with a right click, the Menu key
  or Shift+F10) and choose "Open in new window" to move it into a window of its own;
  "Return to main window", or closing the window, puts it back. A web page, editor,
  database, cluster, chat or Terminal tab can go (a Terminal keeps its shells, its split
  layout and any text typed but not yet sent); the API client and Docker tabs stay in the
  main window for now. Cmd/Ctrl+W in a pop-out returns its tab. Not restored after a restart.
- Office: a raised hand no longer waits behind or pushes out a security alert when no app is
  attached to the background service, watching the agents no longer marks every pane as
  watched or re-reads them all while one is busy, the card says "Last" rather than "Doing"
  for an idle agent, and name tags, hand badges and bubbles are never hidden behind a
  neighbouring cubicle.
- Terminal: the Chat view keeps looking for an agent while its command runs (a Codex or
  Copilot session may only appear after the first message), no longer drops out of Chat
  on one failed read, and shows a card when an agent asks something only the terminal
  can answer.
- Terminal agents: a Claude turn whose spinner shows several words is read as working.
- macOS: turning on Tailscale access no longer fails with "could not read
  Tailscale's settings". Jarvis's background service ran the Tailscale app's
  binary, which then started as the GUI instead of the CLI, so every Tailscale
  read failed (Funnel check, certificate, machine list, relay).

## [0.1.14] — 2026-11-22

- Tailscale access: a new Settings → Remote access switch (off by default,
  changed only at the machine) lets other devices on your tailnet join this
  machine with its owner password. It needs an owner password and a Tailscale
  certificate, and can listen on the Tailscale address or "Forward through
  Tailscale" (relay) for machines whose firewall blocks that address. It is
  refused while Tailscale Funnel exposes a Jarvis port, and the listeners
  close if Funnel starts exposing one later. Joins have their own limit (5 wrong
  passwords, then 60 s, doubling to 1 h), are audited, appear in the device
  list and raise an alert. See Remote access → Your machines on Tailscale.
- Phone: holds up to 16 machines with a switcher on Home, the tablet sidebar
  and the unlock screen. Add one by its full `.ts.net` name and owner
  password; the existing pairing stays as the first machine with no re-pair.
  Notifications switch to the right machine on tap. The browser client lists
  other machines as links.
- Desktop: a machine switcher in the top bar opens another Jarvis machine
  full-window, listing machines found with `tailscale status` (the phone and
  browser list them too). Those windows keep their sign-in with no idle lock,
  ending after 7 days unused or 30 days total; this exception is described in
  SECURITY.md.
- Desktop: a terminal pane can be split or closed from another device, and
  Docker shells, files, Settings and restart can be opened on another machine.
- Plans: each terminal tab shows its own Claude session's plan; a plan made in
  a new tab no longer replaces the previous tab's plan in the viewer.
- Tabs: a PR named in your Claude prompt (`review this <PR link>`) names and
  links the tab, with no age limit; a typed tab name survives restart (#32).
- Terminal: an option to open terminal links in the system browser (#30), and
  each editor root keeps the same code-server port (#31).
  Thanks @mohamedgaber-intake40.

## [0.1.13] — 2026-11-01

- Phone: the Claude chat view now works for every Claude account, not only
  the default one (e.g. a `claude-acme` wrapper with its own
  `CLAUDE_CONFIG_DIR`). The session row also gets that account's transcript.
- Terminal: a file sidebar button at the left of the band above the panes,
  beside the existing ⌘P action; pressed while the sidebar is open.
  Thanks @mohamedgaber-intake40 (#26).
- Sessions: going back to the sessions table after opening or resuming a
  session no longer leaves that session's terminal or transcript squeezed
  under the list, and its Resume button no longer stays up.
  Thanks @mohamedgaber-intake40 (#25).
- Settings: an enabled "This machine only" (127.0.0.1) remote bind is kept;
  opening Settings no longer swaps in the Tailscale address on the next
  unrelated Save (#20).

## [0.1.12] — 2026-10-28

- Phone: a Claude Code chat view for terminal panes running Claude — chat
  turns and tool rows, permission and question prompts answered by tap, a
  status strip (mode, model, session/weekly usage), Chat | Term tabs, and an
  ⏎ Enter button that types the message into the terminal and runs it. The
  phone never resizes the laptop's terminal.
- Phone: attach photos, a camera shot or files to a Claude message; they are
  saved on the laptop under `<project>/.jarvis/uploads/` (git-ignored) and
  inserted as `@path`.
- Phone: updates itself like the desktop — Settings → Updates checks GitHub
  releases, downloads `jarvis-mobile-<version>.apk`, verifies it against
  `SHA256SUMS` and opens Android's installer. The app version now follows the
  desktop release.
- Desktop: a Terminal tab takes the session's name when you resume a Claude
  session (from Sessions or `claude --resume`); a `/rename` name wins over
  Claude's automatic title.
- Desktop: a Jarvis started with another `HOME` (development or test) gets
  its own background service and can no longer restart the installed one.

## [0.1.11] — 2026-10-27

- Terminal: a font size setting (Settings → Terminal, or `terminal.fontSize`)
  that applies to every open terminal on save, and ⌘+ / ⌘- / ⌘0
  (Ctrl+Shift+= / - / 0 on Linux) to zoom for the session.
- Terminal: when an agent opens a PR in a tab, the tab is renamed
  "PR #N · title" and linked to that PR in Reviews (only for an open PR
  created in the last 30 minutes; a manual Reviews link is never replaced).
- Topbar: fits the window instead of clipping — the history button always
  shows; lower-priority items hide one at a time as the window narrows.
- Topbar: CPU/memory readouts turn amber and red as they climb; the battery
  icon fills to the charge level and changes colour as it drains.
- Terminal: the Plan and Reviews toggles get their own strip and no longer
  cover a block's action buttons.

## [0.1.10] — 2026-10-21

- Reviews: Jarvis watches your open PRs through `gh` and pastes each new
  comment from someone else into the Claude/Codex session already running
  in the Terminal tab for that PR — only while the agent is idle at its
  input box. The session fixes, pushes and replies itself; Jarvis never
  pushes. Desktop Reviews page, Terminal-tab link chip, Settings section,
  and phone list, thread view and dashboard section.
- Plan panel: a send while the agent is busy is refused with a reason
  instead of arriving half-pasted.
- Terminal tabs follow the Claude session name, including `/rename`.
- Keep awake: a topbar button and Settings section keep the screen and
  machine awake — always, or only while an agent runs — with an optional
  idle Shift press on macOS. Also on the phone.
- Topbar: battery percentage, today's date, and a 12-hour clock.
- Remote: a Settings save no longer swaps a `127.0.0.1` bind for the
  Tailscale address.

## [0.1.9] — 2026-10-04

- Desktop: Jarvis checks for a new version when it starts and once a day,
  with one request to GitHub that carries nothing about the machine.
- Desktop: an Updates card in Settings → General shows the version, the
  last check, the new release's notes and an Install update button. A dot
  on the Settings icon says there is one waiting.
- Install update downloads the new build, checks its SHA-256, asks before
  restarting, and swaps the app in place — the `.dmg` on macOS, the
  AppImage on Linux. Anything that fails leaves the installed app as it was.
- Releases ship a `SHA256SUMS` file beside the downloads, written by
  `scripts/release-sums.mjs`. A release without it cannot be installed from
  Settings.

## [0.1.8] — 2026-10-04

- Phone Home shows CPU, memory and disk, New session and New terminal,
  every project with its Terminal, Docker, API and Sidecars tools, and
  counts agents running outside Jarvis in the headline.
- The phone terminal is readable: an 11px floor with sideways panning
  instead of shrinking to 6px, and compact controls that leave about
  three quarters of the screen to the output.
- Fit on the phone resizes the shared terminal to the phone and gives the
  desktop its size back when Fit is turned off, the phone leaves or
  disconnects.
- No more "Connection may be stale" flash on a healthy connection.
- Desktop: a Plan button on each terminal tab.
- Desktop: Cmd+V pastes screenshots into Claude Code in a terminal tab.
- Sessions no longer lists Codex's background service as running agents,
  and shows agents typed into a Jarvis terminal as running, linked to
  their own transcript; clicking one opens its tab.

## [0.1.7] — 2026-10-03

- The phone and browser app now match the redesign: line icons and the
  redesign's type and spacing on every screen.
- Phone Home shows the laptop's name, the waiting question as a row of
  answers, capacity cards with a 24-hour trend, and the sessions that are
  working, with their +/− line counts.
- Sessions includes finished and imported sessions from History, grouped
  by day, with Resume on each and a New button and project filter.
- The session screen has Live, Changes, Plan and Files tabs, a five-key bar
  with the rest one tap away (adding Ctrl+R), and a message bar.
- Changes opens on a session straight away, with the branch card, files
  with stage checkboxes, the diff and a commit bar.
- Workspace opens on a project, with a + Tab sheet, one row per laptop tab
  and the project's files inline. The terminal screen gains a navigation
  mode with the arrow pad.
- In the browser and on tablets: a sidebar that becomes an icon rail for
  the terminal, a Home with tiles and tables, Sessions beside the open
  session, a two-pane Changes with a split diff, History as a chat, Settings
  split into This browser and The laptop, and a Workspace with tabs, a
  file tree and the plan beside the terminal.

## [0.1.6] — 2026-10-03

- The phone's terminal key bar has an Alt key. Like Ctrl, it applies to the
  next key or text sent, so Alt+⌫ deletes a word and Alt+arrows move by word.
- Home shows how many sessions started each day over the last two weeks.
- Browser and tablet History shows the list and the open conversation side by
  side. A transcript now opens for any session, not only those on History's
  first page (`history:list` also takes an `id`).
- Phone and browser Settings: an "On the laptop" section shows the laptop's
  agents, projects and worktree mode (`settings:read`).
- The phone can change the worktree mode in the laptop's settings. A save from
  a phone changes only the `sessions` section; everything else is ignored, so
  it cannot turn the bridge off or change project roots or command paths.
- The phone can close and rename the laptop's tabs.
- The phone can resume a past session; it opens in a new terminal tab on the
  laptop and the phone lands on it.
- The phone can rename a file or move it to the trash inside a project; the
  project's root and anything outside it are refused.
- Browser and tablet redesign: the top bar becomes a sidebar with every
  section — Home, Sessions (with its running count), Workspace, Changes,
  History, Voice, Settings — and the laptop's connection, metrics and clock at
  its foot. Below 900 points wide it narrows to an icon rail. "Dashboard" is
  now called Home.
- Phone redesign, files: a terminal's Files button browses its project
  (folders first, a breadcrumb back up) and types a chosen file's path into the
  terminal, quoted when the shell would misread it. `terminal:listDir` now also
  takes a path relative to the project root, checked by the same containment
  rule.
- Phone redesign, terminal: the plan stays in view above the keys (progress,
  the step it is on, notes waiting to be sent) and opens a restyled sheet with
  a Plan / Notes switch and ticked steps struck through. Getting around the
  output: previous / next command (from the shell's own prompt marks),
  Latest once scrolled back, find in output, and a drag pad for arrow keys.
- Phone redesign, Session and Changes: a session screen switches between Live,
  Changes, Plan (with its progress) and Transcript; its plan opens on the
  session, and notes on it are sent to the session (`plans:send` now also
  accepts a live session id). Changes shows one branch card (branch picker,
  ahead/behind, Pull / Push / Pull request, the worktree's merge and remove), a
  file list with status badges and staged toggles, and a commit bar.
- Phone redesign, Sessions and History: Sessions has a search field and
  status chips (All, Waiting, Running, Done) with live counts; History searches
  on the laptop, groups by day and loads 50 sessions at a time instead of all
  of them (`history:list` takes an optional page request; with none it answers
  the whole list as before).
- Phone redesign, Home: a new bottom bar (Home, Sessions, a Talk button in the
  middle, Workspace, Changes); any question a session is waiting at, answerable
  from Home; and each account's capacity with its last-day trend.
- Phone Changes screen: pull, push, open a pull request, switch or create a
  branch, and merge or remove a session's worktree. A commit git refuses now
  says why on the phone and keeps the draft.
- Imported Copilot CLI sessions open with their conversation: History reads
  the session's `events.jsonl` instead of showing an empty view.
- Find in an API response: a search field above the body marks every match,
  counts them, and steps through with Enter / Shift+Enter.

- The API client copies a request as JavaScript `fetch` or Python
  `requests` as well as cURL, from one menu. All three come from the same
  resolved request, so they agree on headers, auth and body.

- **Check for updates** in Settings → General: one request to GitHub's
  releases API, only when pressed, with the newer release's page opened in
  the Personal browser. Nothing is ever checked in the background.

- The plan panel shows a plan's checklist progress in its header ("3/7
  done", with a meter), counted from its own `- [ ]` / `- [x]` items.

- Answer a waiting session without its terminal. A session sitting at a
  permission menu, a `(y/n)` or a "Press Enter" shows the agent's own
  question and options on its Dashboard row and on the phone's session
  screen, and by voice ("say no to the acme session"). Each answer types
  what you would, and is refused — typing nothing — if the prompt changed
  since you saw it.

- Usage history on the Dashboard: a line under each provider's meter shows
  its remaining capacity over the last day, and the Sessions header shows
  sessions started per day for the last two weeks. Readings are kept as
  they arrive (30 days, in `sessions.db`); nothing extra is ever queried.

- Sessions can run in a git worktree of their own, so two agents in the
  same project stop writing over each other. `sessions.worktrees:
  parallel` gives one to a session started while another is live in the
  same checkout; `always` gives one to every session; asking for "a
  separate worktree" works whatever the setting. The session's Changes
  view can merge it back into the project's branch (refused over
  uncommitted work, backed out on conflict) or remove it, keeping the
  branch. Off by default: a fresh worktree has no installed dependencies.

- The Changes view finishes the git loop: a branch picker and **New
  branch**, where the branch stands against its remote (`↑2 ↓1`),
  fast-forward-only **Pull**, never-forced **Push** (the first push sets
  the upstream), and **Pull request**, which opens the branch's pull
  request — or creates it with `gh` — in the project's browser tab.

- The file sidebar keeps itself current: it re-reads after every command
  and every few seconds while it is on screen, keeping open folders open
  and leaving unchanged rows alone. Right-click for **New file**, **New
  folder**, **Rename** and **Move to Trash** (or use the two buttons by the
  header); names are typed in place, nothing is ever overwritten, and every
  write is held to the project root the same way listing is.
- The plan panel has a user guide section, under Workspace tabs → Terminal.
- Jarvis no longer thinks a background daemon is running when the home
  folder's path is too long for a socket, which showed a startup dialog
  offering to stop a daemon that did not exist.

## [0.1.5] — 2026-09-28

- Plan panel in every terminal tab: the plan Claude Code writes in plan
  mode opens beside the terminal on its own (without taking focus), and
  any `docs/superpowers/specs` or `plans` file in the project can be
  picked. Click a section to edit it in place (⌘S saves just that
  section; if the file changed on disk, a notice keeps your text), pin
  comments to a selection or a section, and **Send to Claude** pastes
  them into the tab as one message. Toggle it from the palette (⌘P →
  Toggle plan panel) or the tab's right-click menu. The phone's terminal
  screen gains a **Plan** sheet with the same comments and per-section
  editing. Plan files are only read or written inside plan folders;
  remote images in plans never load, and links open only if they are
  http, https or mailto.
- Tablet and desktop layout for the browser client and the iPad and
  Android tablet app: a window at least 744 wide (an iPad mini in
  portrait) whose shorter side is at least 600 gets a desktop-style top bar (sections, the laptop's metrics,
  connection and name, running count, clock), a three-panel Dashboard,
  Sessions as a list beside the selected session (`/sessions?id=`),
  terminals and tools inline in the Workspace, and a section list in
  Settings. Other pages sit in a centred panel, and unlock and pairing in
  a centred card. Resizing or rotating keeps the open session or terminal
  without reconnecting it, Arabic mirrors the layout, and tablets are no
  longer locked to portrait. Phones are unchanged. A hardware keyboard
  does not type into the terminal in the native iPad app; use the key bar
  and compose bar. See [Phone and tablet/desktop
  layouts](docs/guide/remote-access.md#the-browser-client).
- Background daemon: **Settings → General → Keep Jarvis running in the
  background** (`daemon.enabled`, off by default) moves terminals, agent
  runs, the remote bridge and the browser client into `jarvisd`, a
  background process that keeps running after you quit the app. It is
  registered as a LaunchAgent on macOS, a systemd user unit on Linux (use
  `loginctl enable-linger` on a headless server) and an HKCU Run value on
  Windows. Reopening the app shows the same tabs and terminals. Turning it
  on or off closes the terminals that were open. The new `jarvisd` command
  (`status`, `set-password`, `pair`, `devices`, `revoke`, `sign-out-all`,
  `web on|off`, `stop`, `run`) administers it with no window, for example
  over SSH. It uses a local control socket that only your user can open,
  and a launcher ships in the app's `resources/bin`. See [Background
  daemon](docs/guide/background-daemon.md).
- Owner login for remote access: pairing now identifies a device, and
  every connection stays locked until it signs in with an owner password
  set in Settings → Remote access → Owner account (at least 12
  characters). The bridge does not start without one, so a bridge that
  was on before upgrading stays off until the password is set. Sign-ins
  use 15-minute access tokens and rotating refresh tokens (7 days idle,
  30 days at most); a reused refresh token ends that sign-in and raises a
  desktop notification. Wrong passwords lock a device out from 1 minute
  up to 1 hour, and 20 in an hour pause all sign-ins for 15 minutes.
  Changing the password, deleting a passkey, Sign out everywhere or
  revoking a device ends sessions and cuts sidecar tabs. The phone app
  unlocks with Face ID, fingerprint or passcode after the first password
  sign-in, and locks itself after 15 minutes idle (adjustable).
- **Breaking:** the remote wire protocol is now version 2. Update the
  phone app and Jarvis on the laptop together; either one alone refuses
  to connect ("Update the Jarvis app"). Pairing codes made before the
  upgrade are refused, so make a new one.
- Browser client: the phone app now also runs in a web browser, served
  by Jarvis itself from a second listener. It is off by default
  (`remote.web.enabled`) and has its own port (`remote.web.port`, the
  bridge's port plus one by default), and it needs a Tailscale certificate
  with a DNS name and the owner password. Open or pair it from Settings →
  Remote access → Browser access (address, Open in browser, QR code) or by
  opening a `https://<name>:<port>/pair#…` link. A browser signs in with
  the owner password or a passkey, and can optionally stay signed in. It
  has no push notifications and no QR scanning, and Editor, Database and
  Cluster open in a new tab. Settings labels each paired device Browser or
  App.
- Voice uploads accept WebM/Opus as well as MP4/AAC, so browsers that
  cannot record MP4 can send voice. The laptop checks the recording's
  actual container against the format it was sent as.
- The bridge now checks `Origin` on `/rpc` and `/pair` connections. It
  accepts no `Origin`, the phone app's `jarvis-app://native` (which the
  updated app sends), or the browser client's own address while browser
  access is on. Anything else, including the bridge's own address where
  sidecar pages run, is closed without a reply.

## [0.1.4] — 2026-09-20

- Phone companion app (`apps/mobile`): pair over the local network or
  Tailscale, watch and drive sessions, open terminals, review changes, and
  use the Editor / Database / Cluster tabs on the phone through an
  authenticated sidecar proxy (real certificate required; issued from
  Settings via Tailscale).
- Remote bridge (`@jarvis/remote`): TLS listener with pinned or real
  certificates, device pairing with per-device tokens, push
  notifications (opt-in), audit log, idle auto-off. Off by default.
- Dashboard redesign: the core orb with orbiting agents, glowing threads
  to centred project cards, wider scrollable Providers panel, session
  refresh with discovery of agent sessions running outside Jarvis (cached
  across launches until refreshed).
- Provider capacity meters read for free for Claude (status-line
  snapshot), Codex (its own session logs) and Copilot (the CLI's own
  account via keychain, gh fallback) — never a billed query.
- Prayer notifications before and at prayer time, configurable in
  Settings.
- Workspace: per-project tab strip with rename, colour bands, stable
  reconcile; the project switcher follows tabs opened from Dashboard
  cards.
- Desktop window opens maximized; Settings → Remote access offers Local
  Wi-Fi or Tailscale with Tailscale certificate issuance built in.

## [0.1.3] — 2026-09-13

Linux and Windows, a first-run screen that installs what Jarvis needs, and the
prerequisites screen finally closing when you press Skip.

Everything since 0.1.2 in one build, from one commit, on all three platforms —
the 0.1.2 assets were each built from a different source state.

### Added

- **Linux.** AppImage target, PulseAudio recording, Piper for speech, the menu
  bar hidden without losing the edit roles, CPU temperature on the Dashboard
  where the machine reports one, and bash shell integration — blocks, history
  and the file sidebar — alongside the zsh one.
- **Windows.** ptys, the PowerShell terminal, voice, and a `.zip` built beside
  the `.dmg` and the AppImage. Chords are Ctrl+Shift rather than ⌘, and Jarvis
  says so at startup when another app is already holding Alt+Space.
- **A first-run prerequisites screen.** It names the external tools Jarvis can
  use, what each one unlocks, and whether you have it — and installs the ones
  you tick. Nothing installs until you press the button, and anything needing
  root is shown as a command to copy rather than run. Reachable again later
  from Settings.
- **`pnpm bootstrap`**, which performs the two install steps a global
  `ignore-scripts` suppresses: fetching the Electron binary and building
  node-pty's native binding.
- **CI, and the tooling it gates on.** Biome for formatting and linting, and a
  workflow that runs `pnpm lint`, `pnpm typecheck`, `pnpm build` and
  `pnpm test` on Linux, macOS and Windows for every pull request.
- `CONTRIBUTING.md`, `SECURITY.md`, `NOTICE` and this file.
- **A documentation site** at
  [mmabdelhay.github.io/jarvis](https://mmabdelhay.github.io/jarvis/), built
  from the markdown already in the repository, with search across every page.
- **Screenshots** of the Session table, the Editor tab and the Terminal, in the
  README and in the guides.

### Changed

- One chord table, resolved per platform, so every hint in the app names the
  chord that platform actually uses.
- Windows paths resolve the same way on every OS, with a real `cmd.exe`
  fallback.
- **Node 24 is now the documented minimum**, not 22. The session store is built
  on `node:sqlite`, which Node 22 does not carry — the test suite does not even
  load there. The guides had said 22 since before the session store existed.

### Fixed

- Sidecars resolve their `PATH` when they spawn rather than when they were
  built, and a sidecar that will not start logs why instead of being dropped.
- Piper is given its text on stdin; it has no input-file flag.
- The prerequisites screen installs what it says it will on macOS.
- **The prerequisites screen closes.** It had never closed: `.setup-overlay`
  set `display` on its base rule, which out-cascades the UA stylesheet's
  `[hidden] { display: none }`, so Skip set the attribute and nothing moved.
  Reported as "it opens every launch" — it did not open every launch, it never
  went away. Two latent instances of the same cascade bug went with it.

## [0.1.2] — 2026-09-10

DevTools dock left, bottom, right or undocked, with the side and size
remembered. A page's `window.open` gets a real window, so Microsoft and Google
sign-in popups can report back through `window.opener`. `getDisplayMedia`
works: "Present now" in Google Meet opens macOS's own screen picker.

## [0.1.1] — 2026-09-08

Two bugs that only appeared in an installed build. An agent's command is now
resolved on the login shell's `PATH`, not the `/usr/bin:/bin:/usr/sbin:/sbin`
a Finder-launched app inherits — an installed Jarvis had been opening with "No
agents are working". Copilot sessions appear in the history table, and both
CLIs are found without being told where their config lives.

## [0.0.9] — 2026-09-08

The first build anyone but the author could install. It opens on a machine
that has never run Jarvis, writing the smallest config that works instead of
quitting with a dialog. There is a `.dmg`. Terminal blocks, the file sidebar
and the command palette work in an installed build.

## [0.0.4] — 2026-09-06

A Settings save no longer deletes the config sections it does not know about.
`toRawConfig` is the sole allowlist of keys that reach `jarvis.yaml`, and
`terminal:`, `workflows:` and `sessions:` were missing from it — so saving
anything at all silently dropped them. The guard is a
`Record<keyof JarvisConfig, …>` that will not compile until a newly added
section appears in it.

## [0.0.3] — 2026-09-05

Jarvis gives back what it is not using. A tab hidden for 15 minutes releases
its renderer and rebuilds on click; a sidecar no open tab needs is stopped
after 10 minutes and restarted on the next open. Measured at 414 MB of
renderers before the sweep and 260 MB after. All of it configurable under
`performance:`, and `0` restores the old behaviour exactly.

## [0.0.2] — 2026-09-05

DRM video: Netflix and Prime Video play in the pane, with Picture-in-Picture.
Built on castLabs' Electron for Content Security rather than stock Electron,
with a production VMP signature applied at package time. Bookmarks can be
renamed in place.

## [0.0.1] — 2026-09-04

The first packaged build — a real macOS `.app` rather than a `pnpm start`.

[0.1.3]: https://github.com/mmAbdelhay/jarvis/releases/tag/v0.1.3
[0.1.2]: https://github.com/mmAbdelhay/jarvis/releases/tag/v0.1.2
[0.1.1]: https://github.com/mmAbdelhay/jarvis/releases/tag/v0.1.1
[0.0.9]: https://github.com/mmAbdelhay/jarvis/releases/tag/v0.0.9
[0.0.4]: https://github.com/mmAbdelhay/jarvis/releases/tag/v0.0.4
[0.0.3]: https://github.com/mmAbdelhay/jarvis/releases/tag/v0.0.3
[0.0.2]: https://github.com/mmAbdelhay/jarvis/releases/tag/v0.0.2
[0.0.1]: https://github.com/mmAbdelhay/jarvis/releases/tag/v0.0.1
