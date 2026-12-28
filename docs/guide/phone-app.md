---
title: Phone app
description: "Install the Jarvis phone app, pair it with your laptop, and use its screens, offline todos, notifications and wide layout."
---

# Phone app

The Jarvis phone app is a companion to the desktop: once paired, it shows your laptop's projects, system metrics and sessions, lets you type into an agent's terminal, talk to Jarvis, review changes, read your todos and chat with your contacts. This page is for anyone setting up or using the app. It is the user guide; the security details (certificates, owner login, audit log) are in [Remote access](./remote-access.md), and notification setup is in [Phone notifications](./phone-notifications.md).

<!-- shot: phone-dashboard | Phone app Dashboard: capacity, active sessions, project shortcuts, bottom tab bar with the Talk button in the middle -->

## Install

- **Android**: download `jarvis-mobile-<version>.apk` from the [releases page](https://github.com/mmAbdelhay/jarvis/releases), open it on the phone and allow the install. It is not on a store.
- **iOS**: there is no prebuilt binary. Build it from source with EAS; `apps/mobile/README.md` has the walkthrough.
- **A browser**: the same app runs in a browser on another computer, served by the laptop. See [Remote access](./remote-access.md#the-browser-client).

## Pair it

Pairing needs the laptop's remote bridge turned on. It is off by default.

1. On the laptop, open **Settings → Remote access**, turn the bridge on and set an owner password of at least 12 characters (the bridge will not start without one). Pairing and the owner password are only set on the laptop.
2. Open a pairing window. The laptop shows a QR code, the link text, and the last 4 hex characters of its certificate's fingerprint.
3. On the phone, scan the QR code, paste the link, or open the `jarvis://pair…` link. The phone shows a confirmation with the host, the port and the same fingerprint tail. Check they match, then approve.
4. Approve the laptop's own confirmation dialog, which names the requesting device.
5. The phone shows an unlock screen. Enter the owner password.

Pairing by QR code or link is one machine per link: a link never replaces the pairing the phone already holds for that machine until you remove it. A phone holds up to 16 machines. It adds more by name with the owner password, or from the switcher's **Add**, and switches between them from the Home connection pill, the sidebar or the unlock screen; see [Remote access](./remote-access.md#your-machines-on-tailscale). If the laptop's certificate changes, the phone keeps retrying and shows a banner with **Pair again**. Which network path to use (Tailscale with a certificate, or bare LAN) is explained in [Remote access](./remote-access.md#three-paths-to-a-pairing).

### Signing in and the lock

After pairing, enter the owner password once. If the phone has a screen lock, the app keeps its sign-in in secure storage and asks for Face ID, fingerprint or your passcode on later unlocks; the password field is always there as a fallback. The app locks itself after 15 minutes without touches; choose 5, 15, 30 or 60 minutes in **Settings → Security**, which also has **Log out**.

## The screens

The bottom bar has five tabs, with the Talk button in the middle: **Dashboard**, **People**, **Voice**, **Sessions**, **Workspace**. History, Changes, Todos and Settings are reached from these.

| Screen | What it does |
|---|---|
| **Dashboard** | Needs-you count, capacity of each account, active sessions, system metrics and the project shortcuts. **New terminal** and **New session** start one on the laptop. |
| **Sessions** | Every session, including finished ones. Pull to refresh re-scans for agents running outside Jarvis (read-only). Tap one for its terminal. |
| **Session / terminal** | The real terminal, with a key bar (Esc, Tab, Shift-Tab, Ctrl, Alt, arrows, Enter). Ctrl and Alt stay lit for the next key. Typed text is never sent with Enter automatically. Nothing typed while disconnected is sent later. The Chat view, plan strip, **Previous command** / **Next command**, search and an arrow pad are there too. A waiting question shows as a card with buttons. |
| **Voice** | Tap the mic, speak, tap again. See [Voice](./voice.md#voice-on-the-phone). |
| **Workspace** | The laptop's open tabs by project. You can close or rename a tab, attach to a Terminal tab's pane, open Docker and the API client, and open Editor, Database and Cluster when the pairing supports them. Changes lives here. |
| **Changes** | Stage, unstage, commit, switch branch, Pull, Push and Pull request. See [Changes](./changes.md). |
| **History** | Every session and its read-only transcript. |
| **Reviews** | The pull requests the laptop watches, grouped by what needs you. Open it from the Dashboard or a PR notification; a card opens the PR's comments. You can deliver, reply, resolve, link a tab, approve or request changes. See [Reviews](./reviews.md#on-the-phone). |
| **People** | Chats, calls, threads, groups, the Inbox and Activity, rooms. See [People and chat](./people-and-chat.md). |
| **Todos** | See below. |
| **Settings** | See below. |

Editor, Database and Cluster open in an in-app WebView only when the laptop has a named certificate (for example from `tailscale cert`) and `remote.sidecarProxy` on; on a pinned LAN pairing those rows are disabled with a hint.

### Todos and offline

Todos are described in [Todos](./todos.md). On the phone they work offline: changes queue and sync when the laptop is back, and from the lock screen **Open offline todos** opens only the Todos screens after the phone's own unlock.

### Settings

Settings are in two scopes, **This device** and **The laptop**. Sections: General (language, time format, chat text size, sound for chat messages, worktree option), Voice (Speak replies), Notifications, Paired computer (address, certificate tail, device ID, **Unpair this device**), the laptop's own settings (saved with **Save to the laptop**; pairing a new device and changing the owner password stay on the laptop), Connection (**Reconnect**), Security (lock timeout, **Log out**), Updates and Remote access (the paired devices). Changing the language asks you to restart the app, because right-to-left layout is applied at startup. **Unpair this device** only removes the phone's own pairing; remove it on the laptop (Settings → Remote access) to revoke it fully.

## Notifications

Turn them on in **Settings → Notifications**, and on the laptop in Settings → Remote access → push notifications. Without a Firebase build (the release APK has none; Firebase is the service closed-app push needs), the phone shows notifications while the app is open or connected in the background (new messages, incoming calls with **Accept** and **Decline**, missed calls, requests). **Stay connected in the background** (on by default on Android) keeps a quiet "Jarvis is connected" notification so that works when you leave the app. A notification states only what kind of thing happened; it never carries terminal output. Full detail, including battery settings and closed-app push: [Phone notifications](./phone-notifications.md).

## Wide layout

On a tablet or a wide browser window the app switches to a desktop-style layout; it changes only how the app is drawn, not what it can reach. It applies when the shorter side is at least 600 points and the width at least 744; a landscape phone stays on the phone layout. It switches live on resize or rotation, keeping the same session or terminal open.

- A left sidebar replaces the bottom tabs: 240 points wide, with a text item for each section, a badge for what is waiting, a **Capacity** card (on every section but Home) and Settings at the bottom. It shrinks to a 64-point icon rail under 900 points wide, and always while you are in Workspace.
- **Dashboard**: System, Sessions and Projects panels side by side (three columns from 1100 points).
- **Sessions**: the list on one side and the session on the other.
- **Workspace**: the tab strip with a terminal, Changes, Docker or the API client inline. Wide enough, a Files aside and a Plan dock appear.
- **Settings**: a section list beside the settings.
- In Arabic, the layout mirrors.

A known limitation: in the native iPad app a hardware keyboard cannot type into the terminal; use the key bar. In a browser it can.

## Limits

- Recordings sent for voice are at most 120 seconds and 4 MiB.
- File and image attachments in chat are up to 25 MiB.
- The phone calls one person at a time, voice first.
- A paired phone can run commands on the laptop as you; treat it like a second person with your terminal.

## Troubleshooting

- **"Update the Jarvis app."** App and laptop versions must both be current; update both.
- **The phone shows a certificate mismatch banner.** The laptop's certificate changed. Press **Pair again**.
- **Cannot connect.** Check the bridge is on and a pairing exists; see [Remote access](./remote-access.md) and [Troubleshooting](./troubleshooting.md).
- **Notifications are late.** Allow Jarvis unrestricted battery use and keep Stay connected on.
- **It asks for the password every time.** A phone with no screen lock keeps nothing; set one up.
