---
title: Shared todos and PR threads
description: Share a todo with a contact and follow a pull request through review in a chat thread.
---

# Shared todos and PR threads

This page covers two things that live in a chat thread: shared todos and PR review threads. It is for anyone who works with a contact on tasks or reviews. For your own todos, see [Todos](./todos.md); for chat itself, see [People and chat](./people-and-chat.md).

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

## PR review threads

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

**Marked by hand.** Mark merged and Mark closed stay even while the PR is still
open on GitHub, for example when its dev and uat copies are merged and the one
to master waits. A new commit, approval or change request on GitHub brings the
thread back. So does **⋯** then **Reopen**, which shows the status from before
the mark. When GitHub itself says merged or closed there is no Reopen.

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

### Fix rooms

A fix room is one room for fixing one PR's review comments together. The
reviewer files each finding as a task. An agent on the author's side fixes it.
The reviewer confirms it. A person must approve every push.

**Open one.** On a PR thread you track, **Open fix room** (laptop only) asks who
joins. Only people with the agent-chat role on the project can be picked.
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
