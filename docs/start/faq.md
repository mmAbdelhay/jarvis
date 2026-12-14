---
title: FAQ
description: Short answers to the questions people ask first about cost, agents, privacy, offline use, the phone, Windows, updates, data and uninstalling.
---

# FAQ

Short answers to the questions people ask before and just after installing Jarvis, each with a link to the page that has the detail. It is for anyone evaluating or starting with Jarvis. If you are new, read [What is Jarvis](what-is-jarvis.md) first.

## What does Jarvis cost?

Jarvis is free and open source under the MIT licence. What costs money is the agents it runs: each coding agent uses your own subscription or API account with its provider. Jarvis adds no charge on top. The brain, which answers when you talk to it, is also an agent session on one of your accounts, so its turns count against that account. Jarvis reads each account's remaining capacity without making a billed query, unless you ask for a fresh reading, which is a real API query per account. See [Dashboard](../guide/dashboard.md).

## Which agents does it support?

Jarvis runs any command-line coding agent you list under **Settings → Agents**, with the command as you would type it. Claude Code, Codex and Copilot are the ones it reads capacity for. Transcripts of sessions you started in an ordinary terminal are imported for Claude Code and Copilot. You can configure several accounts of the same agent and route each project to one. See [Agents and sessions](../guide/agents-and-sessions.md) and [Configuration](../guide/configuration.md).

## Does Jarvis install the agents?

The welcome wizard can install Claude Code or Codex for you; you still sign in to it yourself, and a Codex installed there must be added in **Settings → Agents** (see [Adding another agent](../guide/agents-and-sessions.md#adding-another-agent)). For any other agent, install it yourself. Jarvis shows the agent it cannot find until you do. Jarvis can install the optional tools around the agents (voice, Editor, Database and so on), and only when you press the button. See [Install](install.md).

## Is there a server? Do I need an account?

No Jarvis server and no Jarvis account. Jarvis is built for one person on one machine, and everything except collaboration works with nothing but the app. Collaboration needs a GitHub account, plus a **relay** that you choose in **Settings → Collaboration** (there is no default): a free Cloudflare account that Jarvis deploys a small relay into (recommended), Tailscale, or one your team runs. The relay only passes signed setup messages. After that, messages, files and calls go directly between the two machines. A separate TURN relay carries them only when no direct path works. Each person sets up their own relay. See [The relay](what-is-jarvis.md#the-relay) and [People and chat](../guide/people-and-chat.md#how-people-reach-you).

## What leaves my machine?

Your code, terminals and transcripts stay on the machine. These do leave it:

- **A daily update check.** Jarvis asks GitHub's public releases API for the latest release, with no token and nothing about your machine, projects or sessions. See [Updates](../guide/updates.md).
- **Whatever your agent sends to its provider.** That is the agent's own behaviour, not Jarvis's.
- **Collaboration traffic**, if you use it: signed connection messages through the relay, then direct peer-to-peer data. Jarvis publishes a small card to a GitHub gist only if you allow it.
- **Push notifications to your phone**, which are off by default, and carry no terminal output, commands or paths.
- **GIFs**, if you use the picker: GIPHY sees your IP address and searches.

Speech recognition and voices run locally. See [SECURITY.md](../../SECURITY.md) for the full model.

## Can I use it offline?

Mostly. The terminals, the Workspace tabs for local tools, Changes, Todos, and voice (which runs locally) work without a network. An agent needs its provider, so it needs the network. The update check fails quietly and changes nothing. A chat message to someone who is offline waits on your laptop and is delivered when they come back.

## Does it work in Arabic?

Yes. Jarvis speaks and understands Arabic and English, and the phone app is in both. Use the `large-v3-turbo` Whisper model, because the smaller `base` model mis-transcribes Arabic project names badly enough to send an instruction to the wrong agent. See [Voice](../guide/voice.md).

## How do I use it by voice?

Press ⌥Space (Alt+Space on Linux and Windows) and talk. Press ⌥⇧Space to stop and send. It needs Whisper, ffmpeg and a model, which the welcome wizard installs. See [Voice](../guide/voice.md).

## Does it work on Windows?

Yes, and it is tested in CI on every change. There is no Windows download. The Terminal tab runs PowerShell, the chords are mostly Ctrl+Shift (see [Terminal](../guide/terminal.md) for the exceptions), and the Editor tab is unavailable because code-server has no Windows build. Windows users run it from source. See [Install](install.md#windows) and [Installation: On Windows](../guide/installation.md#on-windows).

## Does it work on an Intel Mac?

No. The macOS build is Apple Silicon only. You can run it from source. See [Install](install.md#macos).

## macOS says the app can't be checked for malware. Is that normal?

Yes. The build is not signed by an identified developer. Right-click the app and choose **Open**, or use **System Settings → Privacy & Security → Open Anyway**. You do this once. See [Install](install.md#macos).

## Is there an iPhone app?

Not as a download. The Android app is an APK on the releases page. For iOS you build the same app from source with EAS. See [Phone app](../guide/phone-app.md).

## Do I need Tailscale for the phone?

No. The phone can pair over your local Wi-Fi. Tailscale adds reach from anywhere, and the phone's Editor, Database and Cluster tabs need a real certificate from Tailscale to open at all. Phone access is off by default, and every device signs in with an owner password. See [Remote access](../guide/remote-access.md).

## Do my agents keep running when I quit Jarvis?

Only if you turn on **Settings → General → Keep Jarvis running in the background**. Then they live in a background process, `jarvisd`, and survive quitting the window. Without it, quitting ends them. See [Background daemon](../guide/background-daemon.md).

## How do I update, and what does it interrupt?

**Settings → General → Updates** shows the version and an **Install update** button. The download is checked against `SHA256SUMS` and refused if it does not match. Installing restarts Jarvis, which ends running terminals and the agents in them, so update when no agent is busy. Your tabs come back afterwards and Claude sessions resume. On Windows and when run from source it does not install itself, and the phone app updates by installing the new APK. See [Updates](../guide/updates.md).

## Where does Jarvis keep my data?

In `~/.config/jarvis/`. That holds `jarvis.yaml` (every setting), the session history, chat and contacts (`collab.db`), your device key, and the phone-access files. Your projects stay where they are. See [Where data lives](../how-it-works/where-data-lives.md) and [Configuration](../guide/configuration.md).

## How do I back up or move my setup?

Copy `jarvis.yaml`. It holds your agents, projects and settings, and a save keeps the previous version beside it as `jarvis.yaml.bak-<timestamp>`. Moving the rest of `~/.config/jarvis/` carries your history and contacts, but private keys there belong to that machine's identity, so think before copying them to another one. See [Configuration](../guide/configuration.md).

## How do I uninstall it?

1. If you turned on the background daemon, turn it off first in **Settings → General** so Jarvis removes its service registration.
2. Delete the app: Jarvis from Applications on macOS, the AppImage on Linux, the folder on Windows.
3. To remove your data as well, delete `~/.config/jarvis/`. Nothing else of yours is touched.

## Jarvis said "failed to start". What now?

A syntax error in `~/.config/jarvis/jarvis.yaml` is the usual cause, and the dialog quotes the line. Fix the line and start again. See [Troubleshooting](../guide/troubleshooting.md).

## Can I run the welcome wizard again?

Yes: **Settings → Show welcome again**. See [Install](install.md#the-welcome-wizard).

## What does my colleague need to connect with me?

A GitHub account, Jarvis, and a relay of their own (see above). You send them an invite link, or connect through GitHub if they follow you. You approve each person, and both of you should be on the same Jarvis version. See [People and chat](../guide/people-and-chat.md).

## Is it safe to turn on phone access?

It is off by default. With it on, a device must be paired with an on-screen confirmation naming it, and then sign in with your owner password before it can see anything. You can revoke a device at any time. See [Remote access](../guide/remote-access.md#owner-login) and [SECURITY.md](../../SECURITY.md).

## Next

[Your first 30 minutes](first-30-minutes.md).
