---
title: Voice
description: "Talk to Jarvis or to a session: hotkeys, what you can ask, spoken replies, dictation, languages and setup."
---

# Voice

Voice lets you run Jarvis by speaking, in Arabic or English. This page is for anyone using the microphone: it covers the hotkeys, where your words go, what you can ask for, how replies are spoken, dictation in the agent chat, the tools voice needs, and what to check when it does not work. Install the tools first: see [Installation](./installation.md).

<!-- shot: voice-conversation | Dashboard Conversation panel with a spoken request, Jarvis's reply, and the mic button listening -->

## How a voice turn works

1. You start recording. Jarvis records from your microphone with `ffmpeg`.
2. You stop. The recording is transcribed by a local whisper model (`whisper.cpp`).
3. The words go to one of two places (see below).
4. Jarvis's reply is shown in the Conversation panel and spoken aloud.

There is no hold-to-talk: one key starts, another stops and sends.

## Hotkeys

| Keys | What it does |
|---|---|
| ⌥Space (Alt+Space) | Start recording. |
| ⌥⇧Space (Alt+Shift+Space) | Stop and send. Pressing it with nothing recording does nothing. |

The microphone button in the Dashboard's Conversation box does the same pair: press once to start, again to stop. The panel says "Listening…" while recording and shows the keys when idle.

On Windows, if another app holds Alt+Space (PowerToys Run does by default), Jarvis says so at startup and uses **Ctrl+Shift+Space** to start and **Ctrl+Alt+Shift+Space** to stop. Every hint in the app then names those keys. On macOS a collision is rare: close the app holding the key or change its shortcut. On Linux under Wayland no app can register a global shortcut; the microphone button and the text box still work.

## Where your words go

- **To Jarvis** (the "brain"). This is the default. Jarvis resolves what you said against the projects and sessions that actually exist, so a spoken Arabic project name reaches the project keyed `acme`. The brain runs as the agent named by `brain.accountId`.
- **To one session.** While a session's terminal is open on the [Session route](./agents-and-sessions.md), the hotkey talks to that session: your words are typed into the agent, as if you had typed them. A badge in the corner says so. Leaving the route hands speech back to Jarvis.

## What you can ask Jarvis

- Start a session in a project, with a first instruction, optionally in its own worktree ("open acme in a separate worktree").
- Send text to a running session.
- Answer the prompt a session is waiting at, by option ("answer yes to acme").
- Stop a session.
- Show what a session changed, open one file's diff, or commit what is staged. If nothing is staged, Jarvis stages and commits tracked modified files, never untracked ones.
- Report each account's health and remaining capacity. It reads cached figures; it takes a fresh reading (a real API query per account) only if you explicitly ask for an up-to-date number.
- Create a room, invite a contact to it, post to a room, or report on rooms. Inviting a contact, and posting to a room a contact hosts, always ask first: Jarvis reads back what it will do, and acts only on a plain "yes" ("نعم") within a minute, or on the **Confirm** button under its answer. Anything else cancels. Jarvis does one such action at a time. See [Rooms](./rooms.md).

## Spoken replies

Replies are shown in the Conversation panel and spoken. On macOS, English uses Piper by default and Arabic always uses a macOS voice (`voice.arabicVoice`, default `Majed`). On Linux there is no `say`, so both languages go through Piper: English needs `voice.piperModel` and Arabic needs `voice.piperArabicModel`. If a voice or the Piper binary is missing, Jarvis falls back to macOS voices where it can, and otherwise shows the reply and says which key would fix it. The Voice section of Settings lists installed voices with a **play** button, and says when only compact (robotic) voices are present; Enhanced and Premium voices are separate downloads in System Settings → Accessibility → Spoken Content.

`voice.speakGreeting: false` shows the opening greeting without saying it. The greeting is a template with `{timeOfDay}`, `{ready}`, `{lastSession}` and `{uncommitted}`; see [Configuration](./configuration.md).

## Dictation in the agent chat

In the Terminal tab's [Chat view for an agent](./terminal.md#chat-view-for-an-agent), the microphone button after **+** (or ⌘⇧M, Ctrl+Shift+M) records and puts the words in the message box at the caret, for you to edit. It never sends by itself: Enter while recording means Done, Escape cancels. It records on the laptop only, stops by itself after 5 minutes, and shares the one microphone with the voice hotkey, so one waits for the other.

## Voice on the phone

Tap the mic, speak, tap again. The recording goes to the laptop, is transcribed by the same whisper model and answered by Jarvis, and the phone speaks the reply; the laptop stays silent for what you say or type from the phone. A recording is at most 120 seconds and 4 MiB, and the laptop deletes it once transcribed. A recording that could not be sent is kept until you tap Retry or Discard. See [Phone app](./phone-app.md).

## Settings that matter

| Key | What it is |
|---|---|
| `whisper.binaryPath`, `whisper.modelPath` | Voice input is off unless both point at files that exist. The default model is `large-v3-turbo`; `base` mis-transcribes Arabic project names badly enough to break routing. |
| `voice.engine` | `piper` (local neural) or `say` (macOS only). |
| `voice.piperBinary`, `voice.piperModel`, `voice.piperArabicModel` | Piper and one model per language. |
| `voice.englishVoice`, `voice.arabicVoice` | macOS voices. |
| `voice.speakGreeting`, `voice.greeting` | The opening line. |
| `brain.accountId`, `brain.cwd`, `brain.systemPrompt` | Which agent answers, and where it works. If you set `brain.accountId`, that agent must declare a `configDir`; unset, the brain uses your default Claude login with no capacity attribution. The brain needs Claude Code signed in, even if your agents are Codex or Copilot. |

All are in [Configuration](./configuration.md).

## Troubleshooting

- **Voice does nothing.** Both `whisper` paths must exist. On Linux you also need `ffmpeg` and a working PulseAudio or PipeWire server.
- **Alt+Space does nothing.** On Wayland, no global shortcut is possible; use the button. On Windows another app may hold it; see above.
- **Replies are shown but never spoken.** No voice is installed for that language. On Linux you also need a player (`pw-play`, `paplay` or `aplay`).
- **On Windows recording fails naming DirectShow.** Check that `ffmpeg` is on PATH, Settings → Privacy → Microphone is allowed, and a capture device is enabled.
- **On Windows Arabic is read in an English voice.** Add an Arabic voice in Settings → Time & language → Speech.

More in [Troubleshooting](./troubleshooting.md).
