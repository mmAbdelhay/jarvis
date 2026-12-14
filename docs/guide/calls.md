---
title: Calls
description: Voice, video and screen-share calls with your contacts, on the laptop and on the phone.
---

# Calls

This page covers the Calls page, calling someone who is offline, and how voice, video and screen-share calls behave on the laptop and the phone. It is for anyone who has contacts in Jarvis; see [People and chat](./people-and-chat.md) first to sign in and add people.

## The Calls page

**People → Calls** (the left column has **Chats · Calls · Groups**) is where
calls live. On the left, type a name to call someone (voice or video), or use
the big **Call** button for the person picked. Below that are your call
devices: microphone (with a live level while testing), speaker and camera.
The call window uses them. **Test sound** plays a short tone on the speaker and
shows the microphone level for a few seconds; device names appear once Jarvis
may use the microphone. In the middle is your call history by day, with
**All · Missed · Incoming · Outgoing · Video**: who, in or out (missed in red),
voice or video, "declined", "screen shared", the time and how long you talked.
Hover a row for **Call back · Video · Message**. On the right, **Speed dial**
keeps people you call often (on this computer) one click away. A contact's
profile has **See all calls**, which opens this page with only their calls.
The phone's call screen lists the same recent calls with the same filters and
**Call back**.

## Calling someone who is offline

The call buttons stay pressable. Pressing one tells you the person is offline
and leaves them a missed call: it waits on your laptop and appears in their
Inbox and call history, with its time, when their Jarvis is back. **Notify me
when … is online** alerts you once when they come online (it is forgotten
after that, if you remove or block them, or when Jarvis restarts).

## During a call

The call window has more than mute, camera and screen share.

- **Reactions and raised hands.** The **Reactions** button sends one of six emoji (👍 ❤️ 😂 😮 👏 🎉), which float over your tile for a few seconds on everyone's screen. **Raise hand** shows a "Hand raised" badge on your tile until you lower it. Reactions are rate-limited (5 per 3 seconds). They travel on a data channel between the call's peers, never through the relay.
- **Live captions.** The **Captions** button opens a panel: **Show captions**, **I speak** (Auto-detect, Arabic (Egypt) or English) and **Translate to** (Off, or English, Arabic, French, Spanish, German, Turkish, Urdu, Hindi, Portuguese or Russian). Your own microphone is turned to text on this computer with Whisper, from a speech model you download once from the panel (it is stored on this computer and can be deleted there). Only text leaves your computer, only while the toggle is on, and only to the people in the call; audio is never stored. A translation of other people's final lines is made with your Claude access.
- **Background effects.** The **Background** button, with your camera on, offers None, Blur, one of five scenes (Office, Plants, Night, Wood, Dusk) or your own picture, with a preview before **Apply**. You are cut out of each frame on this computer and nothing about it touches the network; your picture stays on this computer.
- **Pop out and picture-in-picture.** The call can pop out into its own window, and back (the main window keeps a pill). A small always-on-top **picture-in-picture** window shows whoever is talking, your camera, the latest caption and mic, camera and hang-up buttons; double-click it to go back to the full call. It can open by itself when you leave Jarvis during a call.
- **Moving the call between your devices.** **Move to phone** and **Join here** move a call between your laptop and a paired phone, without it dropping. When the other person moves their call to another of their devices, your side builds the new connection first and cross-fades to it only once media flows, so you hear no gap. A screen share does not move.

The phone opens the same data channel, so it shows reactions, raised hands and captions too. Its own captions use Android's on-device recognizer.

## Voice, video and screen share

Voice, video and screen-share calls go directly between devices (WebRTC); the
daemons only pass the setup messages, each signed by the device key. Because
media is peer-to-peer, the contacts you call learn your IP addresses.

- **Desktop**: call an active contact from their People thread. An incoming call
  shows a toast (it keeps the Editor's native view out of the way so you see it); answering opens the call window, which can be minimised to the pill. A call
  rings every device you are signed in on; the first to answer takes it. Up to
  4 people per call; video drops to 360p once the call has 3 or more people.
  Only your own active contacts are shown in a ring or the participant list,
  and you connect only to them; removing or blocking a contact mid-call drops
  them from it. A call answered on another device of yours shows in the top-bar
  pill as "On another device · Hang up" (it does not hide the Editor); the "Call
  ended" notice and call errors while the window is minimised also show briefly
  in that pill.
- **Sound and voice on the desktop**: an incoming call rings (a soft looping
  tone, silent under Do Not Disturb) until you answer or decline, or it times
  out; an outgoing call plays a ringback until someone answers; a short tone
  plays when a call you are in ends, from either side. A voice call sends your
  microphone from the start; the camera never has to be turned on. The meter
  beside the mic button shows your live level (it stays still while muted), and
  whoever is speaking gets a ring around their tile. Going to another route
  during a call minimises the window to the top-bar pill, which shows your mic
  and camera state, your level and a ring on whoever is speaking.
- **Permissions on the desktop**: on macOS, Jarvis asks for the microphone (and
  the camera for video) the first time you answer or place a call. If it was
  refused, allow Jarvis in System Settings → Privacy & Security → Microphone /
  Camera. Sharing your screen needs System Settings → Privacy & Security →
  Screen Recording; macOS applies it only after Jarvis restarts. On Linux under
  Wayland, screen sharing goes through the system's sharing dialog
  (xdg-desktop-portal with PipeWire must be installed).
- **Photos**: contacts show their GitHub photo wherever their avatar appears
  (People, chat, profile, the top bar, calls, the Inbox). Jarvis fetches it
  itself from avatars.githubusercontent.com and keeps a copy under its data
  folder; without one it shows their initials. On a network whose proxy
  blocks the page (a block page instead of the picture), Jarvis retries once
  on a direct connection and never keeps a block page as a photo. A photo that
  failed is asked for again after ten minutes (the wait doubles on each failure,
  up to an hour), and the window re-checks when you come back to it. A photo that cannot load is logged once, with the reason.
- **Phone**: the **Calls** segment of the **People** tab (or **Collaboration → Calls**) lists incoming calls, your active
  contacts and recent history. The phone calls one person at a time, voice
  first; turn the camera on during the call. Leaving the screen or sending the
  app to the background hangs up — except while you share your screen, when
  the call keeps running in the background and keeps receiving call events.
  The phone's idle lock is paused while the daemon keeps confirming the call
  (for at most 3 hours); back from the background, the lock waits for the
  re-sync, and a call that ended meanwhile no longer counts. A phone that locks
  hangs up first, so the daemon hears it.
- **A call on another device** (or left behind by a crash) shows as "In a call
  on another device" with a **Hang up** button. The device holding a call
  checks in with the daemon every 10 s; after 30 s without a check-in the
  daemon ends the call. A phone sharing its screen in the background (where
  Android pauses its timers) counts as checked in while its bridge stays
  connected and signed in (a locked bridge does not count), for up to 2
  hours. A phone whose bridge drops gets 10 s to reconnect before it drops
  the call's media; when it is back (or returns to the foreground) it re-syncs
  and asks the daemon to re-send any peer connection it missed. A desktop that loses its daemon drops the media at once.
- **Do not disturb** (the avatar-menu status, or Settings → Collaboration, on the desktop; the switch on
  the phone's Calls screen) declines every ring as "unavailable".
- Screen share works on the desktop and on Android. On iOS it needs the
  ReplayKit broadcast extension, which is off by default (`collab.iosScreenShare`):
  build with `JARVIS_IOS_SCREEN_SHARE=1`. That adds the extension target
  `JarvisScreenShare` (`dev.jarvis.mobile.JarvisScreenShare`) and the app group
  `group.dev.jarvis.mobile`, which must both be allowed on the Apple developer
  account. **Share screen** then opens the system broadcast sheet; pick Jarvis.
  The flag also adds the `audio` background mode, so the call's audio keeps
  Jarvis running while you share from another app. On Android, sharing runs
  react-native-webrtc's media-projection foreground service (an ongoing
  notification; `plugins/android-screen-share.cjs` turns it on and adds the
  `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PROJECTION` and
  `POST_NOTIFICATIONS` permissions). One person shares at a time; the daemon
  of the person who started the call decides who. If that daemon can't be
  reached, sharing fails with "Couldn't reach the call host to start sharing".
- `react-native-webrtc` is native code: the phone needs a new development
  build or EAS build before calls work; Expo Go cannot run it. It is pinned to
  124.0.8; moving to 155.x (a new major) needs a native build test first.
