---
title: Chat delivery
description: How a chat message is signed, queued, retried, acknowledged and shown, including what happens when the other person is offline.
---

# Chat delivery

This page explains the life of a people-chat message: how it is signed, how it waits in an **outbox** when the other person is offline, how retries and **receipts** work, and how threads fit in. It is for developers and for users who want to know what "delivered" actually means. How chat looks and behaves is in [People and chat](../guide/people-and-chat.md); the link underneath is in [Networking](networking.md).

## There is no server in the middle

Chat goes directly from one laptop to the other over the encrypted `chat` DataChannel of their PeerLink. No server stores your messages. That has one consequence that shapes everything below: if the other person's laptop is off, **your laptop** is the only place the message exists until they come back.

<!-- diagram: chat-delivery-flow | Flowchart: compose -> sign with device key -> store in local conversation + outbox (collab.db) -> link open? yes: send on chat channel; no: wait -> receiver verifies signature + membership -> stores -> sends "delivered" receipt -> sender removes the outbox entry. Later "read" receipt follows. A retry loop with growing delay runs from the outbox. -->

```text
 compose ─► sign ─► save locally + outbox ─► link open? ─yes─► send on `chat`
                          ▲                     │ no                  │
                          │ retry, growing      ▼                     ▼
                          └──────────── wait for link        receiver: verify ─► store
                                                                      │
                  outbox entry removed ◄──── "delivered" receipt ◄────┘
```

## What a message is

A chat message carries the conversation id, a message id, a time and the text. The sender signs those fields with its device key under the domain `jarvis-chat-v1`. The receiver accepts it only when all of these hold:

- the sender named in the message is the contact at the other end of *this* link;
- the signature verifies against that contact's key;
- the shape and size are valid. Text is at most 16 KiB and a frame at most 128 KiB.

Messages are never forwarded, so nobody can relay a message on someone else's behalf. A message is validated before anything is created, so an invalid one cannot open a conversation. A repeated message id is stored once, even after the original has been pruned: the last 10,000 pruned ids are remembered, and the "delivered" receipt is still sent for a repeat, because the first receipt may have been lost.

## The outbox

When you send, the message is stored locally right away and also appended to the **outbox**, a table in `collab.db`. The outbox is what makes offline delivery work, and it survives a restart.

- **When it is tried.** A pass runs every 60 seconds, when the relay becomes ready, and right when a link to that contact opens.
- **How a send works.** For each entry Jarvis gets the link to the contact (dialling if needed) and writes the payload on the `chat` channel. A link that has been closed is not counted as sent.
- **Sent is not delivered.** The entry stays in the outbox after it is written to the channel. A link can look open while the peer has just restarted, so only an acknowledgement removes it.
- **Retries back off.** After each attempt the next one is scheduled further out: 60 seconds doubling each time, capped at 30 minutes. When a link to that contact opens, their waiting chat entries are released at once, so the queue drains as soon as they are online instead of waiting out the backoff.
- **It gives up after 7 days.** An entry older than a week is deleted. An operation or a missed-call notice that the peer never acknowledged is dropped the same way.
- **Only to active contacts.** If you remove or block someone, their queued chat entries are discarded rather than sent later.
- **Order.** Entries are tried oldest first. One failed contact does not stop the pass for others: it is skipped for the rest of that pass.

## Receipts

Two kinds of acknowledgement come back over the same channel. They are not signed separately: they are trusted because they arrive on the authenticated link, and a receipt must also name a member of the conversation.

| Receipt | Meaning | Effect |
|---|---|---|
| **delivered** | The other laptop verified and stored the message | The sender drops the outbox entry; the message shows a delivered mark |
| **read** | The other person opened the conversation | Covers everything up to that point; shown as read |

Details that matter:

- A receipt is only about **your own** messages. Receipts for someone else's messages are ignored.
- Read state follows the order messages **arrived on the reader's laptop**, not the sender's clock. A sender cannot hide a message from "unread" by lying about its time.
- A read receipt is sent per conversation, for the newest message from each sender, and the main chat and each thread keep their own read mark.
- Receipts themselves are not retried forever: a receipt is sent once, and is naturally repeated whenever the sender retries a message that was never acknowledged.
- While you appear offline, typing indicators stop but receipts still go out, so a contact can tell you read their message.

## Operations: edits, reactions, pins, deletes

Reactions, edits, deletes and pins are **operations**: separate small frames, each signed under `jarvis-chat-op-v1`, with its own acknowledgement (`op-ack`) that clears its outbox entry. The receiver accepts one only if it comes from the contact at the other end of the link, from a member of the conversation, about a message it already has, and with a valid signature. Only a message's author can edit or delete it; any member can react or pin.

State is **last writer wins by the author's time**, so replaying an old operation changes nothing. A delete is a tombstone that no later operation can undo. An operation that names a message the receiver does not have yet is *not* acknowledged, so it comes around again after the message does.

## Threads

A reply carries the id of the thread's first message. That parent link is signed separately (`jarvis-chat-thread-v1`, covering the conversation, the reply id and the parent id), so the original message signature is unchanged and an older Jarvis that ignores threads still verifies the message. A reply whose thread signature fails is dropped. Threads are one level deep: a reply to a reply joins the first message's thread.

## Groups

A group has 2 to 4 members, fixed by its creator. The creator sends a signed group record in a `conv` frame; a member accepts it only from the creator and only if both are members, and answers `conv-ack`. Messages queued behind a group record the member had not yet seen are released as soon as the acknowledgement arrives rather than waiting out their backoff. Group ids and 1:1 ids are separate spaces, so a group cannot take the id of a direct conversation. If a member cannot reach another member, they tell the creator, who sees "@x can't reach @y".

## Missed calls and scheduled messages

- A **missed call** to someone offline is a small signed notice (`jarvis-missed-call-v1`) queued in the same outbox and acknowledged the same way. It is recorded once even if replayed.
- A **scheduled message** ("send later") stays in the sender's `collab.db` and is *unsigned* until it is actually sent, at its time or when the contact comes online. Nothing about it leaves your laptop earlier.

## Limits worth knowing

| Limit | Value |
|---|---|
| Text per message | 16 KiB |
| Chat frame | 128 KiB |
| Chat frames per contact | 200 a minute; extras are dropped |
| Messages kept per conversation | 5,000 |
| Outbox lifetime | 7 days |
| Retry delay | 60 s, doubling, up to 30 min |

## When something goes wrong

- **The other person is offline for a week.** The message is dropped from the outbox. Your local copy stays but never shows as delivered.
- **The signature fails.** The message is dropped and a rate-limited log line says so. Nothing is created.
- **They run an older Jarvis.** Unknown frame types are dropped without a reply, so new operations stay in your outbox until they expire.
- **The relay is down but a link is up.** New messages wait in the outbox until your relay reconnects, even over an open link: every chat message, operation, read receipt and missed-call notice goes only through the outbox, and the outbox flushes only while the home relay is ready. Only immediate replies (delivered receipts, acknowledgements, typing) go out over the live link meanwhile.

Next: how a todo is kept consistent between people, in [Shared-todo sync](shared-todo-sync.md).
