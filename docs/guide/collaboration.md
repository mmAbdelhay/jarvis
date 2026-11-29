# Collaboration

Collaboration lets you connect Jarvis to other people by their GitHub identity.
You sign in with GitHub, create an invite link, send it to someone, and when
they paste it into their own Jarvis it checks the invite against your public
GitHub account. This page covers the identity and invite part: signing in,
invites and contacts. It does not share any project, session or file.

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

## Using it

In **Settings → Collaboration**:

- **Sign in with GitHub** shows a short code. Enter it at
  `github.com/login/device`, approve the app, and Jarvis shows `@your-login`
  with your key fingerprint once the key is published.
- **Create invite link** makes a `jarvis://invite#…` link that expires in 7
  days. Send it to the person you want to connect with.
- **Add someone**: paste a link you received and press **Check**. Jarvis asks
  GitHub whether the key that signed the invite really belongs to that login,
  and shows "@login — verified on GitHub ✓" or says plainly why it can't
  trust it. **Add** puts them in your contacts as pending and sends them a
  request (see Rendezvous below); they become active once the other person
  approves. You must be signed in to add someone.
- **Contacts** lists everyone, with **Remove** and **Block**.

## Rooms

A contact whose role on a project is `agent-chat` or higher can join that
project's rooms (a partyline server on your machine, loopback only). Joining
and leaving are done on the laptop; a paired phone can list rooms, read their
messages and post to them, but not join or leave. A contact gets two room
identities on your machine: every agent of theirs shares one and posts as
`<login>-agent`, and the person posts as `<login>-user` (what "post as me" in the
Rooms panel or on the phone uses; their agents never get that token). If you lower or remove a
contact's role, their agents lose access at once and their Jarvis shows the room
as not allowed (the history they already read stays readable). An agent that is
already running keeps its old room list until you restart it.

You can also ask Jarvis by voice or text to create a room, invite a contact,
post to a room or report on one. Inviting a contact, and posting to a room a
contact hosts, are never done in one go: Jarvis asks first ("Grant @gaber agent
access to …? Say yes to confirm"; for a post it names the room and reads back the
exact text it will post; longer than 300 characters, use the Rooms panel) and only acts on a plain "yes" (or "نعم") within a minute, or on the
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

- **Desktop**: call an active contact from Settings → Collaboration. A call
  rings every device you are signed in on; the first to answer takes it. Up to
  4 people per call; video drops to 360p once the call has 3 or more people.
  Only your own active contacts are shown in a ring or the participant list,
  and you connect only to them; removing or blocking a contact mid-call drops
  them from it.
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
- **Do not disturb** (the Calls settings section on the desktop, the switch on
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

- The status line under your login reads Online, Connecting, Offline, or
  "Another Jarvis is using this identity on the rendezvous" (see below).

Pasting an invite sends a contact request to its owner, who sees it under
**Requests** (on the laptop and on a paired phone) and approves or declines it.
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
whose fingerprint equals the `SHA256:…` shown next to your login in Settings →
Collaboration; GitHub lists the same fingerprint beside each key. Invites that device issued stop verifying
within about 10 minutes (or right after restarting the checking Jarvis, since
Jarvis caches GitHub's key list for 10 minutes; Check and Add always re-read it); anyone who pastes one sees "This invite's key isn't on @login's
GitHub account any more." To revoke the OAuth App's access to your account as
well, remove it under **Settings → Applications → Authorized OAuth Apps**.

A contact's key is remembered when they become a contact and re-checked against
GitHub at most every 10 minutes. If it disappears from their GitHub account, a
live connection to them is closed and they can no longer connect; if GitHub is
unreachable or rate limiting at that moment, the remembered key is kept.
