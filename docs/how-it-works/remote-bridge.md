---
title: Remote bridge
description: How a phone or browser reaches your laptop, covering pairing, pinned TLS, owner login, passkeys, origin checks and the audit log.
---

# Remote bridge

This page explains how the phone app and the browser client reach your laptop: when the bridge listens at all, how a device is paired, how TLS is trusted, the separate owner login, passkeys, origin checks, and what is audited. It is for developers and for anyone deciding how far to trust a paired device. Setup steps are in [Remote access](../guide/remote-access.md); the module-level layout is in [Architecture](../develop/architecture.md#remote-security-layers).

## It is off unless you ask

The bridge never listens unless `remote.enabled` is on **and** one of these holds: a device is already paired, a pairing window is open (or a pair session is in progress), or Tailscale join-by-password is on (`remote.tailnet.enabled`, see [Joining from your tailnet](#joining-from-your-tailnet)). It binds only the one address `remote.bindAddress` names (loopback by default), never every interface unless you configure that. It will not start at all without an owner password. With nothing paired, no window open and tailnet join off, no socket is open.

An optional **idle auto-disable** closes the listener after a set number of minutes with no paired device connected and no pairing window open, then writes `remote.enabled: false` back to `jarvis.yaml`.

## Four layers, each failing closed

<!-- diagram: remote-bridge-layers | A request path left to right: phone/browser -> TLS 1.3 -> origin check -> device token (pairing) -> owner login (locked until password/passkey) -> dispatch table with remote policy. Each box has a "refused" arrow downward. -->

```text
 device ──TLS 1.3──► origin check ──► device token ──► owner login ──► handler table
                     (who may       (which device)   (is the owner    (remote-policy
                      upgrade)                        holding it)      checked)
```

1. **Transport and origin.** TLS 1.3, then an exact `Origin` check on the WebSocket upgrade.
2. **Device token.** Pairing says *which device* is talking; every connection presents its token first.
3. **Owner login.** A paired connection starts **locked** until the owner signs in.
4. **Remote policy.** Only channels marked remote-legal are reachable; desktop-only handlers are not in the bridge's reach at all.

## Pairing

Pairing opens a short window and a second confirmation step on the laptop. This is one of two ways a device gets a token; the other, [joining from your tailnet](#joining-from-your-tailnet), has no confirmation step.

1. You open a pairing window. It carries a secret that is valid for **120 seconds**, shown as a QR code and link: `jarvis://pair?v=2&host=…&port=…&secret=…&fp=…`.
2. The phone scans it. It first shows the host, port and the certificate fingerprint tail so you can check they match before anything connects.
3. When the phone connects and presents the right secret, the laptop opens a **confirmation** and shows a dialog naming the requesting device and the source address it connected from. You have 60 seconds to approve. A QR photographed by an attacker can name itself "iPhone", but cannot choose the address it connects from.
4. On approval the laptop mints a device id and a long device token. Only one window is open at a time, and opening a new one cancels the old.

A phone holds several machines, but a link never silently replaces the pairing it already holds for a machine: that machine must be removed first. A link or QR code for a machine the phone does not yet hold adds that machine through the same pair screen, up to 16 (the browser client holds one). More machines can also be added by name; see [Remote access](../guide/remote-access.md#your-machines-on-tailscale). Pairing protocol version is 2; an app and a laptop on different versions refuse each other at connect.

## TLS: two ways to be trusted

How the phone trusts the laptop is fixed at pairing time.

| Mode | Certificate | The phone trusts it by |
|---|---|---|
| **Pinned** | A self-signed certificate the laptop generates, valid for 10 years | The exact SHA-256 fingerprint carried in the pairing link; a mismatch closes the socket before any frame is sent |
| **Named** | A real certificate from `tailscale cert` with a DNS name | The operating system's normal trust store; the link carries the name |

The sidecar tabs (Editor, Database, Cluster) on a phone work only in the named mode, because they run in a browser view that needs a trusted name. If the laptop's certificate setup changes, devices must pair again.

## Joining from your tailnet

With `remote.tailnet.enabled` (off by default, changeable only at the laptop), a device on your tailnet can enrol with the owner password alone, over `/pair`. This path needs no pairing window and shows **no confirmation dialog**: the owner password is the only gate, and an alert follows afterwards (a desktop alert naming the device and, if push is on, a push to your paired phones). The device is then listed with the paired devices and revoked there.

- **Limits.** Failed joins share one limiter: after 5 wrong passwords every join is refused for 60 seconds, doubling with each further failure up to 1 hour. It is separate from the owner-login limits, so failed joins never lock out a paired device.
- **Funnel guard.** Turning it on is refused while Tailscale Funnel exposes the bridge or web port, and Jarvis rechecks every 60 seconds. If Funnel starts exposing either port, every listener closes until Funnel is off and the switch is cycled.
- **Relay mode.** In relay mode Jarvis binds `127.0.0.1` and `tailscale serve --proxy-protocol=2` forwards to it, so the real source address comes from a PROXY v2 header. The header is read only in this mode, only on a loopback listener, and is required there.
- **The peer file.** The web listener answers `/jarvis-peer.json` so other Jarvis machines on the tailnet can find this one (five fields, nothing else).

The details, with what is in scope, are in [SECURITY.md](https://github.com/mmAbdelhay/jarvis/blob/master/SECURITY.md).

## Owner login

Pairing alone opens nothing. A connection is **locked** and answers only the sign-in channels: status, password login, passkey login, token refresh, resume and logout. Everything else, including every screen, subscription and upload, is refused with `locked`. A lost phone with a valid pairing cannot see or run anything.

- **The password** is set only on the laptop, at least 12 characters, stored as a scrypt hash in `~/.config/jarvis/remote/owner.json`. At most 2 hash checks run at once with 8 queued, so a flood cannot exhaust the machine.
- **Tokens.** A sign-in returns a 15-minute access token (memory only) and a rotating refresh token. The refresh token expires after 7 days unused or 30 days after the sign-in. Only SHA-256 hashes of refresh tokens are written to `sessions.json`.
- **Reuse detection.** A lost reply may be retried within 10 minutes. Any other reuse of a retired refresh token is treated as theft and revokes the whole sign-in family, with a desktop notification.
- **Guessing limits.** 5 wrong passwords per device, then a lockout from 1 minute doubling to 1 hour. Twenty failures across the bridge in an hour pause everyone for 15 minutes. These counters live in memory, so a restart resets them.
- **What signs everyone out.** Changing the password, deleting a passkey, or **Sign out everywhere**. Locking happens on the spot and also tears down that device's subscriptions and sidecar connections.

## The browser client and passkeys

The same app runs in a browser, served from a **second** TLS listener on its own port (the bridge's plus one, 7718 by default). A separate port is a separate browser origin, so pages proxied through the bridge cannot read the web app's storage. The web listener serves only static files: `GET` or `HEAD`, exactly one `Host` header matching the certificate name and port, no path tricks, no upgrades, under a strict Content-Security-Policy. With tailnet access on, it also answers `/jarvis-peer.json` with five fields (machine name, label, protocol version, bridge port, web port) and nothing else. Anything else has its socket destroyed with no reply.

A browser can also sign in with a **passkey** (WebAuthn). The relying party is the certificate's DNS name and the expected origin is the web listener's. Registering one requires an already signed-in connection and asks for the password again. With either value unknown, every passkey call answers `unsupported`. The phone app uses the password and the phone's own unlock instead.

The pairing code in a browser link sits after the `#`, so it is never sent to the laptop as part of the page request, and the page removes it from the address bar once read.

## Origin checks

On the `/rpc` and `/pair` upgrades the bridge accepts exactly three kinds of caller: no `Origin` header at all (a non-browser client), exactly the native app's `jarvis-app://native`, or exactly the web listener's origin while browser access is on. Anything else, notably the bridge's own origin, is destroyed before the WebSocket library sees it. The comparison is exact and a repeated header never passes. The class is checked again when the upgrade completes, in case the web listener closed in between.

## Revoking a device

Revoking a device closes its connections and cuts every sidecar socket and handle it held, mid-stream. Its device token stops working. Because device tokens do not expire on their own, revoking a lost device is the only way to invalidate its token.

## The audit log

`~/.config/jarvis/remote/audit.log` (mode 0600, rotated once to `audit.log.1` past 5 MiB) records pairings, connections, authentication failures, sign-ins and lockouts, revocations, every mutating remote call, the first input into each session per connection, refused calls (capped per connection), pushes the laptop queued (`push-queued`), tailnet joins (`joined-by-password`, `join-failed`) and idle shut-offs, by device id and channel name. By design, no event type can carry a token, a secret, what you typed, what an agent printed, or file content. Repeated refusals are collapsed into one line with a count so a retry loop cannot flood it.

## Collaboration over the bridge

A paired phone does collaboration **through the laptop**. Only a listed set of collaboration channels are open to it. Reads, such as contacts, rooms and chat lists, are allowed. Mutations that change who can reach the laptop or send something (approving a request, sending chat, posting to a room, answering a call) are rate-limited and always audited. Creating invites, setting roles, removing or blocking a contact, and signing in to GitHub stay on the laptop. See [Security model](security-model.md#what-a-paired-phone-can-do).

## When a paired device is you

Once paired and signed in, a phone can run commands on the laptop as you, exactly like an agent session. Treat a paired phone like a second person at your terminal. The layers above exist so that a lost or copied phone, a stranger on the network or a hostile web page cannot reach that point.

Next: [Where data lives](where-data-lives.md).
