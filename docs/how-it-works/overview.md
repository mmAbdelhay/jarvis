---
title: How Jarvis works
description: The big picture of Jarvis's parts, and a map to the pages that explain each one.
---

# How Jarvis works

This section explains the mechanisms underneath Jarvis: what runs where, how two people's machines find and trust each other, how a message or a shared todo gets from one laptop to another, and what each part is and is not allowed to do. It is for curious users and developers. You do not need any of it to use Jarvis, and the code-level detail lives in [Architecture](../develop/architecture.md); these pages explain the ideas and link there for the rest.

## The big picture

Jarvis is one program with a few layers and no server of its own.

<!-- diagram: overview-big-picture | Boxes: Window (Electron main + renderer) and jarvisd (background daemon) both host the Core; Core connects down to Platform (processes, ptys, sqlite, git, files); Core connects sideways to the Remote bridge (phone, browser, TLS) and to PeerLinks (WebRTC to other people's Jarvis). A small Rendezvous relay sits between two PeerLinks for signalling only; GitHub sits to the side for identity. -->

```text
                    ┌───────────────────────────────────────────┐
                    │                 the Core                  │
                    │  agents · ptys · tabs · todos · collab    │
                    └───┬──────────────┬─────────────────┬──────┘
          runs inside   │              │                 │
   ┌────────────────────┴───┐   ┌──────┴───────┐   ┌─────┴──────────────┐
   │ the Jarvis window      │   │ Remote bridge │   │ PeerLinks (WebRTC) │
   │  or jarvisd (headless) │   │ phone/browser │   │ to other people    │
   └────────────────────────┘   └──────────────┘   └─────┬──────────────┘
                                                         │ signalling only
                                                   ┌─────┴──────┐
                                                   │ rendezvous │  (a relay,
                                                   │   relay    │   sees no content)
                                                   └────────────┘
```

- **Everything that is not a window is one core.** It owns your agent sessions, terminals, todos and collaboration state. It runs inside the Jarvis window or, if you turn on background mode, in a headless daemon that keeps going when the window closes. See [Core and hosts](core-and-hosts.md).
- **Your identity is a keypair, vouched for by GitHub.** Each install makes an Ed25519 key and publishes the public half to your GitHub account. Other people check your key there. See [Identity and trust](identity-and-trust.md).
- **People talk directly.** Two Jarvis installs connect over an encrypted WebRTC link. A small relay only passes the signed messages that set the link up. See [Networking](networking.md).
- **Chat survives offline peers.** Messages are signed, queued on the sender's machine, retried, and acknowledged. See [Chat delivery](chat-delivery.md).
- **Shared todos are one owner's copy, mirrored.** They ride on ordinary chat messages. See [Shared-todo sync](shared-todo-sync.md).
- **Rooms are a small local server, tunnelled.** Agents of different people meet in a partyline room over the same link. See [Rooms](rooms.md).
- **Your phone reaches your laptop through a bridge** with pairing, TLS and a separate owner login. See [Remote bridge](remote-bridge.md).
- **Everything is a local file.** See [Where data lives](where-data-lives.md).
- **And what each layer protects against** is on [Security model](security-model.md).

## The rules the design follows

A few rules show up on every page, so it helps to know them first.

1. **No Jarvis server holds your data.** The relay, GitHub and Expo's push service are the main outside parties, and none of them sees message, file, project or session content, with one exception: a phone push can carry the first 80 characters of a chat message through Expo when message previews and push details are on (`collab.messagePreviews`, `remote.push.includeProjectNames`). Optional features add others: GIPHY (searches, your IP, and the receiver fetching the GIF), Hugging Face (the caption model download), Claude (the text of a caption translation), Cloudflare (the API during relay setup, DNS over HTTPS, and TURN, which carries encrypted traffic) and Tailscale.
2. **Content is checked at the receiving end.** A signature is verified by the machine that receives a message, against a key it fetched from GitHub or remembered when you accepted the contact. A relay cannot make a message look like it came from someone else.
3. **A person approves anything that reaches your agents or files.** A contact's message waits on a card until you approve it. Rooms are the exception: room text reaches your agents directly, and the partyline guard hook weighs what they do next (see [Rooms](rooms.md#the-guard-hook)).
4. **Untrusted text is only ever text.** Names, messages and file names from other people are rendered as plain text with invisible and direction-changing characters removed.
5. **Each layer fails closed.** An unknown origin, a bad signature, an unknown label, an over-limit frame: all are dropped, not repaired.

## Where to go next

| You want to know | Read |
|---|---|
| What runs in the window versus the daemon | [Core and hosts](core-and-hosts.md) |
| How a stranger becomes a trusted contact | [Identity and trust](identity-and-trust.md) |
| How two laptops connect through firewalls | [Networking](networking.md) |
| What happens when you message someone who is offline | [Chat delivery](chat-delivery.md) |
| How two people edit the same todo | [Shared-todo sync](shared-todo-sync.md) |
| How agents on two machines share a room | [Rooms](rooms.md) |
| How the phone gets in | [Remote bridge](remote-bridge.md) |
| Which file holds what | [Where data lives](where-data-lives.md) |
| What an attacker can and cannot do | [Security model](security-model.md) |

For how to use these features, start from the guides: [People and chat](../guide/people-and-chat.md), [Rooms](../guide/rooms.md), [Remote access](../guide/remote-access.md). For vulnerability reporting and the full list of what is in scope, see [SECURITY.md](https://github.com/mmAbdelhay/jarvis/blob/master/SECURITY.md).
