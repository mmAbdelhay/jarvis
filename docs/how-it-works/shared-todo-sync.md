---
title: Shared-todo sync
description: How a shared todo stays consistent between people with no server, using an owner's authoritative copy, versions and signed marker lines in chat.
---

# Shared-todo sync

This page explains how one todo point is kept the same on several people's laptops and phones: the owner-authoritative model, version numbers, the marker lines that carry it, resync, operations, and the rule that keeps it quiet. It is for developers and for anyone who wants to know why a change shows as "waiting". Using shared todos is covered in [Shared todos and PR threads](../guide/shared-todos-and-pr-threads.md); the code-level notes are in [Architecture](../develop/architecture.md#shared-todos).

## No new protocol

A shared todo adds **no new wire frame**. It travels as ordinary signed chat messages inside a normal conversation, so it inherits everything from [Chat delivery](chat-delivery.md): signatures, the outbox, retries, offline waiting. Each task is one **thread** whose root is the card that shared it.

A task message is a readable first line, which is what an older Jarvis shows, followed by hidden `jarvis-task*` **marker lines**:

```text
📌 Fix login · assigned to gaber
jarvis-task:<taskId>
jarvis-task-owner:<login>
jarvis-task-snap:<base64url JSON>
```

| Marker | Meaning |
|---|---|
| `jarvis-task:<taskId>` | The task's id, equal to the thread root's id |
| `jarvis-task-owner:<login>` | Who owns it now |
| `jarvis-task-snap:` | A **full snapshot** of the task. Owner only |
| `jarvis-task-set:` | A small owner **update** carrying the next version number |
| `jarvis-task-op:` | A member's single **change** |
| `jarvis-task-state:unshared` | Sharing stopped |
| `jarvis-task-resync:<v>` | "I have version v, send me a snapshot" |

A generic rule hides every `jarvis-<name>:` line from bubbles and message previews. Someone on an older Jarvis sees only the readable line, such as "✅ Gaber marked 'Fix login' done", never raw markers, and cannot work on the point.

<!-- diagram: shared-todo-sync | Two lanes: Owner's laptop (authoritative copy, version v) and Member's laptop (mirror). Member edits -> sends op -> owner applies, bumps v -> owner sends set/snapshot (coalesced ~1s) listing applied op ids -> member's mirror takes it if v is higher and clears "waiting". A dashed arrow shows resync request when the member sees a gap. -->

```text
   member (mirror)                              owner (authoritative, v=7)
        │── op: set status=doing, opId=a1 ───────────►│ apply, v=8
        │   (shows "waiting")                         │
        │◄── set v=8, applied=[a1] ───────────────────│  (coalesced ~1 s)
        │ v 8 > 7 : take it, clear "waiting"          │
        │                                             │
        │── resync: "I have v=6" ────────────────────►│ (if a gap was seen)
        │◄── full snapshot v=8 ───────────────────────│
```

## The owner rule

Every shared task has **exactly one owner**: the latest accepted `jarvis-task-owner` marker. The owner's laptop holds the real copy and its version wins.

- **Only the current owner's snapshots and updates count.** A snapshot or set from anyone else is ignored.
- **Versions only go up.** A mirror takes a snapshot or set only when its version `v` is higher than what it has.
- **Members send operations, not state.** When a member changes a title, notes, status, priority, due date, a sub-task or the assignee, their laptop sends an **op** with a unique id. The owner's laptop validates it, applies it, bumps `v`, and answers with a set or snapshot.
- **"Waiting" is exact.** The owner's answer lists the op ids it applied, so the sender's "waiting" marker clears for precisely those changes and no others. An op the owner refuses (a blank title, an assignee who is not a member, a size over the limits) is still recorded as seen, so the sender stops waiting and the next snapshot shows the truth.
- **Updates are coalesced.** After a change the owner waits about a second, batching further edits, before posting a set. Edits still inside that window when the app quits go out first, on a best-effort basis.

If the owner is offline, an op simply waits in the sender's outbox and is sent when they return.

## Who is allowed to say what

All markers go through the same gate before they touch state:

- accepted **only from members of that conversation**, and only in the thread whose root has the matching task id;
- the size of a message is checked **before decoding** (messages at most 12,288 bytes, the encoded payload at most 12,000);
- the content is re-validated against the limits: title 200 characters, notes 2,000, at most 30 sub-tasks each up to 200 characters, and one level of sub-tasks.

An oversized point is not shared, and an edit that would push a shared point over the limits is refused. Nothing is silently truncated.

## Resync

A message can be lost or arrive out of order, for instance if you were offline while several updates went out. A mirror notices a gap and posts `jarvis-task-resync:<v>`. The owner answers with a full snapshot. Two things stop this from becoming a storm: the owner answers at most one resync per task per 60 seconds, and mirrors rate-limit their own requests the same way.

The owner also resyncs itself. When Jarvis starts it rebuilds what it last posted for every task you own. A point edited after its last post, because the app quit or crashed mid-window, was never sent, so a full snapshot goes out to say what it is now.

## Handing over ownership

**Make @x the owner** posts an owner marker with a snapshot. The new owner flips their role first, then adopts the snapshot only if its version is newer than theirs. If their own copy is newer they keep it and announce it above the version the old owner claimed. Because a handover cannot know which of the members' ops reached the old owner, the new owner replays every op in the thread since the old owner's last post. Ops are idempotent, so one that already landed is a no-op.

**Stop sharing** posts `jarvis-task-state:unshared`. Mirrors become read-only and move to "Stopped sharing". Only the owner can hand over or stop.

## The noise rule

A todo changing a lot must not mean your phone buzzing a lot. Only three events are **loud**, meaning unread, a notification, and a phone push:

1. a point is **assigned to you**;
2. a point **you own** is marked done;
3. you are **made the owner**.

Every other task message is a **quiet line**. It appears in the thread, is logged in Activity as already read, and is skipped when the conversation's last-message preview is chosen. The chat API marks such messages so a client that ignores tasks still shows the first line. Loud events follow Do Not Disturb and Busy like chat.

## What this design buys and costs

- **Buys:** no server, no new transport, offline tolerance, and a task that reads sensibly on old versions.
- **Costs:** the owner's laptop is the source of truth, so a change made by a member only becomes "real" once the owner is reachable. There is no merge of concurrent edits; for each op the owner's order decides.

Next: agent rooms, in [Rooms](rooms.md).
