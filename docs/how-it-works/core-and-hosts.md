---
title: Core and hosts
description: How Jarvis separates its logic from the window, and how the same core runs in Electron or in the jarvisd background daemon.
---

# Core and hosts

This page explains how Jarvis is split into a **core** that does the work and **hosts** that run it: the Electron window, or the headless `jarvisd` daemon. It is for developers and for anyone who wants to know what keeps running when the window closes. The import-by-import detail is in [Architecture](../develop/architecture.md#the-core-and-its-hosts); the user side of background mode is in [Background daemon](../guide/background-daemon.md).

## One core, two places to run it

Everything that is not a window is built by one function, `createCore`: the table of handlers, agent sessions and ptys, the Editor/Database/Cluster sidecars, the Workspace's tab state, the notifier, the remote bridge, and collaboration. The core imports no Electron, and a test enforces it. That is why the same core can run in two hosts.

<!-- diagram: core-two-hosts | Two boxes side by side. Left: Electron app (window, view reconciler, preload) with a CoreClient that is either in-process (createCore inside) or a socket client. Right: jarvisd (createCore + remote bridge + web listener) behind a local control socket. An arrow labelled "control socket (local)" joins the socket client to jarvisd. -->

```text
   Electron app                               jarvisd
   ┌──────────────────────────┐              ┌────────────────────────┐
   │ window, tab views,       │              │ the core               │
   │ preload                  │   control    │  + remote bridge       │
   │        │                 │   socket     │  + web listener        │
   │   CoreClient ────────────┼──(local)─────┤                        │
   │  in-process │ socket     │              └────────────────────────┘
   │        ▼                 │
   │ the core (in-process)    │
   └──────────────────────────┘
```

| | Electron app | `jarvisd` |
|---|---|---|
| Has a window | yes | no |
| Owns the ptys and agent runs | yes, and they stop when the app quits | yes, and they keep going when the window closes |
| Runs the remote bridge and collaboration | yes, while the app is open | yes, with no window |
| Needs the window open for a paired phone or browser to reach it | yes | no |

## The one door: CoreClient

The window never reaches into the core directly. It holds a `CoreClient`, and there are two adapters behind it:

- **In-process.** The core is created in the app's own process, and a request reaches the handler table in the same tick. Nothing is translated.
- **Socket.** The app talks to a running `jarvisd` over a local control socket. Reads such as first-run state and host config come from a cache that the connect snapshot fills and the daemon's pushes keep current. If the connection drops, calls in flight are rejected and the client reconnects with backoff; every reconnect is a full resync.

A switchable client sits in front of both. Turning **Keep Jarvis running in the background** on or off moves every listener and the attached host from one core to the other without opening a new window.

The contract across that door is JSON only: plain objects, arrays, strings, finite numbers, booleans and null. Binary goes as base64. There are no class instances, maps or functions to leak across. Each stream is ordered, so a push the core makes while handling a request arrives before that request settles.

## What a host provides

The window supplies a small `DesktopHost` to the core: window focus, whether the screen is awake, favicon fetches, suspending idle tab views, OS notifications, opening the system browser and restart. With no host attached (a headless daemon) each of those answers safely ("not focused, not awake") or is logged, never lost silently.

Handlers that truly need a window, a dialog, a menu or a view stay in the host and never enter the core's table. That is a security property as well as a tidiness one: neither the remote bridge nor the control socket can reach them.

## Inside the daemon

`jarvisd` is the same code run under Node. Its start-up order matters:

1. **The control server starts first**, because holding its endpoint is the single-instance lock.
2. The core starts and is bound to the socket.
3. The remote bridge and web listener start.

Details of the control channel, because it is a trust boundary:

- **Where it listens.** A Unix socket in `~/.config/jarvis/run`, a directory with mode 0700 whose socket and secret files are 0600. On Windows it is a named pipe whose name is `jarvisd-` plus 16 random hex characters chosen at each start and written to `control.endpoint`, because the pipe namespace is machine-wide.
- **A mutual handshake.** The daemon writes a fresh secret at every start. Each side proves it knows the secret by signing the other side's fresh 32-byte nonce with HMAC-SHA256, using its own label (`jarvisd-server`, `jarvisd-client`), server first. The secret never crosses the wire, a recorded proof is useless on the next connection, and a squatter on the endpoint can neither harvest the secret nor pass the client's check. A client of a different build is told to restart.
- **A pid lock.** `run/jarvisd.pid` holds a pid and a random token and is created exclusively. A lock is stale when its pid is dead, is the caller's own, or is alive but nothing answers on the endpoint. Taking over a stale lock is serialised by a second exclusive file, so of any number of racing starters exactly one wins; the others exit (with code 3 when run by hand; under launchd or systemd they exit 0, so the service manager does not respawn them).
- **A login item.** Turning the setting on installs an OS login item: a LaunchAgent on macOS, a systemd user unit on Linux, a `Run` registry value on Windows. It is reinstalled if it names a different binary, for example after you move the app.

## Core versus platform packages

The package layout is the other half of the design, and the direction of every import is the point.

| Package | Role |
|---|---|
| `core` | Pure logic. No Node, no Electron, no filesystem. Testable without an operating system. |
| `platform` | Every side effect: processes, ptys, sqlite, git, HTTP, files, the WebRTC link. Always behind an injected dependency. |
| `wire` | The shared wire protocol and codecs. No Node, so the phone imports it too. |
| `remote` | The remote bridge's transport. Kept out of `platform` so "what in this app can listen?" has a one-directory answer. |
| `rendezvous` | The signalling relay. Imports only `wire`. |
| `partyline-host` | The embeddable rooms server, loopback only. |
| `desktop` | Electron: the main process, preload and renderer, composing the rest. |

One rule keeps three operating systems in one codebase: a function whose behaviour differs by OS takes the platform as a parameter, and only the process entry points read it from the system. See [Architecture](../develop/architecture.md#three-platforms) for the full table and what CI does and does not prove on Windows.

## Failure behaviour

- **The daemon dies.** On macOS and Linux the service manager restarts it. On Windows there is no manager, so it stays down until you open Jarvis or start it.
- **The socket drops.** The window rejects in-flight calls, shows its state, and resyncs completely on reconnect.
- **A second daemon is started.** It loses the lock race and exits.
- **A daemon of another build.** The client is told `restart-required` rather than speaking to it. The app then restarts it through the service manager, at most 3 times in 10 minutes, before giving up and saying so.

Next: how two people's installs come to trust each other, in [Identity and trust](identity-and-trust.md).
