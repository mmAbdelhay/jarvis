# Security

## Reporting a vulnerability

Please **do not open a public issue.** Use GitHub's private vulnerability
reporting instead: the **Security** tab on this repository, then **Report a
vulnerability**. That opens a thread only you and the maintainer can see.

Useful to include: what an attacker can do, what they need first, your OS and
Jarvis version, and the smallest sequence that shows it. A proof of concept is
welcome and never required.

This is a single-maintainer project with no on-call rotation. Expect a first
reply within about a week. If a report is confirmed, the fix and the release
that carries it will credit you unless you ask otherwise.

## Supported versions

The latest release only. There are no maintenance branches, and a fix ships in
the next release rather than as a patch to an older one.

## What is in scope

Jarvis is a desktop app for one person on one machine. It has no server, no
accounts, and no multi-tenancy — so the interesting boundary is not "other
users of Jarvis" but "other machines on your network" and "content a Workspace
tab loads".

In scope, roughly:

- The Database tab's DbGate instance, which listens on `0.0.0.0` with a
  per-spawn random password. Anything that leaks that password, survives the
  tab closing, or lets the instance be reached without it.
- The Editor tab's `code-server`, which runs with `--auth none` and must stay
  bound to `127.0.0.1`. Anything that moves it off loopback.
- The renderer's isolation from the pages the Personal browser and the
  Workspace tabs load — a page reaching the Electron main process, the
  preload bridge, or another project's session.
- `~/.config/jarvis/jarvis.yaml` and the session store: anything that writes
  them from outside the app, or reads secrets out of them.
- The shell integrations installed into bash, zsh and PowerShell.
- The mobile remote bridge (`remote:` in `jarvis.yaml`, `~/.config/jarvis/remote/`).
  In scope: anything that makes it listen while `remote.enabled` is off, or
  while enabled with zero paired devices and no pairing window open; anything
  that pairs a device without the on-screen confirmation naming it; anything
  that authenticates a connection without a valid device token (tokens do
  not expire — see "a paired device is you" below on why revoking a lost
  device is the only way to invalidate its token);
  anything that reaches a desktop-only channel (`remote:bindChoices` and the
  rest) from a phone connection; anything that leaks a device token or the
  pairing secret — in the audit log, a status payload, a push notification or
  anywhere else; anything that keeps working after a device is revoked;
  anything that delivers terminal, agent-session or Docker output to a
  connection that did not subscribe to that pane, session or tab; a phone
  reading or replacing a Docker log follower it did not start; and a slow or
  silent phone growing the laptop's memory without bound. Push notifications
  (`remote.push.enabled`, off by default) leave the machine through Expo's
  push API to Apple or Google; in scope is any notification payload carrying
  terminal or agent output, a command, a path, a transcript, a device token
  or a fingerprint, and any push sent while `remote.push.enabled` is false
  or to a device that did not register a token.

  The bridge can turn itself off (`remote.idleDisableMinutes`) after that many minutes with no paired device connected and no pairing code open; when it does, Jarvis writes `remote.enabled: false` into `jarvis.yaml` itself. In scope is anything that keeps the listener open past that time without an authenticated device, and anything that reopens it without a save.

  The audit log at `~/.config/jarvis/remote/audit.log` (0600, one rotation at 5 MiB) records pairings, connections, auth failures, revocations, every mutating call and the first input into each session or pane per connection, refused calls (capped per connection), pushes the laptop queued, and idle shut-offs — by device id and channel name only. In scope is any audit line carrying a token, a secret, an argument, a path, output or a message body.
- The sidecar reverse proxy (`remote.sidecarProxy`, `/s/{handle}/…` on the
  bridge listener), which fronts `code-server`, DbGate and Headlamp for a
  paired phone. In scope: a sidecar's own loopback port becoming reachable
  from the phone directly rather than only through a handle; a handle,
  cookie or one-time key that is guessable, reusable after its window, or
  reused across sidecars or devices; one sidecar's cookie or another
  device's handle leaking into a request the proxy forwards; a response
  other than a closed socket with no bytes for any plain HTTP request that
  is not a validly authenticated `/s/{handle}/…` request (the `/rpc` and
  `/pair` upgrades are unaffected by this and are answered as before); a
  revoked device's
  handles, cookies or already-open sidecar sockets (including a streaming
  response or a code-server terminal's WebSocket) still working after the
  revoke; the proxy connecting anywhere other than `127.0.0.1:<the port
  recorded when that handle was published>`; and DbGate's basic-auth
  credential (injected server-side per Electron's `login` event, or by the
  proxy) reaching a phone, a log, or any origin other than the loopback
  DbGate instance it belongs to.

## Collaboration (GitHub identity and invites)

What Collaboration keeps on this machine, and what it sends out:

- **Stored locally**, under `~/.config/jarvis/collab/`: the device private key
  (`device-key.pem`) and the GitHub access token (`github-token.json`), both
  written atomically with mode 0600, plus `~/.config/jarvis/collab.db` (beside `jarvis.yaml`) with your contacts and
  the invites you issued. There is no client secret anywhere; the OAuth App's
  client id comes from `collab.githubClientId` in `jarvis.yaml`. The optional
  `collab.githubApiBase` / `collab.githubLoginBase` keys exist for tests; pointing them elsewhere makes that
  Jarvis trust another server for identity checks, the same trust level as editing `jarvis.yaml`. The test-only
  `collab.iceLoopbackOnly: true` restricts WebRTC candidates to 127.0.0.1 so two test daemons on one machine can
  connect; it only narrows what this machine offers and is never needed in normal use.
- **Sent to GitHub**: the device-flow sign-in (client id and the
  `read:user write:ssh_signing_key` scopes), a request for your profile, the
  *public* half of the device key uploaded as an SSH signing key titled
  `Jarvis <hostname> <8 chars>` (the machine hostname in that title is publicly
  visible at `/users/<login>/ssh_signing_keys`), and lookups of other people's public signing
  keys to verify their invites. The private key and the token never leave this
  machine, and nothing about your projects or sessions is sent.
- **Untrusted input**: an invite's name and login are chosen by whoever made
  it. The renderer shows them as plain text with bidi, invisible and control
  characters removed, and an invite is only offered for adding after its
  signature checks out against the signing keys GitHub lists for that login.
- **Revoking**: deleting the key under GitHub, Settings, SSH and GPG keys,
  Signing keys makes that device's invites stop verifying within about 10
  minutes (or after restarting the checking Jarvis). See the
  [Collaboration guide](docs/guide/collaboration.md).

### What the rendezvous sees

The rendezvous relay (yours or whoever's you configure in
`collab.rendezvousUrl`) is untrusted for content but sees metadata:

- **Who is online and who talks to whom**: each device's mailbox id (a hash of
  its public key, which is also public on GitHub) while connected, and the
  sender and recipient mailbox of every signaling message, so it can build the
  contact graph and see timing and frequency.
- **Connection messages**: the WebRTC offer and answer, which contain the IP
  addresses (local and public) of both machines. They are signed, so the relay
  cannot forge or alter them, but it can read them and, by delaying or
  dropping them, stop a connection from forming.
- **Never**: project, session or file content (that flows peer to peer), or
  your GitHub token.

A stranger cannot get your IP addresses by asking: your Jarvis answers an offer
from someone who is not a contact only if it carries the nonce of one of your
live (unused, unexpired) invites, and only then looks them up on GitHub. With no
outstanding invite, every stranger offer is dropped without a reply. Anyone you
gave an invite to can, until it is used or expires, make your Jarvis answer
once, so treat an invite link as something to hand to the intended person.

Your GitHub OAuth token is sent with key lookups to GitHub's API (and nowhere
else) to use the signed-in rate limit; it is never logged or sent to the
rendezvous or to a contact.

When a contact request arrives, the notification text (`@login wants to
connect`) is also sent through Expo's push service to your paired phones when
push notifications are enabled, so Expo sees that text.

### Rooms (partyline) between contacts

A contact whose role on a project is `agent-chat` or higher can join that
project's room server, an embedded partyline server
bound to 127.0.0.1 only. What leaves the laptop and what is checked:

- **Tokens**: a member token is 32 random bytes (64 hex characters). It travels
  only inside the encrypted PeerLink `ctl` channel (`room-join` answered by
  `room-joined`), is stored in `collab.db` (host: `partyline_members`; member:
  `remote_rooms`) and written to the agent's `jarvis-rooms.<team>.mcp.json`
  (mode 0600). It is never logged and never sent to the renderer, a phone or the
  rendezvous. The ctl parser validates every field of both replies strictly and
  a contact is limited to 10 `room-join` per minute.
- **The tunnel**: the member's agents talk to a loopback proxy that carries each
  connection as a stream over the PeerLink. The host end only ever connects to
  its own partyline port. Every request and upgrade on a stream is parsed by
  Node's HTTP parser and checked against the contact's current role, so a role
  lowered or removed mid-session resets the stream. A stream that does not
  deliver its request headers within 10 seconds is destroyed.
- **Request bodies over 1 MiB are reset.** The tunnel buffers at most 1 MiB per
  stream; partyline itself caps a message at 8000 characters, so a legitimate
  room never reaches that limit.
- **Revocation**: removing a contact, blocking one or lowering a role removes
  their member tokens and resets their open streams at once. On the member side
  a host that denies a join, or answers 401 to a stored token, marks the room
  `not-allowed`; the cached history stays readable and is shown as stale.
- **Guard**: agents get room servers only when the partyline guard hook is
  installed in their config directory (never the default `~/.claude` unless
  `collab.allowGuardInDefaultClaudeDir` is set).

### Live co-editing between contacts

The owner of a project can share up to 64 text files of it for live editing in
Jarvis's editor with up to three contacts whose role on that project's key is
`live-edit`. Edits are Yjs updates relayed over the encrypted PeerLink
(`coedit` label; strangers never get one), the owner's daemon being the hub.

- **Who**: an invitation, a join and every relayed frame re-check the contact's
  current role; lowering or removing it, removing or blocking the contact kicks
  them at once. Invitations expire after 10 minutes and at most 8 are kept (2
  per contact); an invitation is only taken from an active contact with at
  least `chat` on that project (joining it is the consent; the owner still needs
  `live-edit` from us for every frame), and notifies once per session and at
  most once per contact every 30 seconds. A repeated join is ignored. A contact whose mailbox changed loses
  their seat, and nothing more goes to the old mailbox.
- **What is shared**: only the files the owner picked (or had open), each a
  relative path inside the project (no `..`, no absolute path, nothing under
  `.git`, not git-ignored), a regular file and not a symlink, whose real path
  stays inside the project; UTF-8 text with LF line endings and no NUL, at most
  1 MiB at start. A participant never names a path the owner did not share.
- **What is accepted**: every update from a contact is decoded and checked
  before it touches the document: text inserts and deletions in the shared
  file's text only, no pending or foreign structures, Yjs client ids claimed
  per person (a forged one is a kick). After every update the document's encoded
  size, history included, must stay under 4 MiB (else the update is undone and
  its sender kicked), and a document whose history outweighs its text four
  times is rebuilt from its text (at most once every 30 seconds per file), so
  insert/delete churn stays bounded. A Yjs error on any remote update kicks the
  sender and rebuilds the document from its current text (or, when that cannot
  be read, its last good state), shown as a problem in the Live session panel;
  rebuilt documents retire their old client ids, whose claims stop counting, and
  editors put back edits made during the rebuild. Frames
  are capped at 256 KiB and rate-limited (200 per second per contact; over it,
  a kick); cursors are relayed at most 20 per second per person, and state
  vectors answered at most once a second per person and file (a participant's
  resync after its own copy broke may skip that once every 5 seconds). A participant
  takes the owner's full state up to a 16 MiB sanity cap, and leaves when the
  owner's file list differs from the invitation.
- **Disk**: only the owner's daemon writes, debounced, atomically (temp file,
  fsync, rename; the file's current mode kept), after checking the real path is
  still exactly the file shared at start. Every read and write opens the file
  with `O_NOFOLLOW` where the platform has it and checks the opened file's
  device and inode against that check, so a path swapped in between is not
  used. A directory swapped for a symlink
  stops that file's sharing before anything is read or written through it. One
  file shared under two names is shared once. A participant's daemon never
  writes the shared text to its own disk; its editor does not open `.vscode/`,
  `.github/`, `package.json`, `tasks.json` or `settings.json` by itself, and a
  save of a live buffer puts the participant's own file back unless they
  confirm. A file changed on disk outside
  the session is merged three-way and reported as a conflict.
- **The editor socket**: the daemon talks to the jarvis-coedit extension over a
  WebSocket on 127.0.0.1 only, on a fresh port each start, refusing any request
  whose Host is not loopback or that carries a non-loopback Origin. The first frame
  must carry a 32-byte random secret written (0600, atomically) into the
  extension's own storage under Jarvis's code-server profile; anything else
  closes the socket. At most 4 sockets may wait for that frame, for 5 seconds,
  apart from the 8 authenticated ones. The owner's own refused edits are shown in
  the editor and the Live session panel, never dropped silently. The extension is installed offline from the bundled
  `.vsix` and needs no network.


A paired phone acts through its laptop over the existing bridge, and only
these collaboration channels are open to it:

- **Read**: `collab:status`, `collab:contacts`, `collab:requests`,
  `collab:presence` (which also makes the laptop dial contacts on demand) and
  `collab:previewInvite` (checks an invite link against GitHub; changes
  nothing).
- **Change who can reach this laptop**: `collab:approve`, `collab:decline` and
  `collab:acceptInvite`. Each is rate-limited as a mutation and always written
  to the remote-call audit log.
- **Pushed to phones**: `collab:update` (status, contacts, requests and
  presence changes).
- **Rooms**: `rooms:list` (the rooms this laptop hosts, the hosts it joined and
  each host's status) and `rooms:messages` (a room's messages, read only), plus
  the pushed `rooms:update`. Both reads are rate-limited and never audited.
  Joining and leaving a room (`rooms:join`, `rooms:leave`) stay on the laptop.
  No room member token is ever part of a list, a message result or a push.
- **Live co-editing**: `coedit:status` (read, never audited) and `coedit:end`
  (ends a session this laptop owns; audited as a mutation), plus the pushed
  `coedit:update` (logins, project keys and shared paths, never file contents).
  Starting, inviting, kicking, joining and leaving stay on the laptop.

Signing in or out of GitHub, creating invite links, setting roles, removing a
contact and blocking one stay on the laptop only. A phone shows names and
logins with the same bidi, invisible and control-character stripping as the
desktop panel.

## What is not in scope

These are design, stated plainly in the README under "What it exposes":

- **Agents run as you.** Every session is a real process under a real pty with
  your environment, your PATH and your credentials. Jarvis adds no sandbox of
  its own, and an agent doing something destructive is the agent's behaviour,
  not a vulnerability in Jarvis.
- **The Database tab is reachable from your network while it is open.** DbGate
  binds every interface and offers no way to ask for loopback — it isn't a
  flag Jarvis forgot to pass, `dbgate-api` never reads a host from anywhere.
  The per-spawn random password is the only thing standing in front of it,
  and the instance stops when the tab closes; that DbGate is now spawned
  with `BASIC_AUTH=1` and the desktop's own Database tab logs itself in
  through it (Electron's `login` event, `packages/desktop/src/dbgate-login.ts`)
  changes how the desktop tab authenticates, not what guards the instance
  from the LAN — it is still that same per-spawn password, on every
  interface, unchanged. On a shared network, that means
  anyone who can reach your machine can reach an open Database tab; close the
  tab before joining one, and prefer a VPN interface over a broadcast LAN
  when you can choose. That it is reachable at all is known and documented;
  that its password could be bypassed or leaked is not. This is independent
  of the mobile remote bridge, but the two compound: if you enable the bridge
  on a LAN-facing interface, both are now listening off loopback for
  unrelated reasons, and you should know about both before you do.
- **A paired device is you.** The remote bridge's device token is not a
  scoped-down credential — it is equivalent to an interactive shell on this
  machine as you, the same as every agent session already is: it can run
  commands (terminal input, a git commit, `docker compose`), read files, and
  reach every project this machine can. A paired phone can also open a new
  shell in any configured project (`terminal:open`) — the same trust weight
  as sending input into one already running, not a wider grant. That is design, not a vulnerability;
  the confirmation dialog exists so you know that before you approve one. A
  paired phone can watch the live output of any open terminal pane and
  running agent session, which can include anything printed there (tokens
  echoed by a command included).
  A paired phone can also ask the laptop to list the agent processes it
  finds running outside Jarvis (`sessions:refresh`, a `read` channel) —
  only the user's own agents' names, working directories and pids, never
  the command-line arguments any of them was started with.
  It can upload audio recordings (up to 4 MiB each) that the laptop decodes
  with `ffmpeg` using a fixed input format and no network protocols, in a
  private temporary folder deleted before the request answers; a decoder
  vulnerability in the installed `ffmpeg` is therefore reachable from a
  paired device.
  In this release, sending or scripting an API request, saving API settings
  (a proxy, TLS verification), and changing Jarvis's own settings (Settings'
  save, and testing an agent command) are all desktop-only — a paired phone
  cannot reach any of them, and cannot change which command an agent runs or
  which directories are configured as projects. If a device is lost or a
  token might be compromised, revoke it from **Settings → Remote access** — this
  closes any live connection from it immediately. A `devices.json` that
  fails to parse is treated as an error, not an empty file: the bridge
  stays off rather than risk silently unpairing (or admitting) devices from
  a corrupt read. Deleting `~/.config/jarvis/remote/cert.pem` and `key.pem`
  does not itself unpair anything: the next time the bridge's listener
  starts (the next launch, or the next time it opens after being off), a
  fresh certificate with a different fingerprint is minted, and every
  already-paired phone that pinned the old fingerprint — every phone paired
  against the self-signed default, or against a configured certificate with
  no DNS name — fails to reconnect and has to be paired again. A phone
  paired instead against a *configured* certificate with a
  DNS name (`remote.tls.certPath`/`keyPath`, e.g. `tailscale cert`) trusts
  that name through the OS trust store rather than pinning a fingerprint, so
  a routine renewal under the same name reconnects with no re-pair; only a
  change to the name itself, or a fall-back to the self-signed default,
  forces one. Revoked or not, entries stay in `devices.json` and keep
  counting as "a device is paired" (so the bridge keeps listening) until you
  revoke them from Settings; a certificate rotation you didn't expect is a
  sign to open **Settings → Remote access** and revoke anything that
  shouldn't still be there.
- **Builds are not code-signed.** The macOS `.dmg` is ad-hoc signed and the
  Windows `.zip` is not Authenticode-signed, so both warn on first launch.
  This is a cost of a hobby project, not an oversight.
- Anything requiring an attacker who already has your user account on your
  machine — at that point the agents' credentials are already theirs.
- Findings from automated scanners with no demonstrated impact here.
