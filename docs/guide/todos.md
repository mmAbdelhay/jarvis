---
title: Todos
description: "Keep points, sub-tasks, tags and due dates per project, link them to agent sessions, and use them on the phone, offline too."
---

# Todos

Todos is a page, on the laptop and on the phone, for the points you need to do. Each point lives in a list, can have sub-tasks, comments, tags, a priority and a due date, and can be linked to agent sessions. This page is for anyone using Jarvis to track work: it covers the page, quick add, every field, search, linking to sessions and the phone. To share a point with a contact, see [Shared todos and PR threads](./shared-todos-and-pr-threads.md).

![The Todos page with a point's detail open: status, priority, due date, tags, sub-tasks, a linked live session and a comment.](../media/shots/todos-detail.webp)

## The page

Todos is in the top bar. It has three columns:

- **The rail** on the left: **Today**, **Upcoming**, **Shared**, then your lists, then the tags in use, then **+ New list**. Each list shows its count of open points.
- **The centre**: the title, a search box, a quick-add box and the points.
- **The detail panel** on the right: select a point to see and edit it. Drag its edge to resize it (left and right arrow keys work when the edge has focus), or press the widen button to make it wider.

The **Aa** button at the top sets the page's size (90, 100, 110, 125 or 150%). ⌘+, ⌘− and ⌘0 (Ctrl+Shift with =, - or 0 on Windows and Linux) do the same while the page is open. Only Todos changes size, and Jarvis remembers it on this computer.

### Lists

There are two kinds of list:

- **Projects**: one list per project in `jarvis.yaml`, created for you. If you remove a project, its list is archived under **Archived** in the rail, and restored if the project comes back.
- **Lists**: your own, made with **+ New list** (name up to 80 characters). When a list is selected you can **Rename list** or **Delete list**; deleting asks you to confirm with **Yes, delete** and says how many points go with it.

**Shared** holds points shared with or by contacts. It only gets points through sharing.

### Today and Upcoming

**Today** shows open top-level points in groups: **Overdue**, **Due today**, **In progress** (status Doing) and **Blocked**. A point appears in the first group that matches. The header says how many are due today and how many are overdue, and a line counts points untouched for 7 days or more. The segmented control **Group by** switches between **By urgency** and **By project**. Inside each group, points are sorted by priority, then due date, then creation time.

**Upcoming** lists open points whose due date is after today.

"Today" is your local calendar day. A date-only due is overdue once its day has ended; a due with a time is overdue the moment it passes.

## Add a point

Type in the quick-add box and press Enter. The box takes plain text plus these tokens, which are removed from the title:

| Token | Meaning |
|---|---|
| `#project` | Put the point in that project's list. A `#word` that names no project (or an archived one) stays in the title. |
| `!p1`, `!p2`, `!p3` | Priority: 1 high, 2 medium, 3 low. |
| `due today`, `due tomorrow`, `due mon` to `due sun`, `due 2026-12-31` | Due date. A weekday means the next such day; the same weekday as today means a week out. |
| `+tag` | A tag. Up to 10. |
| `@login` | Recognised but left in the title. |

Example: `Fix login #payments !p1 due fri +backend`. With no `#project`, the point goes into the selected list, or the first project list. The same tokens work when you add a sub-task: `+tag` does.

On the phone, the **New todo** button opens **Quick add**, with the hint `#list !p1 due fri +tag`.

## A point's fields

| Field | Notes |
|---|---|
| Title | Required, up to 500 characters. |
| Status | To do, Doing, Blocked or Done. The checkbox on a row toggles Done. |
| Priority | High (1), Medium (2) or Low (3). |
| Due date | A date, or a date with a time. Quick labels read Today, Tomorrow, Yesterday. |
| Tags | Words of letters, numbers, `-` or `_`, up to 32 characters, with at least one letter, up to 10 per point. Stored lowercase. |
| Notes | Up to 20,000 characters. |
| Sub-tasks | Add them in the box under Sub-tasks. A row shows "done/total". Expand or collapse them on the row. **Back to parent** returns from a sub-task. |
| Comments | A thread under the point. Up to 5,000 characters each. You can edit or delete your comments. Ctrl or ⌘ plus Enter saves an edit; Esc cancels. |
| Agent account | The agent that should work this point. |
| Linked sessions | Sessions linked to the point; see below. |

Changes save as you commit them (leave the field, press Enter). **Delete** asks for a second click ("Click again to delete").

## Search and tags

The search box matches title, notes and tags, case-insensitively; a leading `+` searches tags. The scope switch chooses **This list** or **All lists**. Matching points show with their parents expanded. Click a tag in the rail to filter by it; selected tags show as chips in the search bar, and a point must carry all of them.

## Link points and sessions

Todos and [agent sessions](./agents-and-sessions.md) connect both ways:

- On a point, **+ Link** opens a session picker with search. Linked sessions show their state; **Unlink** removes the link.
- In a session's header, **Add to todo** opens a small menu: the points it is already linked to, **New point from this session**, and **Link to existing point…**. A new point takes the first line of the session's summary as its title (quick-add tokens in it are not read) and is worked by the agent that ran the session.

## Messages as points

In a chat, **Add to Todos** in a message's menu makes a point that links back to the message. It stays private until you share it. See [Shared todos and PR threads](./shared-todos-and-pr-threads.md).

## On the phone

The phone has a Todos list with search (`Search or +tag`), sections for Overdue, Today, Doing, Blocked and Upcoming, a lists filter, sub-tasks, notes, comments, and **New todo**. A Todos card also appears on the phone's Dashboard.

### Offline

Todos work when the laptop is unreachable. The phone keeps the last list it loaded and up to 50 opened points. While offline a banner reads "Offline — changes will sync when your laptop is back". You can add a todo, add a sub-task, change a status and write a comment; these wait, marked "Waiting to sync", and are sent in order when the connection opens. The laptop is always the source of truth: every successful load overwrites the cache. A change that can no longer apply is dropped with a notice, "N change(s) could not be synced and were dropped".

If the phone is locked and the laptop is not reachable, the unlock screen offers **Open offline todos**. It asks for the phone's own unlock (Face ID, fingerprint or passcode) and then opens only the Todos screens, with no other data. Offline Todos lock again when the app leaves the foreground or the connection returns.

## Where the data lives

`~/.config/jarvis/todos.db` on the laptop. If it cannot be opened (corrupt or locked) the page says "Todos unavailable: its database could not be opened." and Jarvis keeps running.

## Troubleshooting

- **A `#project` stayed in my title.** It names no active project in `jarvis.yaml`. Check the spelling, or that the project is not archived.
- **"A tag is one word"**. Use letters, numbers, `-` or `_`, with at least one letter. `+1` is not a tag.
- **"At most 10 tags."** Remove one first.
- **A change from the phone did not appear.** It is queued; open the app with the laptop reachable.
- **A shared point is read-only.** Its owner stopped sharing. See [Shared todos and PR threads](./shared-todos-and-pr-threads.md).
