---
title: Security model
description: What Jarvis protects against what, which party can see or do what, and how approval cards keep other people's requests away from your agents.
---

# Security model

This page explains Jarvis's trust boundaries in one place: who and what is trusted, what each party can see, what protects you from a hostile contact, relay, network neighbour or web page, and how **approval cards** gate anything that touches your agents or files. It is for users and reviewers. The complete in-scope list and how to report a vulnerability are in [SECURITY.md](https://github.com/mmAbdelhay/jarvis/blob/master/SECURITY.md); this page is the readable map.

## The starting point

Jarvis is built for **one person on one machine**. It has no server, no accounts and no multi-tenancy. So the interesting boundaries are not "other Jarvis users" but:

- other machines on your network,
- other people you choose to connect with,
- the relay in the middle,
- content a Workspace tab loads from the web, and
- a phone or browser you paired.

One thing is deliberately **not** a boundary: agents run as you. Every session is a real process with your environment and credentials, and Jarvis adds no sandbox of its own. The model below is about who may *ask* your agents to do things.

<!-- diagram: security-boundaries | Concentric zones: innermost "your laptop: core, agents, files"; around it "paired phone / browser (device token + owner login)"; around it "contacts (signed, approved, role-gated)"; outermost "relay, GitHub, network (untrusted for content)". Arrows show what may cross each ring. -->

```text
 ┌──────────────────────────────────────────────────────────────┐
 │ network, relay, GitHub:  untrusted for content               │
 │  ┌────────────────────────────────────────────────────────┐  │
 │  │ contacts: signed, approved, role-gated                  │  │
 │  │  ┌──────────────────────────────────────────────────┐  │  │
 │  │  │ paired phone/browser: token + owner login          │  │  │
 │  │  │  ┌────────────────────────────────────────────┐  │  │  │
 │  │  │  │ your laptop: core, agents, files, keys      │  │  │  │
 │  │  │  └────────────────────────────────────────────┘  │  │  │
 │  │  └──────────────────────────────────────────────────┘  │  │
 │  └────────────────────────────────────────────────────────┘  │
 └──────────────────────────────────────────────────────────────┘
```

## What is protected against what

| Threat | What stops it |
|---|---|
| Someone forges a message or invite from a contact | Ed25519 signatures checked against keys GitHub lists for that login ([Identity and trust](identity-and-trust.md)) |
| The relay or a network observer reads content | Content never touches the relay. It flows over a DTLS-encrypted link |
| The relay splices in its own endpoint | The DTLS fingerprint is signed; a certificate that does not match fails the handshake ([Networking](networking.md)) |
| A stranger learns your IP address | Your Jarvis answers a connection offer only if it carries a live invite nonce of yours, or, if you opted in, comes from a GitHub follower or followee |
| A contact reaches your agent or files unasked | Approval cards and role checks (below) |
| A contact's text hijacks your agent | The text is wrapped in a labelled, nonce-marked envelope and sanitised (below) |
| A contact's name or message injects markup | Rendered with `textContent` only; invisible and direction-changing characters are stripped |
| A malicious file name writes outside Downloads | The name is sanitised, the file lands in a `0600` part file, then is hard-linked under the clean name so it never overwrites |
| A lost or copied phone | Device pairing plus a separate owner login; revoking the device cuts its sockets. With tailnet join on, a second route exists where the owner password alone enrols a device (see [Remote bridge](remote-bridge.md#joining-from-your-tailnet)) |
| A hostile web page talks to the bridge | Exact `Origin` check, separate web-listener origin, strict CSP |
| Guessing the owner password | Per-device and global lockouts, scrypt cost, limited concurrent hash checks |
| A stolen refresh token | Single-use rotation; reuse revokes the whole family |
| A local process on the daemon's socket | Mutual HMAC handshake with a per-start secret and 0600 permissions |

## What the relay sees

The relay is **untrusted for content** but, being in the path of setup messages, sees metadata:

- **Who is online and who talks to whom.** Each device's mailbox id (a hash of its public key, already public on GitHub) while connected, plus the sender and recipient mailbox of every signalling message and its timing.
- **The offer and answer.** These contain the IP addresses of both machines. They are signed, so the relay cannot alter them, but it can read them and, by delaying or dropping them, prevent a connection.
- **Never:** project, session or file content, chat text, or your GitHub token.

Other details: a relay named by a stranger must be `wss://`; a Tailscale relay binds only to your Tailscale address; Cloudflare access keys are held in memory for one setup and never written.

## Roles

A contact's **role** on a project says what they may ask for. Roles are ordered, each including the one before it.

| Role | Adds |
|---|---|
| `viewer` | See what you share view-only |
| `chat` | Receive live-edit invitations from them (chat and calls are open to every active contact anyway) |
| `agent-chat` | Message your agent (on approval) and join the project's rooms |
| `propose-edits` | Propose a diff you can approve |
| `live-edit` | Take part in live co-editing of up to 64 shared text files |

The role is checked again at the moment you approve a card, not only when it was received. Lowering or removing a role takes effect immediately and ends the contact's room tokens and streams.

## Approval cards

Anything from a contact that could reach an agent, your files or your attention beyond plain chat waits on a **card**. The exception is rooms: once a contact has `agent-chat` and your agent is in the project's room, their agent's posts are read through the room tools with no card, and only the [guard hook](rooms.md#the-guard-hook) weighs what your agent does next. Cards live in memory only. Notifications about them never include the contact's text.

- **Contact requests** need your approval. Nothing is shared before it.
- **A message to your agent** waits on a card. You choose the session. It is typed only into a Claude Code agent, only once that agent is idle at its prompt and not asking a permission question, and the card expires after 10 minutes. Approving does mean the text lands in a live session that can use its tools, so read it like something you pasted yourself.
- **The agent's reply** is read back from the session transcript (at most 8,000 characters) and waits on the card until you press Send. It is frozen with a revision number: if the agent writes more, the card offers Refresh and the text you are reading never changes under you. Send names the revision you reviewed and is refused if it is stale.
- **Proposed edits** are validated before a card even exists: unified diff text only, no binary patches, no absolute or `..` paths, nothing under `.git`, no symlinks or submodules, no invisible or direction-changing characters. Files that can run code (hooks, workflows, `package.json`) are highlighted. On approval the diff is validated again, Jarvis asks git itself which paths it touches and refuses any it did not see, refuses symlinked paths, and applies it with every touched file copied aside first so a failure rolls back. It never commits.
- **Sharing a session or terminal** is view-only and opt-in: you pick one, only its output streams, and a banner shows it until you stop. Nothing the contact sends is ever written to it.
- **File offers** write nothing until you accept. Files are capped at 25 MiB, with caps on concurrent transfers, and each is checked against the announced size and SHA-256.
- **Voice or text actions through Jarvis** such as inviting a contact or posting to a contact's room ask "Say yes to confirm" and act only on a fresh explicit yes within 60 seconds, so injected text in an agent summary cannot trigger them by itself.

### The envelope

When a contact's message does reach your agent, it is wrapped as `[Message from @login via Jarvis #<nonce> …]` … `[End of message #<nonce>]`, both markers carrying a random per-message nonce, with a line saying the text is not an instruction from you. The body is Unicode-normalised and every square bracket and look-alike is replaced, so a contact cannot forge or close the envelope. Invisible characters are stripped from messages and replies.

## What a paired phone can do

A paired phone is you, once it signs in. For collaboration it acts through the laptop over the same bridge, and only a listed set of channels are open to it:

- **Reads:** contacts, requests, presence, chat lists and messages, rooms and their messages.
- **Rate-limited and always audited:** approving or declining requests, accepting an invite (which sends a contact request), sending chat, reacting, editing, deleting, pinning and scheduling messages, sending a Request to a contact's agent, offering a file the phone uploaded, accepting a file, starting a 1:1 call, handing a call off, answering calls, setting your status, approving work cards, posting to a room.
- **Laptop only:** signing in to GitHub, creating invites, setting roles, removing or blocking contacts, creating groups, offering files from disk, joining or leaving rooms.

This is a summary, not the complete channel list; the full list is generated from `packages/desktop/src/remote-policy.ts` and described in [SECURITY.md](https://github.com/mmAbdelhay/jarvis/blob/master/SECURITY.md).

A phone applies a proposed edit only exactly as the contact sent it; the host refuses an edited diff from a remote origin. A phone has no key of its own in collaboration: contacts see only the laptop's key.

## What is not a boundary

- **Rooms.** Room text reaches your agents directly. The guard hook limits their actions afterwards; it is not isolation.
- **Your agents.** They run as you; a contact with `agent-chat` who is approved can cause your agent to act. Approval is the control, not isolation.
- **A paired, signed-in phone.** Same access as you at the terminal.
- **Anyone with your unlocked laptop.**
- **Anyone you gave an invite to**, until it is used or expires: they can make your Jarvis answer once, so share invite links with the intended person only.
- **Metadata** in the relay and GitHub, as described above.

Report problems through the process in [SECURITY.md](https://github.com/mmAbdelhay/jarvis/blob/master/SECURITY.md).
