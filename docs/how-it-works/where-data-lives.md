---
title: Where data lives
description: Every file and database Jarvis keeps on your machine, where it is on each operating system, and what is sensitive.
---

# Where data lives

This page lists what Jarvis stores on disk and where, so you can back it up, move it, inspect it or delete it. It is for anyone who wants to know exactly what is on their machine. Nothing here is stored on a Jarvis server, because there is none.

## One directory, on every OS

Jarvis keeps its state under one directory, `~/.config/jarvis`, on all three operating systems. It is *not* moved to `Library/Application Support` or `%APPDATA%`.

| OS | The directory |
|---|---|
| macOS | `~/.config/jarvis` |
| Linux | `~/.config/jarvis` |
| Windows | `%USERPROFILE%\.config\jarvis` |

Paths below are relative to it unless they start with `~` or say otherwise. "0600" and "0700" are Unix permission modes. On Windows, files rely on your user profile's access control instead, so those modes are not enforced there.

## Settings and sessions

| File | What it holds |
|---|---|
| `jarvis.yaml` | Your configuration. Saving rewrites it whole and keeps the previous version as `jarvis.yaml.bak-<timestamp>`. See [Configuration](../guide/configuration.md) |
| `sessions.db` | Session history (SQLite), plus the usage history used by the capacity charts |
| `sessions-scan.json` | The last scan of agent processes started outside Jarvis, shown until you refresh |
| `todos.db` | Todos (SQLite), including shared-todo state |
| `bookmarks.json` | Workspace bookmarks |
| `plan-comments.json` | Comments on plans |
| `reviews.json` | Pull-request review links |
| `api.json` | API tab data |
| `terminal-commands.log` | The command log, if enabled |
| `workflows/` | Workflows read for every project |
| `worktrees/` | Parallel-session git worktrees, when that mode is on |
| `brain/` | The directory the voice assistant runs in |
| `voices/` | Piper voice models |
| `favicons/`, `phone-avatars/` | Cached icons and avatars |
| `code-server/`, `dbgate/` | Sidecar state for the Editor and Database tabs |
| `zdotdir/`, `bash/`, `powershell/` | Shell integration files Jarvis installs |
| `agent-attach/` | Files attached to agent sessions |
| `workspace/` | Workspace state |
| `tls/` | A certificate you issue with `tailscale cert` through Settings |

## Collaboration

| Path | What it holds | Sensitivity |
|---|---|---|
| `collab/device-key.pem` | Your private device key | **Secret.** Mode 0600. Never leaves the machine |
| `collab/github-token.json` | The GitHub access token | **Secret.** Mode 0600. Sent only to GitHub |
| `collab.db` | Contacts, issued invites, chat messages, reactions, pins, scheduled messages, the outbox, receipts, call history, the activity log (30 days), cached followers and cards (24 hours), room member tokens, and relay data | Private. Beside `jarvis.yaml`, not inside `collab/` |
| `collab/audit.log` | One line per contact action (who, which channel, outcome), never content. Mode 0600, one rotation at 5 MiB | Private |
| `collab/cloudflare-relay.json` | Which Cloudflare relay you deployed, never the access key | Private |
| `chat-clips/` | Voice messages and video clips you recorded. Mode 0700, deleted after 7 days | Private |
| `partyline/rooms.db` | The rooms server's own database. Directory mode 0700 | Private |
| `~/Downloads/Jarvis/<login>/` | Files a contact sent you that you accepted. Created 0700 | Private |
| `jarvis-rooms.<team>.mcp.json` | A room member token, in the **agent's own config directory**. Mode 0600 | **Secret** |
| `partyline/room-guard.mjs`, `weights.json`, `log.jsonl`, `instructed/`, and `settings.json.bak-jarvis` | The guard hook Jarvis installs in each agent's config directory, its weights, its log, its per-session marks, and a backup of the settings file it edited | Private |
| `<project>/.jarvis/uploads` | Files attached to a pane | Private |
| Electron `userData/models` | The caption model | Private |

The Cloudflare access key is not on this list on purpose: it is held in memory for one setup or removal and is never written anywhere.

Signing out deletes the GitHub token but keeps the device key.

## Remote bridge

All in `remote/`, written atomically with mode 0600 and re-tightened on load:

| File | What it holds |
|---|---|
| `devices.json` | Paired devices |
| `owner.json` | The owner password's scrypt hash and salt, and each passkey's public credential |
| `sessions.json` | Refresh-token hashes, never the tokens |
| `audit.log`, `audit.log.1` | The audit trail; rotates once at 5 MiB |
| `cert.pem`, `key.pem` | The self-signed bridge certificate (when you have not configured your own) |
| `uploads/` | Files a paired device uploaded |

## Background daemon

| Path | What it holds |
|---|---|
| `run/` | The daemon's control endpoint. Mode 0700 on macOS and Linux |
| `run/jarvisd.sock` | The control socket (macOS, Linux). 0600 |
| `run/control.secret` | A fresh random secret at every start. 0600 |
| `run/control.endpoint` | Windows only: the random named-pipe name |
| `run/jarvisd.pid` | The single-instance lock |
| `logs/jarvisd.log` | The daemon's log, rotated to `.log.1` at 5 MiB, secrets masked. 0600 |

The login item that starts the daemon is outside this directory, and is per OS:

| OS | Where |
|---|---|
| macOS | `~/Library/LaunchAgents/dev.jarvis.daemon.plist` |
| Linux | `~/.config/systemd/user/jarvisd.service` |
| Windows | The `JarvisDaemon` value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` |

## Electron's own data

The Jarvis window is Electron, which keeps its browser profile (cookies and storage for the Personal browser and Workspace tabs, caches) and a few Jarvis folders such as `collab-avatars` and `debug-tabs` in Electron's standard per-user app-data directory for your OS. That location is chosen by Electron, not Jarvis.

## What leaves the machine

- **Never:** the device key, the owner password, refresh tokens, room member tokens, or file or message content to any server (the exceptions are the push preview, and the text of other people's captions, which goes to Claude when you turn translation on; GIF search text also goes to GIPHY if you use the picker).
- **To GitHub:** the public half of the device key, key lookups, and (only if you opt in) a public card gist.
- **To the relay:** signed connection setup messages only. See [Security model](security-model.md#what-the-relay-sees).
- **To other people you chat with:** the messages and files you send them, directly.
- **To Expo's push service:** notification text, if you enable phone push. With message previews and push details on, this can include the first 80 characters of a chat message.
- **To other optional services:** GIPHY if you use the GIF picker, Hugging Face for the caption model download, Claude for caption translation, Cloudflare during relay setup, and Tailscale if you use it.

## Moving to another machine

The identity is the device key plus your GitHub login. A mailbox is derived from the device key, and a newer connection with the same key takes it over, so two computers cannot both use the same key at once. To keep your contacts on a new machine, copy `collab/device-key.pem` across; a new machine makes a new key that contacts do not recognise. Choose how to move files yourself; Jarvis does not prescribe a method.

Next: [Security model](security-model.md).
