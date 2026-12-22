# Collaboration

Collaboration lets you connect Jarvis to other people by their GitHub identity.
You sign in with GitHub, create an invite link, send it to someone, and when
they paste it into their own Jarvis it checks the invite against your public
GitHub account. Beyond signing in, invites and contacts it covers rooms, calls and where each
part lives in the app.

## Set it up once

Jarvis ships with its own GitHub app, so you do not register one. Open
**Settings → Collaboration**, press **Sign in with GitHub** and then choose
how people reach you (see "How people reach you" below). That is all.

To use your own GitHub OAuth App instead, open the **GitHub app** fold in
Settings → Collaboration and paste its Client ID (the app needs **Enable
Device Flow** ticked; do not generate a client secret). Restart Jarvis
afterwards: the client id is read once at startup. This is optional and
advanced.

## Where things are

| What | Where |
|---|---|
| Sign in, how people reach you, device key, your status and Do Not Disturb, blocked list | **Settings → Collaboration** |
| Your status and status message, copying your device key, Add person, Sign out | the avatar menu (your GitHub photo) at the right of the top bar |
| Contacts, chat, files, calls, roles, Remove / Block / Unblock | **People** (top route) |
| Your GitHub followers and following who are on Jarvis, invite link, pasting someone's link | **People → Add person** (tabs **From GitHub** and **Invite link**) |
| "Let people find me on GitHub" | **Settings → Collaboration → Your identity** |
| Contact requests, proposed edits, agent messages and replies, live-session invitations, missed calls | **Inbox** (the bell in the top bar, next to History, ⌘⇧A; People has a "connect requests waiting" link to it; on a paired phone, its own Inbox) |
| The project's room, joining and leaving a contact's rooms | **Workspace → Room** tab |
| What you sent a contact's agent (and its reply), and a read-only **Share view** of a session or terminal | **People** thread header and thread (the same list is in the profile) |
| Live co-editing | the strip above the **Editor** tab |
| An incoming call, the call window, a minimised call | the call toast, the in-call window and the pill in the top bar |

The bell's badge counts what is waiting across requests, edits and agent
messages, and live-session invitations. An edit that reaches into `.git` is
refused and is not counted, on the laptop or the phone. ⌘⇧A (Ctrl+Shift+A
elsewhere) opens the Inbox from anywhere except while a web page tab has the keyboard (it keeps its own shortcuts), including while an Editor, Database or
Cluster tab has it; while a call rings, ⌘/Ctrl+Enter accepts and Esc
declines from there too.

### Signing in

In **Settings → Collaboration**, **Sign in with GitHub** shows a short code.
Enter it at `github.com/login/device`, approve the app, and Settings shows
`@your-login`, "Signed in with GitHub · key published and verified", and the
device key fingerprint with **Copy**. **Sign out** is next to it, and in the avatar menu. The empty
People view has the same sign-in button.

### Adding people

**People → Add person** has two tabs. **From GitHub** (the first) lists the people
who follow you on GitHub and the people you follow, and shows who is on Jarvis (see
"Connect from GitHub" below). **Invite link** works with anyone.

The **Invite link** tab has two parts. **Invite** makes a `jarvis://invite#…`
link (you choose how long it lasts: 1 hour, 1 day or 7 days) to send to someone. **Paste a
link** takes a link you received: the check starts by itself as you paste, asks
GitHub whether the key that signed it really belongs to that login, then shows
"@login — verified on GitHub" or says plainly why it can't trust it. Only the
exact text that was checked can be accepted. **Ask to connect** puts them in your
contacts as pending and sends them a request (see Rendezvous below); they
become active once the other person approves in their Inbox. You must be signed
in to add someone.

### Your status

Your status is in the avatar menu (the dot on your photo at the right of the top
bar shows it):

| Status | Icon | What it does |
|---|---|---|
| **Available** | green ✓ | Calls ring, notifications show. |
| **Busy** | red | Calls still ring; other notifications (messages, files, requests) stay quiet. |
| **Do not disturb** | red – | Calls don't ring (the caller sees you're unavailable and you get a missed call); notifications stay quiet. |
| **Be right back** | amber clock | A label only. |
| **Appear away** | amber clock | A label only. |
| **Appear offline** | grey ✕ | Contacts see you offline; you still get everything (messages, files, calls, room access keep working). |
| **Out of office** | purple → | With an end date, a message and an optional automatic reply (below). |

Jarvis also changes what contacts see on its own, without changing your choice:

- **Away** after 10 minutes without keyboard or mouse activity, and back to
  Available as soon as you return. This only happens when you chose Available.
  (The idle time comes from the desktop app; a daemon with no app open never
  marks you away.)
- **In a call** while a call is connected (not over Do not disturb, Out of
  office or Appear offline).

**Set status message…** opens a small window: an emoji and up to 100 characters
("📅 In a meeting until 15:00"), and **Clear after**: 1 hour, Today, This week,
a date and time you pick, or Never. When that time comes, your status goes back
to Available and the message clears. **Reset status** does the same at once;
the ✕ on the message in the menu clears only the message.

Choosing **Out of office** opens the same window with an end date (**Ends**) and
an **Automatic reply**. With the switch on, each contact who messages you while
you're out gets that reply once (it starts with "[Automatic reply]"). It is not
sent again to the same person during the same absence (even after a restart),
never to someone who is not an active contact, and never in answer to another
automatic reply. Starting a new absence starts over.

Contacts see your status and message under your name in People, in the chat
header, on your profile and in the top bar's online stack, and out of office
also shows as a banner at the top of a chat with you ("Muhammad is out of
office until Sun 7 Dec — “Back on Sunday”. Messages still arrive."). A contact
on an older Jarvis sees you as plain online or offline (Appear offline also
shows them offline), and you see them the same way. Your status is kept across
restarts.

### Do Not Disturb and blocking

Do Not Disturb is a status in the avatar menu and a switch in Settings →
Collaboration (Availability, which also shows your current status and a
**Change…** button for the status window); the switch is a shortcut for the Do
not disturb status, and both are the same setting. Blocked people are listed in Settings
→ Collaboration with **Unblock**, and in their People profile. Unblocking a
contact that was active returns them to active; one blocked while pending is
removed and must invite you again. Unblock does not restore their room access:
rejoin or re-invite them to the rooms you want them in.

### Connect from GitHub

You can connect with people you already know on GitHub without sending an invite link.

**Let people find me on GitHub.** In **Settings → Collaboration → Your identity**, turn on
**Let people find me on GitHub** (it is off by default). Jarvis then publishes a small
signed card in a **public gist** on your GitHub account (description "Jarvis card", one file
`jarvis-card.json`): your login, your device key's fingerprint, your mailbox id, your home
relay's address and when it was signed. No projects, contacts or messages. Writing a gist
needs one more GitHub permission (`gist`), which Jarvis asks for only when you turn this on:
press **Allow on GitHub** and enter the short code on GitHub, as when you signed in.
Settings then shows **Published** with the gist's link, **View** and **Update now**.

Jarvis re-signs the card when your home relay or device key changes and every week (other
Jarvis installs ignore a card older than 30 days). Turning the switch off, or signing out,
deletes the gist; signing out also turns the switch off, and it applies only to the GitHub
account that turned it on. If the token cannot delete the gist (no `gist` permission),
Settings says so and offers **Allow on GitHub** to remove it. You need a `wss://` home relay
first ("How people reach you"; Cloudflare or a custom `wss://` relay): the card carries its
address, and a Tailscale or local relay is not published.

Anyone who follows you on GitHub can send you a request while this is on, and sending one
shows them this computer's IP addresses (as an invite does for the one person you send it
to), before you approve or decline.

**From GitHub.** In **People → Add person → From GitHub**, Jarvis lists your followers and
the people you follow (up to 500 of each; switch between them, or search by login). It looks
for a card in each person's public gists and verifies it exactly like an invite: the card
must be signed by a key on that person's GitHub account, name their login, carry a valid
relay and be at most 30 days old. People with a valid card are under **On Jarvis**; the rest
under **Not on Jarvis yet**, with **Copy invite link** (a 7-day invite) to send them. While
the cards are checked the list says "Checking who's on Jarvis…". Results are kept for 24
hours; GitHub allows a limited number of lookups an hour, and when that runs out the list
says so and keeps what it found.

**Connect** checks the person's card again and sends them a connect request; the row then
says **Request sent**. It lands in their **Inbox** like any request, and nothing is shared
until they approve. People you are already connected to show **Connected** and **Message**.
If they already asked you, **Connect** approves their request.

**Who can send you a request this way.** Only while your switch is on, and only someone whose
key is on their GitHub account **and** who follows you or whom you follow (Jarvis asks GitHub
before it even answers). Anyone can follow anyone on GitHub, so treat this as "people on
GitHub who chose to follow me", not as "people I know": you still approve or decline each
request, and a declined person cannot ask again this way for a day. Requests are rate
limited per person, and an unanswered one lapses after 7 days.

## Chat

Open **People** and pick a person or a group. Messages go straight from your
Jarvis to theirs over the same encrypted connection as calls, signed with your
device key. A message to someone offline waits on your laptop and is delivered
when you are both online.

### Writing

- **⏎** sends, **⇧⏎** starts a new line.
- **Aa** shows or hides the formatting bar: bold (**⌘B**), italic (**⌘I**),
  underline (**⌘U**), strikethrough, link, numbered and bulleted lists, quote,
  inline code and a code block. Formatting is stored as plain markup
  (`**bold**`, `_italic_`, `__underline__`, `~~strike~~`, `` `code` ``,
  ```` ``` ```` blocks, `[label](https://…)`, `- ` and `1. ` lists, `> `
  quotes), so the Jarvis app on a phone shows it readably as it is.
- **＋** sends a file (the other person accepts it first).
  You can also **paste** a screenshot or copied files into the box, or **drag
  files onto the chat**: they appear as chips (a thumbnail for images, the name
  and size, and ✕ to remove) and go with your message when you press Enter or
  Send, or alone when the text is empty. Esc clears them. Up to 25 MiB each. In
  a thread, the thread's ＋, voice and video clips, and pasted or dropped files all
  post into that thread. Text copied from a spreadsheet or document pastes as
  text, not as a picture. On the phone, **＋ → Paste image** adds the clipboard
  image to the message box the same way.
- The smiley opens the emoji picker: search, categories and the ones you use
  most. It is built in and never goes online.
- **GIF** searches GIPHY. It needs your own GIPHY API key: get one at
  developers.giphy.com and paste it in **Settings → Collaboration → Chat**
  (stored as `collab.giphyKey` in `jarvis.yaml`). Without a key the button
  says how to add one. See "GIFs and privacy" below.
- **@** (or typing `@`) suggests the people in the conversation and their
  agents. A mention is highlighted, and the person you mention gets a
  notification "Name mentioned you: …". Mentioning an agent
  highlights it only; use **Ask agent** or `/ask-agent` to send it something.
- The camera and microphone buttons record a **video clip** (up to 2 minutes)
  or a **voice message** (up to 5 minutes). macOS asks for camera or
  microphone access the first time. A clip is sent as a file: you both need
  to be online, and the other person accepts it before it plays inline.
  A recording is for the conversation it started in: opening another
  conversation or leaving People stops it without sending. Recorded clips are
  deleted from your laptop after 7 days.
- **/** commands: `/call` (voice call), `/share-view` (share a view of a session or
  terminal), `/propose` (propose an edit), `/ask-agent <question>` (ask their
  agent) and `/snippet` (a code block). The last four work in 1:1
  conversations; `/call` works in groups too.
- **Send ▾** schedules the message: in 30 minutes, tomorrow at 9:00, when the
  person is next online (1:1 only), or a time you pick. Scheduled messages
  wait on your laptop (shown above the message box, with a ✕ to cancel) and
  are signed and sent at that time, while Jarvis is running.

### Messages

Your messages are on the right in blue bubbles, theirs on the left with their
photo (and, in a group, their name) once per run. Times, "Read" and reactions
sit under the bubble. Typing `:joy:`, `:+1:`, `:fire:` and other Slack-style
shortcodes turns them into emoji (a list appears after a colon and two letters).

The conversation follows new messages only while you are at the bottom of it
(within a few lines). If you have scrolled up to read, nothing moves under you,
but a message you send yourself always scrolls into view.
When the People tab was hidden or Jarvis was in the background as a message came
in, the conversation is at the latest message when you come back.

**Time format** in **Settings → Collaboration → Chat** sets how every chat time
shows (messages, threads, the calls list and the Inbox): **Automatic (system)**
follows your computer's 12/24-hour setting (macOS reads its "24-hour time" switch;
on Windows and Linux it follows the language and region), or choose **12-hour** or **24-hour**. The phone
has the same choice in **Settings**, kept on the phone; there **Automatic** follows
the phone's own 12/24-hour setting.

### Notifications

A new message shows a notification with the sender's name and the start of
the message ("Mohamed Gaber: iknow"; a GIF says GIF, a voice note "🎤 Voice
message", a file "📎 name"). Turn **Show message previews in notifications**
off in **Settings → Collaboration → Chat** to get only "@login sent you a
message". Your phone shows the preview only when its notification settings
allow details.

Notifications are the system's own, so they show while Jarvis is hidden or
minimised; clicking one opens that conversation. No notification appears for
the conversation you are looking at. A short two-tone chime plays with each new
message (**Notification sounds** in the same card turns it off, and
**Notification volume** sets how loud it is, 0 to 100, default 80; calls ring
on their own). On the phone, **Settings → Sound for chat messages** turns
the sound of a new message off while the app is open (missed calls and requests
always keep theirs; the phone's own volume sets how loud). An incoming call
shows a notification with **Accept** and **Decline** (macOS; elsewhere a click
opens the call), bounces the Dock icon or flashes the window, and rings until
it is answered or stops. A missed call shows one too. **Send a test
notification** in that card checks that the system lets Jarvis show them: when
macOS refuses the notification it says so (and if macOS gives no answer within
ten seconds, it says that instead of "sent"), and you allow Jarvis in System
Settings → Notifications. See "Notifications do not appear on a Mac" in
[Troubleshooting](./troubleshooting.md).

Unread messages, replies in threads you are in included, count in a badge on
the **People** button and on the online-people faces at the top while People is
not the active tab, and on the Dock icon (macOS) or the launcher icon (Linux).
On the phone the People tab's badge adds the unread messages (muted
conversations left out) to what waits in the Inbox, and a tablet's side rail
shows the same number on People.

Threads have their own read mark. Opening a conversation reads its main chat
only; replies in a thread stay unread (a dot and a count on the thread's
summary, and a count on the conversation in the **Threads** view) until you
open that thread, and replying in it reads it. A thread counts as yours when
you started it, replied in it or were mentioned in it; in a 1:1 every thread is
yours. Replies in a group thread you are not part of never count as unread and
do not notify. A reply's notification names the thread, and clicking it opens
the conversation with the thread panel. While the thread panel is open on a
thread, its replies do not notify.

Busy: messages notify without sound (and not on your phone); calls still ring.
Do not disturb: no message notifications or sounds, and calls do not ring
(callers hear you are unavailable). Appear offline changes nothing here.

### Activity

The bell next to **+** at the top of the People list is the **Activity** log:
everything that notified you, kept for 30 days (and at most 2000 lines), even
if you missed the popup or Do not disturb hid it. A line is a message, a
mention, a reply in a thread you are in, a PR turn ("Your turn on acme/api
#412"), a missed call or a request. A count on the bell shows how many are
unread. Click the bell for the list: **All**, **Unread**, **Mentions**,
**Threads**, **PRs** and **Calls** narrow it, and **Mark all read** clears the
count. Click a line to open the message or thread it came from; that reads it.
Opening a conversation (or a thread) reads that conversation's lines too, and
**Mark all read** in the Threads view reads the thread lines.

A filter asks your laptop for that kind, so older mentions, PR turns and calls
are reachable; **Show more** loads older lines. Opening a conversation or a
thread reads its lines, including a PR turn that arrived with no new message.
A call refused under Do not disturb, or while you were in another call, is
logged as missed too.

On the phone the Inbox has **Requests** and **Activity** segments. Activity has
the same filters, **Show more** and **Mark all read**; tap a line to open the
chat or thread. Reading a line on one device reads it on the other. The badges
add only what nothing else counts, so a message is never counted twice: the
Inbox badge is what waits plus unread PR turns and missed calls, and People
adds the unread chat messages.

With **Show message previews in notifications** off, the log keeps no preview
text: a line says only "@login sent you a message", "Your turn on acme/api
#412" and the like, because the log is written to your disk (a file offer's
file name counts as a preview). Turning the setting off also clears the
previews already stored, and deleting a conversation, or editing or deleting a message, clears the
quoted text of that conversation's lines. The lines are
stored in `collab.db` on your laptop; the phone only reads them. An older
laptop has no Activity log, so the phone's segment says "Update Jarvis on your laptop to see Activity here."

### The Calls page

**People → Calls** (the left column has **Chats · Calls · Groups**) is where
calls live. On the left, type a name to call someone (voice or video), or use
the big **Call** button for the person picked. Below that are your call
devices: microphone (with a live level while testing), speaker and camera.
The call window uses them. **Test sound** plays a short tone on the speaker and
shows the microphone level for a few seconds; device names appear once Jarvis
may use the microphone. In the middle is your call history by day, with
**All · Missed · Incoming · Outgoing · Video**: who, in or out (missed in red),
voice or video, "declined", "screen shared", the time and how long you talked.
Hover a row for **Call back · Video · Message**. On the right, **Speed dial**
keeps people you call often (on this computer) one click away. A contact's
profile has **See all calls**, which opens this page with only their calls.
The phone's call screen lists the same recent calls with the same filters and
**Call back**.

### Calling someone who is offline

The call buttons stay pressable. Pressing one tells you the person is offline
and leaves them a missed call: it waits on your laptop and appears in their
Inbox and call history, with its time, when their Jarvis is back. **Notify me
when … is online** alerts you once when they come online (it is forgotten
after that, if you remove or block them, or when Jarvis restarts).

Hover a message (or tab to it) for **React**, **Reply in thread**, **Edit**
(your own), **Pin** and **More** (**Delete**, your own; **Copy text**; **Mark unread**, theirs).

- **Reactions**: any emoji; yours are highlighted, a click on one toggles it,
  and hovering shows who reacted.
- **Threads**: replies open in a panel at the side. The message shows "N
  replies · Last reply HH:MM". Threads work in groups. Drag the panel's left
  edge to make it wider or narrower (at least 320 px, at most 60% of the
  window); Jarvis remembers the width. Like the conversation, the panel only
  follows a new reply while you are at its bottom.
- **Jump to latest**: when you have scrolled up, a pill at the bottom of the
  conversation (and of the thread panel) says "↓ N new messages" if new ones
  arrived meanwhile, or "↓ Jump to latest" when none did but you are far from
  the bottom. Click it, or press End, to glide to the newest message. A failed
  send does not move the view. The phone's pill reads the same.
- **Threads view**: **Threads** at the top of the People list (with its unread
  count) lists every thread you started, replied in or were mentioned in,
  across all conversations, newest activity first. A card shows who started it,
  "in" the conversation, the first message, the last reply, the number of
  replies, the unread count and the time. **All** and **Unread** filter the
  list, **Mark all read** clears it, and a click opens the conversation with
  the thread panel. On the phone it is the **Threads** segment next to Chats,
  Calls and Groups, and opening a thread there reads it.
- **Chat text size**: the **Aa** button in the chat header sets the chat's zoom
  (90, 100, 110, 125 or 150%) and **Use the full width**, which lifts the
  line-length limit on messages. ⌘+, ⌘− and ⌘0 do the same while you are in
  People, without touching Jarvis's own zoom (Ctrl on Windows and Linux). It
  scales only the chat, and Jarvis remembers it on this computer. On the phone,
  Settings → **Chat text size** (Small, Default, Large, Larger) scales the
  chat's text only.
- **Edit** and **Delete** change the message for everyone; an edited message
  says "(edited)", a deleted one "message deleted". Only the author can edit or
  delete a message. **Edit** opens the same message box you write in, in the
  message's place, with the formatting bar, emoji and @mentions: ⏎ saves, Esc
  cancels.
- **Pins** are per conversation; "N pinned" in the header lists them.
- **Mark unread** brings back the red "New" line above that message; the
  conversation stays unread until you leave it.
- The magnifier in the header searches the conversation (the last 200
  messages loaded).
- "X is typing…" shows under the messages while they type. Someone typing a
  reply in a thread shows under that thread's message box, not in the main
  conversation (an older Jarvis shows it in the main conversation). It is never
  stored, and nobody sees you typing while you Appear offline (read receipts
  still go out).

On a paired phone the same conversations show as plain text: deleted messages
say "message deleted", edits are marked, and replies, reactions and pins are
not shown yet.

### PR review threads

A thread can follow one pull request through review, so you can see which
reviews wait on you and which wait on them (the voice-note idea behind it: stop
losing review rounds in Slack).

**Start one.** A message whose main content is a GitHub pull request link gets
**Track as PR review** in its **More** menu (on the phone, in the long-press
sheet). A link you send yourself also shows the button right under it. Tracking
posts a short announcement in the thread ("🔀 Tracking PR review:
acme/api#412"), so the people in the conversation see it too. The link must be
a pull request of the form `owner/repo#number`; anything else is refused.

**What you see.** The first message shows a status pill (Waiting for review,
Changes requested, Re-review requested, Approved, Merged, Closed or Draft),
whose turn it is ("Your turn · re-review", "Waiting on them" or "Done") and the
round (1, plus one for every "fixed, ready for re-review" cycle). Opening the
thread shows a header card with the PR, its title, the same pill, when GitHub
was last asked, the buttons and a timeline (asked for review, requested
changes, pushed fixes, approved, merged). Each person sees their own turn: the
author's turn when changes are requested, the reviewer's when a review or a
re-review waits.

**The buttons.** **Approve**, **Request changes**, **Fixed · re-review**,
**Open on GitHub**, and **⋯** with **Mark merged**, **Mark closed** and **Stop
tracking**. All three review buttons are always there (without `gh` the PR's
author is only a guess: whoever shared the link); the one most likely yours is
the bright one (Fixed for the author, Approve for everyone else). Those three,
and Mark merged or closed, post a marker reply in the thread ("● Requested
changes"), shown as a coloured chip. On the laptop, an **Also on GitHub** box
(off by default) also submits an approval or a change request through `gh`.
Stop tracking is local: nobody is told. A phone only posts the markers.

**Where the status comes from.** Both. The markers keep everyone in step, even
for someone without `gh` or access to the repository. For a PR you tracked,
your laptop also asks GitHub through the local `gh` sign-in (the same one
Reviews uses), every 2 minutes while you are around and every 10 when idle,
backing off after failures, and stops once the PR is merged or closed. Where
GitHub knows something newer than the latest marker, GitHub wins; a merge or
close on GitHub always wins. Without `gh` or access, the header says "GitHub
status unavailable" and the markers alone drive it. The phone never calls
GitHub: it shows what the laptop worked out.

**Someone else's announcement.** It only offers: the thread shows "@x tracks
this PR review" with **Track** and **Not now**. Your laptop does not poll a
repository because a contact mentioned it. The one exception is a single
look at GitHub (at most ten an hour) to see whether you are the PR's author or
a requested reviewer; if so the thread is tracked for you without asking.

**The list.** Once a thread tracks a PR, a **PR reviews** chip appears in the
Threads view (and the phone's Threads segment), with **Waiting on me**,
**Waiting on them** and **Done** (on the phone **On me** and **On them**)
narrowing it.

**Notifications.** When the turn becomes yours (someone requested changes on
your PR, asked for a re-review, or GitHub says so) you get a notification that
opens the thread. It does not tell you about your own actions.

**Good to know.** GitHub is polled every 2 minutes while your status is
available and every 10 when you are away or appear offline; that follows your
presence, not whether the window is in use. Jarvis compares your collaboration
GitHub login with the account `gh` is signed in to, so if `gh` uses a different
account, "you are the author" and "you were asked to review" will not match.

**With an older Jarvis.** An older Jarvis shows the announcement and the
markers as ordinary two-line messages ("● Requested changes" with a line
`jarvis-pr-state:changes-requested` under it) and acknowledges them like any
message; it just does not draw the pill, header or chips.

#### Fix rooms

A fix room is one room for fixing one PR's review comments together. The
reviewer files each finding as a task. An agent on the author's side fixes it.
The reviewer confirms it. A person must approve every push.

**Open one.** On a PR thread you track, **Open fix room** (laptop only) asks who
joins. Only people with the agent-chat role on the project can be picked. The
Only the PR's author (from your own `gh` data) or the person who first tracked
the PR in the thread can open a room, and whoever opens it is its host. They must
be a current member of the conversation, and edited messages never count. Other
people's Jarvis accept a room only from such a host. Each person you
add gets a notification and **Join** or **Decline** under the PR. The header then
shows **Room · 3/7 confirmed**.

**Connect an agent.** In the room, **Connect an agent** takes an existing Claude
session, restarted into the room, or starts a new one in a worktree. A session
starts on exactly the PR's head commit. Jarvis refuses when it cannot:
`fork-pr` (fork PRs are not supported), `pr-head-mismatch` (the PR moved),
`branch-diverged`, `worktree-dirty` or `fetch-failed`. Each session gets its own
access to the room. It is dropped when the session ends, you disconnect it or the
room closes.

**The push gate.** The agent can commit but cannot push. Its `git` and `gh` run
without push access: a cleaned copy of your global git config (name, email, core
and lfs settings stay; urls, http, credentials, includes and signing are dropped),
no SSH agent and no GitHub tokens. A hook also denies any push, including
disguised ones. When the agent is done it asks to push. The **author** gets a
notification and an Inbox request, on the laptop or the phone. **Push** makes
Jarvis do the push itself: it copies only the approved commit from the session's
worktree into a temporary repository of its own, with hooks off, and pushes it to
the PR's branch on github.com with your normal git credentials. Your `gh` data
only picks the repository and branch. It never forces. If
the branch moved on GitHub, the push is refused and you see why. **Not yet**
tells the agent to keep working and not push. A request expires if nobody answers.

**Limits.** The gate is a safety net, not a sandbox. The agent runs as your OS
user, so it could edit `~/.gitconfig` or other files of yours. Run agents you do
not trust under another OS user or in a container. Signed commits do not work in
a fix session. A token inside a repository's own `.git/config` is not handled.
Pull requests on GitHub Enterprise are not matched when a member has no local
checkout. Partyline deletes a room after 30 idle days.

**Who is told.** A room opened tells the person added. Findings filed, a task that
needs a human and all findings confirmed tell both the author and the reviewer,
once each per task or room (findings filed may arrive as more than one line under
load). A push waiting tells the author. A push done, or a re-check needed, tells the
reviewer. A closed room tells no one. Each task's own steps are quiet lines in the
thread: no alert and no unread count.

**On the phone.** The phone shows progress and the thread lines, can read and post
in the room, and gets the push request in its Inbox with one-tap **Push** and
**Not yet**. Opening a room, joining and connecting an agent are laptop-only.

**With an older Jarvis.** It shows the room's lines as ordinary messages, quiet
ones included, and has no room buttons.

### Going back to an older Jarvis

Opening your `collab.db` with an older Jarvis (for example v0.2.0) works: the
older build leaves the newer tables alone. Two things differ when you return:
replies you read in the older build show as unread again (it never records
per-thread read marks), and messages it deletes or edits do not clear the
quoted text in the Activity log. Back up `collab.db` before trying a new build
on your real profile.

### With an older Jarvis

Reactions, edits, deletes, pins, thread links and typing are new kinds of
chat frames. A Jarvis from before beta 2 ignores them: it still shows every
message (formatting as plain markup, a GIF as its link, a reply as an ordinary
message) but not the reactions, edits, deletes or pins. Your Jarvis keeps
offering those changes to it for up to 7 days, then drops them.

### GIFs and privacy

GIF search and GIF images are fetched by Jarvis itself, never by the window,
and only from GIPHY (`api.giphy.com` for search, `media*.giphy.com` for
images). GIPHY sees your IP address, what you search for, and which GIFs you
view. A GIF you send is sent as its GIPHY link; the other person's Jarvis
fetches it from GIPHY the same way, so GIPHY sees their IP address too. Your
messages themselves never go through GIPHY. With no key, nothing is searched,
but GIFs other people send still show.

## Shared todos

A point from your **Todos** can be shared with a contact. The point then has a
chat thread, and the other person sees it in their own Todos and can work on it.
Both of you see the same status, sub-tasks and assignee, on the laptop and on the
phone.

### Share a point

1. Open the point in **Todos** and choose **Share with…**.
2. Pick the conversation (a 1:1 or a group).
3. Optionally pick an **assignee**: one member of that conversation.
4. Choose who **owns** it: you (the default) or the assignee.

Sharing posts a task card as a thread in the conversation. The point stays in your
list; the other people get a copy in their **Shared** list, marked "from @owner".
A point you are assigned to also shows in **Today**. In **People**, the **Threads**
view has a **Tasks** chip with **Waiting on me** and **Waiting on them**, next to
PR reviews. A task waits on its assignee while it is to do or doing, and on the
owner when it is blocked or has no assignee.

Any message can become a point too: choose **Add to Todos** in its menu (on the
phone, in the long-press sheet). The point links back to the message and stays
private until you share it.

### Owner and assignee

Every shared point has one **owner**. The owner's laptop holds the real copy and
its version wins. Everyone else works on a mirror: when a member changes the
status, a title, a sub-task or the assignee, the change goes to the owner, who
applies it and sends the result back. A change you made shows as "waiting" until
the owner's laptop has confirmed it. If the owner is offline, it waits and is
sent when they are back.

Owner and assignee are separate. A point can be owned by you and assigned to a
colleague, or owned and assigned to the same person. **Make @x the owner** hands the point
over: their copy becomes the real one and yours becomes a mirror. **Stop sharing**
ends it; mirrors become read-only and show under "Stopped sharing" in the Shared list.

### Who gets alerted

Only three events count as unread, show a notification and push to the phone
(they follow Do Not Disturb and Busy as chat does):

- a point is **assigned to you**;
- a point you own is **marked done**;
- you are **made the owner**.

Everything else is a quiet line in the thread and in Activity: no unread count, no
notification, and it never replaces the conversation's last-message preview. That
covers status changes other than done, sub-tasks, edits to the title, notes,
priority or due date, someone else being assigned, stopping to share and the
echo of your own changes.

### Limits

- **Sharing needs the other person reachable.** The assignee and a new owner must
  be an active contact who can be reached. A member who later cannot be reached
  shows as "can't reach" on the card.
- **Sub-tasks go one level deep.** A shared point carries only its direct
  sub-tasks. You cannot add a sub-task to a sub-task of a shared point. If the
  point already has deeper levels, Jarvis asks before sharing; those levels stay
  private to your copy and are not sent.
- **Size.** The title is at most 200 characters, the notes 2000, and a point has at
  most 30 sub-tasks (each title up to 200 characters). A point over the limits is
  not shared, and an edit that would push a shared point over is refused. Nothing
  is cut off silently.
- **Only the owner can hand over ownership** and stop sharing. Members can change
  the status, sub-tasks and assignee through the owner.
- **Leaving a shared point is desktop-only.** Deleting a mirror on the desktop
  leaves the share: you stop receiving it and the owner is not affected. The phone
  cannot leave a share.
- An owner has to stop sharing a point before deleting it.

Someone on an older Jarvis sees each task message as one readable line (for
example "✅ Gaber marked 'Fix login' done"), never raw markers, and cannot work on
the point.

## Rooms

A contact whose role on a project is `agent-chat` or higher can join that
project's rooms (a partyline server on your machine, loopback only). Joining
and leaving are done on the laptop, in the **Room** tab (**Join @x's rooms** and
**Leave @x's rooms**, which asks first); a paired phone can list rooms, read their
messages and post to them, but not join or leave. A contact gets two room
identities on your machine: every agent of theirs shares one and posts as
`<login>-agent`, and the person posts as `<login>-user` (what "post as me" in the
Room tab or on the phone uses; their agents never get that token). If you lower or remove a
contact's role, their agents lose access at once and their Jarvis shows the room
as not allowed (the history they already read stays readable). An agent that is
already running keeps its old room list until you restart it.

You can also ask Jarvis by voice or text to create a room, invite a contact,
post to a room or report on one. Inviting a contact, and posting to a room a
contact hosts, are never done in one go: Jarvis asks first ("Grant @gaber agent
access to …? Say yes to confirm"; for a post it names the room and reads back the
exact text it will post; longer than 300 characters, use the Room tab) and only acts on a plain "yes" (or "نعم") within a minute, or on the
Confirm button under its answer. Anything else cancels. Posting to your own
room is asked about too while agent sessions are running, since their
summaries are in what Jarvis reads. Jarvis does one such action at a time: ask
for two at once and it does neither. Creating rooms and inviting people through
Jarvis only work on the laptop; a post asked for from a paired phone is
confirmed with a "yes" from that same phone.

## Calls

Voice, video and screen-share calls go directly between devices (WebRTC); the
daemons only pass the setup messages, each signed by the device key. Because
media is peer-to-peer, the contacts you call learn your IP addresses.

- **Desktop**: call an active contact from their People thread. An incoming call
  shows a toast (it keeps the Editor's native view out of the way so you see it); answering opens the call window, which can be minimised to the pill. A call
  rings every device you are signed in on; the first to answer takes it. Up to
  4 people per call; video drops to 360p once the call has 3 or more people.
  Only your own active contacts are shown in a ring or the participant list,
  and you connect only to them; removing or blocking a contact mid-call drops
  them from it. A call answered on another device of yours shows in the top-bar
  pill as "On another device · Hang up" (it does not hide the Editor); the "Call
  ended" notice and call errors while the window is minimised also show briefly
  in that pill.
- **Sound and voice on the desktop**: an incoming call rings (a soft looping
  tone, silent under Do Not Disturb) until you answer or decline, or it times
  out; an outgoing call plays a ringback until someone answers; a short tone
  plays when a call you are in ends, from either side. A voice call sends your
  microphone from the start; the camera never has to be turned on. The meter
  beside the mic button shows your live level (it stays still while muted), and
  whoever is speaking gets a ring around their tile. Going to another route
  during a call minimises the window to the top-bar pill, which shows your mic
  and camera state, your level and a ring on whoever is speaking.
- **Permissions on the desktop**: on macOS, Jarvis asks for the microphone (and
  the camera for video) the first time you answer or place a call. If it was
  refused, allow Jarvis in System Settings → Privacy & Security → Microphone /
  Camera. Sharing your screen needs System Settings → Privacy & Security →
  Screen Recording; macOS applies it only after Jarvis restarts. On Linux under
  Wayland, screen sharing goes through the system's sharing dialog
  (xdg-desktop-portal with PipeWire must be installed).
- **Photos**: contacts show their GitHub photo wherever their avatar appears
  (People, chat, profile, the top bar, calls, the Inbox). Jarvis fetches it
  itself from avatars.githubusercontent.com and keeps a copy under its data
  folder; without one it shows their initials. On a network whose proxy
  blocks the page (a block page instead of the picture), Jarvis retries once
  on a direct connection and never keeps a block page as a photo. A photo that
  failed is asked for again after ten minutes (the wait doubles on each failure,
  up to an hour), and the window re-checks when you come back to it. A photo that cannot load is logged once, with the reason.
- **Phone**: **Collaboration → Calls** lists incoming calls, your active
  contacts and recent history. The phone calls one person at a time, voice
  first; turn the camera on during the call. Leaving the screen or sending the
  app to the background hangs up — except while you share your screen, when
  the call keeps running in the background and keeps receiving call events.
  The phone's idle lock is paused while the daemon keeps confirming the call
  (for at most 3 hours); back from the background, the lock waits for the
  re-sync, and a call that ended meanwhile no longer counts. A phone that locks
  hangs up first, so the daemon hears it.
- **A call on another device** (or left behind by a crash) shows as "In a call
  on another device" with a **Hang up** button. The device holding a call
  checks in with the daemon every 10 s; after 30 s without a check-in the
  daemon ends the call. A phone sharing its screen in the background (where
  Android pauses its timers) counts as checked in while its bridge stays
  connected and signed in (a locked bridge does not count), for up to 2
  hours. A phone whose bridge drops gets 10 s to reconnect before it drops
  the call's media; when it is back (or returns to the foreground) it re-syncs
  and asks the daemon to re-send any peer connection it missed. A desktop that loses its daemon drops the media at once.
- **Do not disturb** (the avatar-menu status, or Settings → Collaboration, on the desktop; the switch on
  the phone's Calls screen) declines every ring as "unavailable".
- Screen share works on the desktop and on Android. On iOS it needs the
  ReplayKit broadcast extension, which is off by default (`collab.iosScreenShare`):
  build with `JARVIS_IOS_SCREEN_SHARE=1`. That adds the extension target
  `JarvisScreenShare` (`dev.jarvis.mobile.JarvisScreenShare`) and the app group
  `group.dev.jarvis.mobile`, which must both be allowed on the Apple developer
  account. **Share screen** then opens the system broadcast sheet; pick Jarvis.
  The flag also adds the `audio` background mode, so the call's audio keeps
  Jarvis running while you share from another app. On Android, sharing runs
  react-native-webrtc's media-projection foreground service (an ongoing
  notification; `plugins/android-screen-share.cjs` turns it on and adds the
  `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PROJECTION` and
  `POST_NOTIFICATIONS` permissions). One person shares at a time; the daemon
  of the person who started the call decides who. If that daemon can't be
  reached, sharing fails with "Couldn't reach the call host to start sharing".
- `react-native-webrtc` is native code: the phone needs a new development
  build or EAS build before calls work; Expo Go cannot run it. It is pinned to
  124.0.8; moving to 155.x (a new major) needs a native build test first.

## How people reach you

Two Jarvis installs find each other through a small **relay**. It only passes
signed connection messages between mailboxes; the data itself then flows
directly between the two machines over WebRTC. Each person has their own
**home relay**. Your invites carry it, and Jarvis reaches each contact through
the contact's relay, so nobody has to share a server. Choose the method in
**Settings → Collaboration**:

- **Cloudflare relay** (default, recommended). Jarvis deploys a small relay
  into your own free Cloudflare account. Create an access key (the page links
  to Cloudflare with the permissions prefilled, named "Jarvis relay"), and
  paste it once. Jarvis uses it for that one setup and then forgets it: it is
  never saved. To enable the call fallback (TURN), also add **Realtime: Edit**
  to the key by hand; without it the relay works and the page says "Call
  fallback: off". Removing the relay asks for a key again. A brand-new
  workers.dev address can take a minute or two to appear; Jarvis waits for it
  before testing. If the test still fails, **Try again** re-runs only the
  connection test (no key needed). "Your Mac can't look up the new address
  yet" means the Mac's DNS cache still says the name does not exist: wait a
  few minutes or flush DNS.
- **Tailscale.** Jarvis runs the relay on this Mac's Tailscale address, port
  8787, reachable only over Tailscale. Share only this Mac with each person
  you want to connect. Add the recommended access rule to your tailnet policy
  (Tailscale → Access controls); **Copy** it from Settings. It uses the
  `grants` syntax and this Mac's Tailscale IP:

  ```jsonc
  // inside "grants": you keep full access; shared people reach only Jarvis on <this Mac>
  {"src": ["autogroup:member"], "dst": ["*"], "ip": ["*"]},
  {"src": ["autogroup:shared"], "dst": ["<this Mac's Tailscale IP>"], "ip": ["tcp:8787", "udp:*"]},
  ```

  These go inside `"grants": [ ... ]` and replace the default allow-all grant
  `{"src": ["*"], "dst": ["*"], "ip": ["*"]}`, which otherwise also lets
  shared people reach every port. Without the rule, people you share this Mac
  with can reach every app on it that listens on the network, not just the
  relay.
- **Custom relay.** Paste the URL of a relay your team runs
  (`wss://…/v1/mailbox`; `ws://` only on a LAN or tailnet). To host one, see
  `packages/rendezvous/README.md`.

The page shows the state as Connected, Connecting or Offline, or "Another
Jarvis is using this identity on the rendezvous" (see below). Changing the
method takes effect at once, with no restart. Your contacts are told your new
relay, and keep reaching you through the old one for 10 minutes meanwhile.

### Upgrading from beta 1

Both people must run beta 2. After switching, existing contacts keep working
through the old relay for 10 minutes. If a contact was added on beta 1 and you
cannot reach each other once both have set up relays, re-invite them.

Asking to connect with a pasted invite sends a contact request to its owner, who sees it in the **Inbox** (on the laptop, and on a paired phone in its own Inbox) and approves or declines it.
A request or answer that cannot be delivered yet (the other person is offline)
is kept and retried with a growing delay, up to 30 minutes between tries, and
given up after 7 days. If someone's invite was already used by another person
or has expired, their device never gets an answer: the invite owner's Jarvis
ignores strangers who do not hold a live invite, so that request simply stays
"pending" on their side until it is given up.

**One device per login.** A mailbox belongs to one device key. If you sign in
to Jarvis on a second computer, the newer connection takes the mailbox and the
older one shows "Another Jarvis is using this identity on the rendezvous" and
stops reconnecting. Contacts keep the key they verified for you: a second
device (or a rotated key) is not recognised by them, and signaling from it is
dropped (with a note in the log).

## What is published to GitHub

Signing in asks for two permissions, `read:user` and `write:ssh_signing_key`.
Jarvis creates a keypair on this machine and uploads only the **public** half,
as an SSH *signing* key (not an authentication key: it cannot be used to log in
or push) titled `Jarvis <hostname> <8 chars>`, where the last part is the
first 8 hex characters of this device's mailbox id (an internal identifier, not
the fingerprint). Invites are signed with the private half, and anyone
checking an invite fetches your public signing keys from GitHub to verify it.

With **Let people find me on GitHub** on (off by default), Jarvis also asks for the `gist`
permission, once, when you turn it on, and keeps one public gist on your account with your
signed card (login, key fingerprint, mailbox id, home relay address, signing time). The gist
is public: anyone can read it, not only your followers. Turning the setting off or signing
out deletes it.

## Where the data lives

| What | Where |
|---|---|
| Device key (private) | `~/.config/jarvis/collab/device-key.pem`, mode 0600 |
| GitHub token | `~/.config/jarvis/collab/github-token.json`, mode 0600 |
| Contacts and issued invites | `~/.config/jarvis/collab.db` (next to `jarvis.yaml`, not inside `collab/`) |
| Your followers/following lists and their cards (kept 24 hours), your card gist's id | `~/.config/jarvis/collab.db` (`github_data`) |
| Audit of your contact actions (who, which channel, outcome; never content) | `~/.config/jarvis/collab/audit.log`, mode 0600 |
| Chat messages, reactions, pins, scheduled messages | `~/.config/jarvis/collab.db` |
| Activity log (what notified you; 30 days, previews only when the setting is on) | `~/.config/jarvis/collab.db` (`activity_log`) |
| Voice messages and video clips you recorded (before and after sending) | `~/.config/jarvis/chat-clips/`, mode 0700 |
| Your GIPHY API key | `~/.config/jarvis/jarvis.yaml` (`collab.giphyKey`) |

Signing out deletes the token. The device key stays so the same key is reused
the next time you sign in.

## Revoking a device

Each Jarvis install has its own key. To cut one off, delete its key on GitHub:
**Settings → SSH and GPG keys → Signing keys**, then delete the entry titled
`Jarvis <hostname> <8 chars>`. If you have several Jarvis keys, match the one
whose fingerprint equals the `SHA256:…` shown as your device key in Settings →
Collaboration; GitHub lists the same fingerprint beside each key. Invites that device issued stop verifying
within about 10 minutes (or right after restarting the checking Jarvis, since
Jarvis caches GitHub's key list for 10 minutes; the invite check and Ask to connect always re-read it); anyone who pastes one sees "This invite's key isn't on @login's
GitHub account any more." To revoke the OAuth App's access to your account as
well, remove it under **Settings → Applications → Authorized OAuth Apps**.

A contact's key is remembered when they become a contact and re-checked against
GitHub at most every 10 minutes. If it disappears from their GitHub account, a
live connection to them is closed and they can no longer connect; if GitHub is
unreachable or rate limiting at that moment, the remembered key is kept.

## Not yet

Some things appear in the design boards but have no backend, so the app leaves
them out rather than showing a dead button:

- room join requests ("@sara asked to join")
- "Ask my agent" in a room, "New task" and room "Invite"
- a Do Not Disturb schedule
- a default role for new contacts, and an "Ask me before" policy
- Rotate key
- a system-notifications toggle
- choosing the starting role on an invite
- "Accept with camera off" on an incoming call
- a QR code for an invite
- a speaking ring around who is talking in a call
- the project's name on the incoming-call toast
- "seen …" for an offline contact
- a "seen" state for missed calls (they stay listed in the Inbox, uncounted)
