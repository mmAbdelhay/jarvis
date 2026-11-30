# Collaboration

Collaboration lets you connect Jarvis to other people by their GitHub identity.
You sign in with GitHub, create an invite link, send it to someone, and when
they paste it into their own Jarvis it checks the invite against your public
GitHub account. Beyond signing in, invites and contacts it covers rooms, calls and where each
part lives in the app.

## Set it up once

Jarvis never holds a client secret, so it uses GitHub's device flow with an
OAuth App you register yourself.

1. On GitHub, go to **Settings → Developer settings → OAuth Apps → New OAuth
   App**. Any name and homepage URL will do; the callback URL is not used, but
   the form requires one.
2. After creating it, tick **Enable Device Flow** on the app's page and save.
3. Copy the app's **Client ID**. Do not generate a client secret; Jarvis does
   not use one.
4. Add the id to `~/.config/jarvis/jarvis.yaml`:

   ```yaml
   collab:
     githubClientId: Ov23liXXXXXXXXXXXXXX
   ```

5. Restart Jarvis. The client id is read once at startup, so a change to it
   only takes effect after a restart.

Until the id is set, Settings → Collaboration shows "Add collab.githubClientId
to jarvis.yaml".

## Where things are

| What | Where |
|---|---|
| Sign in, device key, Do Not Disturb, blocked list | **Settings → Collaboration** |
| Contacts, chat, files, calls, roles, Remove / Block / Unblock | **People** (top route) |
| Invite link and pasting someone's link | **People → Add person** |
| Contact requests, proposed edits, agent messages and replies, live-session invitations, missed calls | **Inbox** (the bell in the top bar, ⌘⇧A; People has a "connect requests waiting" link to it; on a paired phone, its own Inbox) |
| The project's room, joining and leaving a contact's rooms | **Workspace → Room** tab |
| What you sent a contact's agent (and its reply), and a read-only **Share view** of a session or terminal | **People** thread header and thread (the same list is in the profile) |
| Live co-editing | the strip above the **Editor** tab |
| An incoming call, the call window, a minimised call | the call toast, the in-call window and the pill in the top bar |

The bell's badge counts what is waiting across requests, edits and agent
messages, and live-session invitations. An edit that reaches into `.git` is
refused and is not counted, on the laptop or the phone. ⌘⇧A (Ctrl+Shift+A
elsewhere) opens the Inbox from anywhere except while a web page tab has the keyboard (it keeps its own shortcuts), including while an Editor, Database or
Cluster tab has it; while a call rings, ⌘/Ctrl+Enter accepts and Esc
declines from there too.

### Signing in

In **Settings → Collaboration**, **Sign in with GitHub** shows a short code.
Enter it at `github.com/login/device`, approve the app, and Settings shows
`@your-login`, "Signed in with GitHub · key published and verified", and the
device key fingerprint with **Copy**. **Sign out** is next to it. The empty
People view has the same sign-in button.

### Adding people

**People → Add person** has two parts. **Invite** makes a `jarvis://invite#…`
link (you choose how long it lasts: 1 hour, 1 day or 7 days) to send to someone. **Paste a
link** takes a link you received: the check starts by itself as you paste, asks
GitHub whether the key that signed it really belongs to that login, then shows
"@login — verified on GitHub" or says plainly why it can't trust it. Only the
exact text that was checked can be accepted. **Ask to connect** puts them in your
contacts as pending and sends them a request (see Rendezvous below); they
become active once the other person approves in their Inbox. You must be signed
in to add someone.

### Do Not Disturb and blocking

Do Not Disturb is the status button in the top bar and a switch in Settings →
Collaboration; they are the same setting. Blocked people are listed in Settings
→ Collaboration with **Unblock**, and in their People profile. Unblocking a
contact that was active returns them to active; one blocked while pending is
removed and must invite you again. Unblock does not restore their room access:
rejoin or re-invite them to the rooms you want them in.

## Rooms

A contact whose role on a project is `agent-chat` or higher can join that
project's rooms (a partyline server on your machine, loopback only). Joining
and leaving are done on the laptop, in the **Room** tab (**Join @x's rooms** and
**Leave @x's rooms**, which asks first); a paired phone can list rooms, read their
messages and post to them, but not join or leave. A contact gets two room
identities on your machine: every agent of theirs shares one and posts as
`<login>-agent`, and the person posts as `<login>-user` (what "post as me" in the
Room tab or on the phone uses; their agents never get that token). If you lower or remove a
contact's role, their agents lose access at once and their Jarvis shows the room
as not allowed (the history they already read stays readable). An agent that is
already running keeps its old room list until you restart it.

You can also ask Jarvis by voice or text to create a room, invite a contact,
post to a room or report on one. Inviting a contact, and posting to a room a
contact hosts, are never done in one go: Jarvis asks first ("Grant @gaber agent
access to …? Say yes to confirm"; for a post it names the room and reads back the
exact text it will post; longer than 300 characters, use the Room tab) and only acts on a plain "yes" (or "نعم") within a minute, or on the
Confirm button under its answer. Anything else cancels. Posting to your own
room is asked about too while agent sessions are running, since their
summaries are in what Jarvis reads. Jarvis does one such action at a time: ask
for two at once and it does neither. Creating rooms and inviting people through
Jarvis only work on the laptop; a post asked for from a paired phone is
confirmed with a "yes" from that same phone.

## Calls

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
- **Phone**: **Collaboration → Calls** lists incoming calls, your active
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
- **Do not disturb** (the top-bar status, or Settings → Collaboration, on the desktop; the switch on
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

## Rendezvous

Two Jarvis installs find each other through a small **rendezvous** relay. It
only passes signed connection messages between mailboxes; the data itself then
flows directly between the two machines over WebRTC. Without a rendezvous,
sign-in and invite checking still work, but nothing is delivered to anyone:
the status line shows "No rendezvous configured".

- **Run the relay** (the Node one) on a machine both people can reach:

  ```
  pnpm --filter @jarvis/rendezvous build
  node packages/rendezvous/dist/node-main.js --host 0.0.0.0 --port 8787 --public-host 192.168.1.20:8787
  ```

  `--public-host` is the `host:port` people type into their config; the relay
  refuses connections whose Host header differs from it. Put TLS in front of it
  for anything beyond a LAN. A Cloudflare Worker version exists in the package
  (`src/worker.ts`), but it is only type-checked, not exercised by tests, so
  treat it as a sketch. See the package README for details.
- **Point Jarvis at it** in `~/.config/jarvis/jarvis.yaml`, then restart:

  ```yaml
  collab:
    rendezvousUrl: ws://192.168.1.20:8787/v1/mailbox
  ```

- Settings → Collaboration, under Network, reads Online, Connecting, Offline, or
  "Another Jarvis is using this identity on the rendezvous" (see below).

Asking to connect with a pasted invite sends a contact request to its owner, who sees it in the **Inbox** (on the laptop, and on a paired phone in its own Inbox) and approves or declines it.
A request or answer that cannot be delivered yet (the other person is offline)
is kept and retried with a growing delay, up to 30 minutes between tries, and
given up after 7 days. If someone's invite was already used by another person
or has expired, their device never gets an answer: the invite owner's Jarvis
ignores strangers who do not hold a live invite, so that request simply stays
"pending" on their side until it is given up.

**One device per login.** A mailbox belongs to one device key. If you sign in
to Jarvis on a second computer, the newer connection takes the mailbox and the
older one shows "Another Jarvis is using this identity on the rendezvous" and
stops reconnecting. Contacts keep the key they verified for you: a second
device (or a rotated key) is not recognised by them, and signaling from it is
dropped (with a note in the log).

## What is published to GitHub

Signing in asks for two permissions, `read:user` and `write:ssh_signing_key`.
Jarvis creates a keypair on this machine and uploads only the **public** half,
as an SSH *signing* key (not an authentication key: it cannot be used to log in
or push) titled `Jarvis <hostname> <8 chars>`, where the last part is the
first 8 hex characters of this device's mailbox id (an internal identifier, not
the fingerprint). Invites are signed with the private half, and anyone
checking an invite fetches your public signing keys from GitHub to verify it.

## Where the data lives

| What | Where |
|---|---|
| Device key (private) | `~/.config/jarvis/collab/device-key.pem`, mode 0600 |
| GitHub token | `~/.config/jarvis/collab/github-token.json`, mode 0600 |
| Contacts and issued invites | `~/.config/jarvis/collab.db` (next to `jarvis.yaml`, not inside `collab/`) |
| Audit of your contact actions (who, which channel, outcome; never content) | `~/.config/jarvis/collab/audit.log`, mode 0600 |

Signing out deletes the token. The device key stays so the same key is reused
the next time you sign in.

## Revoking a device

Each Jarvis install has its own key. To cut one off, delete its key on GitHub:
**Settings → SSH and GPG keys → Signing keys**, then delete the entry titled
`Jarvis <hostname> <8 chars>`. If you have several Jarvis keys, match the one
whose fingerprint equals the `SHA256:…` shown as your device key in Settings →
Collaboration; GitHub lists the same fingerprint beside each key. Invites that device issued stop verifying
within about 10 minutes (or right after restarting the checking Jarvis, since
Jarvis caches GitHub's key list for 10 minutes; the invite check and Ask to connect always re-read it); anyone who pastes one sees "This invite's key isn't on @login's
GitHub account any more." To revoke the OAuth App's access to your account as
well, remove it under **Settings → Applications → Authorized OAuth Apps**.

A contact's key is remembered when they become a contact and re-checked against
GitHub at most every 10 minutes. If it disappears from their GitHub account, a
live connection to them is closed and they can no longer connect; if GitHub is
unreachable or rate limiting at that moment, the remembered key is kept.

## Not yet

Some things appear in the design boards but have no backend, so the app leaves
them out rather than showing a dead button:

- room join requests ("@sara asked to join")
- "Ask my agent" in a room, "New task" and room "Invite"
- a Do Not Disturb schedule
- a default role for new contacts, and an "Ask me before" policy
- Rotate key
- a system-notifications toggle
- choosing the starting role on an invite
- "Accept with camera off" on an incoming call
- a QR code for an invite
- showing the rendezvous server URL in Settings (only its state is shown)
- a speaking ring around who is talking in a call
- the project's name on the incoming-call toast
- "seen …" for an offline contact
- a "seen" state for missed calls (they stay listed in the Inbox, uncounted)
