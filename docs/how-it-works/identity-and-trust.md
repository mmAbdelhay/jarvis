---
title: Identity and trust
description: How Jarvis proves who someone is using GitHub and device keys, and how a stranger becomes a contact you approve.
---

# Identity and trust

This page explains how two Jarvis installs decide to trust each other with no account system of their own: GitHub sign-in, the device key, how signatures are verified, invites, approval, revoking, and what your phone does (and does not) have to do with it. It is for people who want to know exactly what a contact can verify about you. The how-to is in [People and chat](../guide/people-and-chat.md); the connection mechanics are in [Networking](networking.md).

## The idea in one paragraph

Jarvis has no user database. Your identity is a **GitHub login**, and the proof that a message came from you is a signature by a **device key** that your GitHub account publicly lists. Anyone can fetch that list from GitHub and check a signature themselves. Jarvis never asks anyone to trust a relay or a Jarvis-run server to vouch for you.

![Diagram: a GitHub login lists a public signing key; the matching private device key signs invites, signalling envelopes and chat messages, which the other person checks against GitHub.](../media/diagrams/identity-chain.svg)

<details>
<summary>Text version</summary>

```text
  your GitHub login ──lists──► public signing key ◄──pair── device-key.pem (private,
                                      │                      never leaves your machine)
                                      │ fetched by the other side
                                      ▼
   invite · signalling envelope · chat message   ──signature checked──►  accepted / dropped
```

</details>

## Signing in: GitHub device flow

Sign-in uses GitHub's **device flow**, so there is no client secret anywhere and no browser redirect into the app. Jarvis asks GitHub for a code, shows it to you, you enter it on GitHub, and Jarvis polls until GitHub hands back a token.

- **Scopes.** Sign-in asks for two: `read:user` and `write:ssh_signing_key`. A third, `gist`, is requested separately and only if you turn on **Let people find me on GitHub**, through a second device flow.
- **The token** is saved in `~/.config/jarvis/collab/github-token.json` (mode 0600) and is sent only to GitHub's API.
- **The OAuth app.** The client id is the built-in Jarvis GitHub app's, or `collab.githubClientId` if you set your own.

## The device key

The first time collaboration starts, Jarvis generates an **Ed25519** keypair on that machine and stores the private half in `~/.config/jarvis/collab/device-key.pem` (mode 0600, written atomically; a key restored from a backup with loose permissions is tightened again on load). Signing out removes the token but keeps the key, so the same identity is reused next time.

Three values are derived from the public half:

| Value | What it is | Used for |
|---|---|---|
| Public key | An `ssh-ed25519` public key | Published to GitHub; used to verify signatures |
| Fingerprint | OpenSSH style, `SHA256:` plus unpadded base64 of the key blob | Pinned in invites and contacts |
| Mailbox id | The first 16 bytes of the key's SHA-256, as 32 hex characters | Where the relay delivers messages to you |

Jarvis uploads the public half to GitHub as an **SSH signing key** (not an authentication key: it cannot log in or push), titled `Jarvis <hostname> <8 chars>`. The hostname in that title is publicly visible on your GitHub profile's signing-key list.

## How a signature is verified

Every signed object in collaboration follows the same pattern, and every one has its own **domain string** prefixed to the signed bytes, so a signature made for one purpose can never be replayed as another. Examples are `jarvis-invite-v1`, `jarvis-signal-v1`, `jarvis-chat-v1` and `jarvis-card-v1`.

To check a signature from `@sara`, the receiver:

1. Gets Sara's signing keys from GitHub (`/users/sara/ssh_signing_keys`), cached for 10 minutes, or uses the key it remembered when she became a contact.
2. Keeps only keys whose fingerprint equals the one claimed.
3. Checks that the key's mailbox id matches the claimed mailbox.
4. Verifies the Ed25519 signature over the exact bytes it received, never over a re-encoding.

If anything is malformed, verification simply returns "not verified". It never throws on hostile input.

## Invites

An invite is the way you hand someone your identity. It is a link, `jarvis://invite#<payload>.<signature>`, where the payload contains your GitHub login, display name, key fingerprint, mailbox id, optional home relay address, a random 22-character **nonce**, and an expiry. It is signed with your device key.

- **Lifetime.** Seven days by default, at most 30.
- **Checking one** (what the other person's Jarvis does when they paste it): reject it if malformed, expired, too long-lived, from yourself, from someone already a contact, or from someone blocked. Then fetch your signing keys from GitHub and verify the signature. The result is one of a short list of reasons, such as "unknown key" (the key is not on your GitHub account) or "bad signature".
- **Untrusted display.** The name and login in an invite were chosen by whoever made it. The UI shows them as plain text with bidi, invisible and control characters removed, and offers an invite only after its signature checks out.

## Approval

Pasting an invite does not make you a contact. It sends a **contact request** to the invite's owner, and the owner decides. When the request arrives, the owner's Jarvis decides in a fixed order:

| Situation | Outcome |
|---|---|
| The sender is blocked, or is the owner's own login | Dropped silently |
| The sender is already an active contact, or the owner already asked them | Accepted automatically |
| The invite was never issued by this install, or was already used | Rejected as a replay |
| The invite has expired | Rejected |
| Otherwise | Shown as a **card** in the Inbox, for you to approve or decline |

Nothing is shared until you approve. Roles are set per project afterwards. Chat and calls are open to every active contact regardless of role, while actions that touch your agents or files need a role (see [Security model](security-model.md#roles)).

**Why strangers do not see your IP address.** Your Jarvis answers a connection offer from a non-contact only if it carries the nonce of one of your live (unused, unexpired) invites. With no outstanding invite, every stranger offer is dropped without a reply. If you turn on **Let people find me on GitHub**, an offer may also come from someone who follows you or whom you follow; that relationship is checked with GitHub before your Jarvis answers.

A contact's key is remembered when they become a contact and re-checked against GitHub at most every 10 minutes.

## Revoking

Each install has its own key, so revoking is per device.

- **Delete the key on GitHub** (Settings, SSH and GPG keys, Signing keys). Invites from that device stop verifying within about 10 minutes, because GitHub's key list is cached that long; a restart of the checking Jarvis, and the invite check and Ask to connect, re-read it immediately. A contact whose key disappears has its live connection closed and can no longer connect. If GitHub is unreachable at that moment, the remembered key is kept rather than locking everyone out.
- **Remove or block a contact** in Jarvis. Their chat queue is dropped, room tokens are revoked and open room streams are reset.
- **Revoke the OAuth app** under GitHub's Authorized OAuth Apps to take the token away as well.

**One device per login.** A mailbox is derived from the device key, and each computer makes its own key. A second computer therefore has a key your contacts do not recognise: they keep the key they verified, so signalling from it is dropped. Only running the same key twice (a copied `device-key.pem`, say) makes the newer connection take the mailbox; the older one then shows "Another Jarvis took over".

## Phones and "delegation"

A paired phone does **not** have its own collaboration identity. It acts *through its laptop*: contacts only ever see the laptop's device key, so a contact cannot tell which of your devices did something. A per-phone certificate signed by the device key was considered and is **not built**.

What stands in its place is the phone's authenticated bridge connection. Moving a call between laptop and phone, for example, is accepted only from a bridge device that is connected and owner-unlocked right now (see [Remote bridge](remote-bridge.md)); a contact can never start it. The audit log records which paired phone triggered a contact action, by channel name.

## What GitHub, the relay and your contacts each learn

| Party | Learns |
|---|---|
| GitHub | That you signed in, your public signing key with its hostname title, lookups of other people's keys, and (only if you enable it) a public card gist |
| The relay | Which mailboxes are online and who signals whom; see [Networking](networking.md) |
| A contact | Your login, name, key fingerprint, and your IP addresses (from the connection itself, not only during calls) |

Next: [Networking](networking.md).
