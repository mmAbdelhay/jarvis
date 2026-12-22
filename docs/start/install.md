---
title: Install
description: Install Jarvis on macOS, Linux, Windows, Android or from source, then walk through the first-run welcome wizard.
---

# Install

This page takes you from nothing to a running Jarvis: which file to download for your operating system, what to do when the system objects, and what each step of the welcome wizard asks you. It is for someone setting up a fresh machine. For the full list of prerequisites and optional tools, see [Installation](../guide/installation.md).

Every build is on the [releases page](https://github.com/mmAbdelhay/jarvis/releases). Each release has a `SHA256SUMS` file listing the checksum of every download. To check one, run `shasum -a 256 -c SHA256SUMS` in the folder with the files (on Linux, `sha256sum -c SHA256SUMS`); it reports a failure for any file that does not match, and a "No such file" line for each file you did not download.

## What the release offers

At the time of writing the current release is 0.4.3. Its files are:

| File | For |
|---|---|
| `Jarvis-0.4.3-arm64.dmg` | macOS on Apple Silicon |
| `Jarvis-0.4.3.AppImage` | Linux, x64 |
| `jarvis-mobile-0.4.3.apk` | Android phone |
| `SHA256SUMS` | the checksum of each file above |

There is no Windows file in the 0.4.3 release. Windows is built and tested in CI on every change, but there is no Windows download, so Windows users run Jarvis from source: see [From source](#from-source).

You also need a coding-agent command-line tool installed, such as `claude`. Jarvis runs it; it does not bundle it, though the welcome wizard can install Claude Code or Codex for you. Until one is installed, Jarvis reports the agent it cannot find.

## macOS

1. Download `Jarvis-<version>-arm64.dmg`, open it, and drag Jarvis to **Applications**.
2. The build is for Apple Silicon only. An Intel Mac cannot run it.
3. The app is not signed by an identified developer, so macOS refuses the first launch. Right-click Jarvis in Applications and choose **Open**, then confirm.
4. If macOS shows only a warning with no Open button, open **System Settings → Privacy & Security** and press **Open Anyway**. The same thing from a terminal is `xattr -dr com.apple.quarantine /Applications/Jarvis.app`.

You only do this once. Nothing about the app differs because of it.

Run Jarvis from Applications, not from the mounted disk image or from Downloads. A copy there is read-only, and the app cannot update itself from it.

## Linux

1. Download `Jarvis-<version>.AppImage` (x64 only).
2. Make it executable and run it:

   ```bash
   chmod +x Jarvis-*.AppImage
   ./Jarvis-*.AppImage
   ```

3. On Ubuntu 22.04 and later, an AppImage needs `libfuse2` (`sudo apt install libfuse2` on 22.04, `libfuse2t64` on 24.04 and later). Without it, run `./Jarvis-*.AppImage --appimage-extract-and-run`.

An AppImage does not add a launcher entry or an icon. [Installation](../guide/installation.md#putting-jarvis-in-your-application-launcher) shows how. If it will not start, see [Troubleshooting](../guide/troubleshooting.md).

## Windows

Windows is CI-tested but the 0.4.3 release has no Windows download, so build it from source (below). On Windows:

- The Terminal tab runs PowerShell.
- The app's own chords are mostly Ctrl+Shift instead of ⌘, as on Linux; [Terminal](../guide/terminal.md) lists the exceptions. The talk shortcut is Alt+Space, or Ctrl+Shift+Space if another app (PowerToys Run, for example) already holds Alt+Space.
- The Editor tab is unavailable, because code-server has no Windows build. Every other tab works.

All of it is in [Installation: On Windows](../guide/installation.md#on-windows).

## Android

Jarvis has a companion phone app. It is optional.

1. Download `jarvis-mobile-<version>.apk` from the releases page onto the phone, open it, and allow the install. It is not on a store.
2. Pair it from the laptop in **Settings → Remote access**. [Your first 30 minutes](first-30-minutes.md#step-7-pair-the-phone) walks through it.

iOS has no prebuilt app. It is built from source with EAS; [`apps/mobile/README.md`](https://github.com/mmAbdelhay/jarvis/blob/master/apps/mobile/README.md) has the steps. The phone app does not update itself: install each new APK over the old one.

## From source

You need **Node 24 or newer** (Node 22 is not enough) and pnpm, which `corepack enable` provides at the pinned version. On Linux you also need a C++ toolchain and Python (`build-essential` and `python3` on Debian and Ubuntu), because node-pty is compiled there.

```bash
git clone https://github.com/mmAbdelhay/jarvis.git jarvis && cd jarvis
pnpm install
pnpm bootstrap
pnpm --filter @jarvis/desktop start
```

`pnpm bootstrap` is required, not optional. This workspace runs with install scripts disabled, so `pnpm install` leaves the Electron binary undownloaded and node-pty unbuilt. Re-run `pnpm bootstrap` after every `pnpm install`. The first `start` builds, which takes a minute or two.

To build an installable app for the platform you are on, run `pnpm --filter @jarvis/desktop package`. Each platform has to be packaged on itself.

The longer walk-through, with the optional tools, is [SETUP.md](../../SETUP.md).

## First run

On first launch Jarvis writes `~/.config/jarvis/jarvis.yaml` with one agent and an empty brain, and opens maximised. You do not write a config file first. (From a source checkout the same thing happens.)

## The welcome wizard

On a first run, a welcome wizard opens over the app. It takes about two minutes and everything in it can be changed later in Settings. **People** and **Phone** can be skipped on their own; the other steps have a sensible default and a **Continue** button.

![The first step of the welcome wizard, with its Get started button.](../media/shots/wizard-01-welcome.webp)

| Step | What it does |
|---|---|
| **Welcome** | A greeting. Press **Get started**. |
| **1 · Agents** | Lists the coding agents Jarvis found on this computer, with **Install** for a missing Claude Code or Codex (you still sign in to it yourself; a Codex installed here is not added to your config, so add it in **Settings → Agents**, see [Agents and sessions](../guide/agents-and-sessions.md#adding-another-agent)). |
| **2 · Voice** | Press ⌥Space anywhere to talk (Alt+Space on Linux and Windows), and ⌥⇧Space to stop. Speech stays on this computer: recognition and voices run locally. Allow the microphone if the system asks. Speech tools install in the background, and a sample voice plays once installed. |
| **3 · Projects** | Scans the usual folders for git projects and lists them. Tick the ones to add, or drop a folder, or choose one. Each gets its own agents, terminals and tabs. The button reads **Add N projects**. |
| **4 · Workspace** | Tools to open as tabs next to your agents (Editor, Database and so on). Tick what you want and **Install**. They install in the background while you carry on. Nothing installs until you press the button, and a command that needs root is shown to copy, never run. |
| **5 · People** | **Continue with GitHub** shows a code. Enter it on GitHub and approve. This is optional and can be done later in People. Jarvis asks for your public profile and one signing key. It does not set up a relay: you choose that afterwards in **Settings → Collaboration → How people reach you**, and people features do not work until you do. See [The relay](what-is-jarvis.md#the-relay). |
| **6 · Phone** | Turns on phone access. You choose an owner password of at least 12 characters, then a QR code appears for the phone to scan. Optional. |
| **Done** | Summarises what was set up. Anything still installing finishes in the background. Press **Open Jarvis**. |

If the pairing link points only at this computer (`localhost`), the Phone step says so, because a phone cannot reach it. Pick a network address in **Settings → Remote access**, under **reachable on**. See [Remote access](../guide/remote-access.md).

To run the wizard again, use **Settings → Show welcome again**. A screen listing every optional tool, with what each unlocks, is behind **Settings → Tools…**.

## Updating

Jarvis checks GitHub for a newer release once at startup and once a day. When there is one, a dot appears on the Settings icon and **Settings → General → Updates** offers **Install update**. Installing restarts Jarvis, which ends running terminals and the agents in them. See [Updates](../guide/updates.md) for where it can and cannot install itself.

## Next

[Your first 30 minutes](first-30-minutes.md).
