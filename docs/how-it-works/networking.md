---
title: Networking
description: How two Jarvis installs connect over WebRTC, how signed signalling and the rendezvous relay set the link up, and what TURN is for.
---

# Networking

This page explains how two people's Jarvis installs find each other and open an encrypted channel: the **PeerLink** (WebRTC DataChannels), the signed fingerprints that bind it to a GitHub identity, the **rendezvous** relay that carries the setup messages, and TURN for hard networks. It is for developers and for anyone checking what a relay can see. Who is trusted is on [Identity and trust](identity-and-trust.md); what rides on the link is on [Chat delivery](chat-delivery.md) and [Rooms](rooms.md).

## The shape of it

Two parties need to reach each other through home routers and firewalls, and neither runs a server. Jarvis solves that the way a video call does: a lightweight relay passes a few setup messages, then the two machines talk **directly** over WebRTC. The relay is never in the data path.

<!-- diagram: networking-handshake | Sequence: Alice's Jarvis sends a signed "offer" envelope to Bob's mailbox through a relay; Bob's Jarvis verifies it against GitHub and replies with a signed "answer"; both exchange signed ICE candidates; then a direct DTLS-encrypted DataChannel opens between them, labelled ctl, chat, file, call, pl:<mailbox>. The relay is drawn off to the side, outside the final channel. -->

```text
   Alice                      relay                       Bob
     │ ── signed offer ─────────►│── signed offer ───────►│  verify against GitHub key
     │◄── signed answer ─────────│◄── signed answer ──────│
     │ ── signed ICE ───────────►│──────────────────────► │
     │                                                    │
     │════════ direct, DTLS-encrypted DataChannels ═══════│
```

## PeerLink: one authenticated WebRTC link per contact

A PeerLink is a WebRTC peer connection between two daemons, implemented with the `werift` library, carrying several **labelled DataChannels** over one DTLS connection:

| Label | Carries |
|---|---|
| `ctl` | Control messages: contact requests, presence pings, room join and list, key checks |
| `chat` | Signed chat messages, operations, receipts, missed-call notices |
| `file` | File offers and chunks |
| `call` | Call signalling |
| `work` | Contact messages to your agent, proposed diffs, replies and shares |
| `coedit` | Live co-editing |
| `pl:<mailbox>` | The rooms tunnel to a host (see [Rooms](rooms.md)) |

Each side registers the labels it is willing to accept. A label the other side opens that you did not allow is closed unbound. A **stranger** link, to someone not yet a contact, can carry only `ctl`. Closing any one channel closes the link. An inbound message over 256 KiB closes the link.

## Binding the link to an identity

WebRTC encrypts with DTLS using a throwaway certificate, so encryption alone proves nothing about *who* is on the other end. Jarvis binds the certificate to a GitHub identity in three steps:

1. The **offer** and **answer** are signalling envelopes signed with the sender's device key. The signed body includes the SDP and the DTLS fingerprint, `dtls`.
2. The receiver checks the signature against a key GitHub lists for that login (or the key remembered for a contact), and checks that the SDP's `a=fingerprint` line equals the signed `dtls`.
3. The WebRTC stack then verifies the peer's actual DTLS certificate against that SDP fingerprint during the handshake, and fails the transport on a mismatch.

So neither the relay nor anything on the path can splice in its own endpoint: it cannot produce a signature for a fingerprint it chose, and a certificate that does not match the signed fingerprint never completes DTLS.

Other checks on signalling envelopes:

- **Freshness.** An envelope whose timestamp is more than 2 minutes off is dropped (the log notes clock skew).
- **Replay.** Recently seen envelope ids are remembered for 10 minutes, up to 10,000 of them, and a repeat is ignored.
- **Session binding.** Answers, ICE candidates and goodbyes must carry the id of the offer that started the session.
- **Caps.** A raw envelope is at most 64 KiB, ICE candidates per session and their length are capped, and each side budgets its own signalling sends (24 a minute, with ICE and goodbye giving way to offers and answers) below the relay's limit of 30.

## The rendezvous: a relay that only forwards

The rendezvous is a small WebSocket service. It is deliberately dumb.

- **Mailboxes.** Your mailbox id is derived from your public key. To use it you connect and prove ownership by signing a challenge with your device key. The signature binds to the host and port you dialled.
- **Forwarding.** Once authenticated you may send opaque signed envelopes to other *online* mailboxes. The relay checks only the destination and the frame size (64 KiB) and never looks inside.
- **No storage.** If the target is not online the relay answers "offline" and the message is gone. Anything that must survive is kept by the sender (see [Chat delivery](chat-delivery.md)).
- **One socket per mailbox.** A newer connection takes the mailbox and the older one is closed with code 4001. Sends are limited to 30 a minute per mailbox, and a socket that keeps hitting the limit is closed.
- **Keepalive.** A client quiet for 30 seconds sends a small ping and the relay answers; a dead socket is reconnected with backoff.

On the first reply after authentication the relay also hands the client its **ICE servers** (STUN, and TURN if configured).

### Your own relay

Each person has a **home relay**, and your invites carry its address. To reach a contact, Jarvis dials *their* relay, so nobody has to share a server. You choose the relay in **Settings → Collaboration**:

- **Cloudflare**: a small Worker deployed into your own Cloudflare account. The access key is used for that one setup and never stored.
- **Tailscale**: an embedded relay that binds only to this machine's Tailscale address and stops when Tailscale does.
- **Custom**: a URL you run yourself (`wss://…/v1/mailbox`; `ws://` only on a LAN or tailnet).

The relay is trusted for **neither content nor identity**. It can see metadata (who is online, who signals whom, when, and the IP addresses inside offers and answers) and can delay or drop messages, but it cannot forge or alter them. See [Security model](security-model.md#what-the-relay-sees) for the full list.

### Choosing which relay to send through

When Jarvis sends a signalling envelope it tries routes in a fixed order, stopping at the first that accepts:

1. **The contact's own relay**, if you know it, otherwise your home relay.
2. For someone who is still only *asking* you to connect, the relay their request named.
3. The relay they last reached you on, if that socket is up.
4. A home relay you just left, while its 10-minute grace period lasts.

A relay named by a stranger must be `wss://`; plain `ws://` is used only for your own home relay and for contacts you have accepted. Idle contact-relay sockets are closed after 5 minutes. When you change your relay, contacts are told the new one and keep reaching you through the old one for 10 minutes meanwhile.

## Dialling, retrying and presence

- **Connect timeout.** A dial gives up after 45 seconds. An offer sent with no answer at all is retried once.
- **Backoff.** After failed dials to a contact, the wait before the next grows from 10 seconds up to 5 minutes. At most 8 connection attempts run at once, and strangers are capped per login and in total.
- **Presence.** Open links are pinged every 20 seconds. A contact counts as online if it answered within 50 seconds, so a half-dead link is noticed rather than trusted.
- **Idle links** with no use for 5 minutes are closed and reopened on demand.

## TURN and hard networks

Most pairs of machines can connect directly using STUN, which only tells each side its public address. Some networks, such as strict corporate firewalls or symmetric NATs, block that. For those, a **TURN** server relays the encrypted media and data.

- The default ICE list is a public STUN server.
- With a Cloudflare relay, TURN credentials are added only if the relay's key has the Realtime permission; otherwise the Settings page says "Call fallback: off".
- TURN carries only DTLS-encrypted traffic. It sees that two addresses are talking, not the content.

For calls, the media flows between the devices that hold the call (the laptop window or a paired phone) and never through the daemon or the relay. Browser tabs inside Jarvis (Workspace and Personal browser pages) run with a WebRTC policy that hides your LAN and tailnet address from the pages they load; the main Jarvis window is unrestricted so calls work.

Next: how a chat message travels once the link is open, in [Chat delivery](chat-delivery.md).
