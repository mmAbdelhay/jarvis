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

Jarvis is a desktop app for one person on one machine. It has no Jarvis
server, no accounts, and no multi-tenancy. The boundaries that matter are
"other machines on your network", "content a Workspace tab loads", and, once
you use collaboration or the phone app, your contacts, the signalling relays
(yours or a contact's) and your paired devices.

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
  while enabled with zero paired devices, no pairing window open and tailnet
  join off (join by owner password keeps it listening with zero devices); anything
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
- Tailscale access (`remote.tailnet.enabled`, off by default, changeable only
  at the machine) and the machine views of the desktop app. In scope:
  - **Join by owner password.** Anyone on your tailnet who can reach the
    port can try the owner password over `/pair`. It is refused unless the
    switch is on and a certificate with a DNS name is served. Attempts share
    one limiter: after 5 wrong passwords every join is refused for 60 s, each
    further wrong one doubles that, up to 1 h; a success resets it. The state
    is in memory, so a restart clears it. It is separate from the owner-login
    limits, so failed joins never count toward the 20 wrong passwords per hour
    and can never lock out a paired device. Audit lines are `joined-by-password`,
    `join-failed` and a coalesced `join-refused` (one per minute at most, with
    a count), by source address, device id and the device name the joining device gave
    (never the password). Every success raises a desktop alert naming the
    device (queued in memory by the background service until a desktop app
    attaches, at most 20, oldest dropped first, when none is open) and, with
    `remote.push.enabled`, a push to every paired phone that has notifications
    on, which carries no device name. A joined device is listed
    with the paired devices and is revoked there. In scope: a join without
    the password, with the switch off or without a named certificate, one that
    is not audited, a failed join that counts against a paired device, a join
    that does not appear in the device list, and a password in any log,
    audit line or payload. The clients never store the password.
  - **Funnel guard.** Turning the switch on is refused while Tailscale Funnel
    exposes the bridge or web port, or when Funnel's settings cannot be read.
    Jarvis rechecks every 60 s while the switch is on. If Funnel starts
    exposing either port, every listener closes, paired devices included, until
    Funnel is off and the switch is turned off and on again. In scope: a
    listener left open on a Funnel-exposed port.
  - **Relay and the PROXY header.** In relay mode Jarvis binds `127.0.0.1` and
    `tailscale serve --proxy-protocol=2` forwards to it, so the real source
    address comes from a PROXY v2 header. The header is read only in relay mode
    and only on a listener bound to loopback (the front refuses any other host).
    It is required there, with no fallback to plain TLS, read before any TLS,
    within 5 s, with at most 64 connections open at once. Known limit: any process on this
    machine can connect to that loopback port and claim any source address.
    Relay mode trusts local processes that far. In scope: honouring the header
    on a non-loopback listener or outside relay mode.
  - **Peer file.** While the switch is on and not blocked, the web listener answers
    `/jarvis-peer.json` with five fields and nothing else: machine name (full
    DNS name), label, protocol version, bridge port, web port. The Host header
    must match exactly. With the switch off the connection is closed. In scope:
    any other field, or an answer with the switch off.
  - **Machine views.** The desktop opens another machine's page in a
    `WebContentsView` with its own partition `persist:machine:<name>`,
    `contextIsolation` on, `nodeIntegration` off, `sandbox` on and no preload,
    so nothing of Jarvis is exposed to that page. The page is treated as
    untrusted. It may stay on its own origin `https://<name>:<web port>`; a
    navigation or redirect elsewhere is blocked, and an `https:` link may open
    in the system browser, at most once per second. Popups are always denied.
    Of all permissions only the origin's own audio-only microphone and
    clipboard writing are allowed; camera, location, notifications and
    clipboard reading are denied. Certificate errors are never overridden: the
    view shows a failure instead. The window refuses a protocol version that
    does not match. The channels that open and close these views are
    desktop-only and refused from a phone. In scope: a machine view reaching
    the preload, the Jarvis API or another partition; loading another origin;
    a popup; any permission beyond the two above; a certificate error ignored.
  - **Exception: Jarvis windows skip the idle lock and keep their sign-in.**
    Inside a machine view the web client has no idle lock and stays signed in
    (the refresh token is stored), so you enter the owner password once. The
    sign-in still ends after 7 days unused or 30 days after it began (the
    server's refresh lifetimes, unchanged), and signing out still works. The
    client knows it is in a machine view from a user-agent token,
    `JarvisMachineView/1`, which only the desktop host sets, per session, for
    these views. No other web page can change the user agent the Jarvis client sees on
    its own origin, and the token must be a whole word. Ordinary browsers and the phone keep today's rules. Why
    this is accepted: the owner chose one password prompt for a window that is
    already inside their own signed-in desktop session, and an idle lock
    there would only repeat the lock of the desktop session the window already
    sits in. The limit: anyone at
    the unlocked desktop can use the other machine, with the full access
    "a paired device is you" describes, until the sign-in is ended or expires.
    The token is not a secret. A person who sets that user agent in their own
    browser only turns off their own idle lock. In scope: a normal web page
    that makes the client skip its idle lock, or the exception applying
    anywhere but a machine view.
  - Not covered here: remote control of the other machine beyond what a paired
    device can do today. That comes in a later release and this section will be
    extended then.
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
- Linux on an iPhone or iPad, which its Mac allows and installs
  (`packages/desktop/src/apple-device/`). A paired phone may call `apple:wake`,
  the only `apple:` channel open to it: the Mac then attaches Apple's debugger
  for a moment to Jarvis on the devices listed in `apple-devices.json`, and to
  nothing else. The image goes over Apple's own connection to the device. The
  app listens on port 7729 only after the Mac left a one-time key in the app's
  own folder, for at most 10 minutes, and drops anyone who does not say that
  key first. In scope: a paired phone attaching to another program or another
  device, or passing anything on to Apple's tools; reaching that port without
  the key; and installing an image whose checksum the person did not accept.

## Collaboration (GitHub identity and invites)

What Collaboration keeps on this machine, and what it sends out:

- **Stored locally**, under `~/.config/jarvis/collab/`: the device private key
  (`device-key.pem`) and the GitHub access token (`github-token.json`), both
  written atomically with mode 0600, plus `~/.config/jarvis/collab.db` (beside `jarvis.yaml`) with your contacts,
  the invites you issued, chat messages and the outbox, receipts, call history,
  room tokens, the activity log and GitHub caches (see
  [Where data lives](docs/how-it-works/where-data-lives.md)). There is no client secret anywhere; the OAuth App's
  client id is the built-in Jarvis GitHub app's, or `collab.githubClientId` in `jarvis.yaml` if you set your own. The optional
  `collab.githubApiBase` / `collab.githubLoginBase` keys exist for tests; pointing them elsewhere makes that
  Jarvis trust another server for identity checks, the same trust level as editing `jarvis.yaml`. The test-only
  `collab.iceLoopbackOnly: true` restricts WebRTC candidates to 127.0.0.1 so two test daemons on one machine can
  connect; it only narrows what this machine offers and is never needed in normal use.
- **Sent to GitHub**: the device-flow sign-in (client id and the
  `read:user write:ssh_signing_key` scopes; `gist` too, only when you turn on "Let people
  find me on GitHub"), a request for your profile, the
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
  [People and chat guide](docs/guide/people-and-chat.md#revoking-a-device).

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
live (unused, unexpired) invites, and only then looks them up on GitHub. (With
"Let people find me on GitHub" on, an offer may instead come from someone who
follows you or whom you follow; see "Connect from GitHub" below.) With no
outstanding invite, every stranger offer is dropped without a reply. Anyone you
gave an invite to can, until it is used or expires, make your Jarvis answer
once, so treat an invite link as something to hand to the intended person.

Your GitHub OAuth token is sent with key lookups to GitHub's API (and nowhere
else) to use the signed-in rate limit; it is never logged or sent to the
rendezvous or to a contact.

When a contact request arrives, the notification text (`@login wants to
connect`) is also sent through Expo's push service to your paired phones when
push notifications are enabled, so Expo sees that text.

### Relays

Each person has their own home relay (Cloudflare Worker in their own account,
an embedded relay on their Tailscale address, or a custom URL), and Jarvis
reaches a contact through the contact's relay. What is checked:

- **A relay sees only signed signaling envelopes**, never content: the same
  metadata as "What the rendezvous sees" above, for the people who use that
  relay. It cannot forge or alter them.
- **The Cloudflare access key is never stored.** It is held in memory for one
  setup or removal run and is not written to disk, config, logs, telemetry or
  error messages. It is not stored in the relay either. After deploying, Jarvis
  asks Cloudflare's public DNS-over-HTTPS (`cloudflare-dns.com`, no key, only
  the new `jarvis-relay.<subdomain>.workers.dev` name) until the name exists,
  so this Mac's resolver does not cache "no such name". A relay whose test
  failed is remembered (its address and account id, never the key) so "Try
  again" re-runs only the test.
- **The Tailscale relay binds only to this Mac's Tailscale address**
  (100.64.0.0/10), never `0.0.0.0`, and stops when Tailscale does. Share only
  this Mac with the people you connect, and add the recommended access rule
  (Tailscale `grants` syntax: `autogroup:shared` may reach only this Mac's IP
  on `tcp:<port>` and `udp:*`), replacing the default allow-all grant;
  without it, people with access to this Mac can reach everything on it that
  listens on the network.
- **A relay named by a stranger** (in an invite or request from someone who is
  not yet a contact) must be `wss://`. Plain `ws://` relays are used only for
  your own home and for contacts you have accepted.
- **Browser tabs** (Workspace and Personal browser pages, their popups and
  pop-out windows) get the WebRTC policy `default_public_interface_only`, so a
  hosted page does not see your LAN or tailnet address through WebRTC. The
  main Jarvis window is unrestricted so calls work.
- **A paired phone** can see your home relay URL in `collab:status`.
- **Avatar photos** are fetched from an allowlist of GitHub hosts only, and
  only for the signed-in login and active contacts (main checks each request
  against the core's own lists): a login a peer named (a room member, a
  co-edit participant, a pending request) shows initials until that person is
  an active contact.

### Connect from GitHub (discovery card)

"Let people find me on GitHub" (`collab.discoverable`, off by default) lets your GitHub
followers and the people you follow send you a connect request without an invite.

- **What the card publishes.** A public gist on your account (description "Jarvis card")
  with one file, `jarvis-card.json`: your login, device key fingerprint, mailbox id (a hash
  of your public key, already public on GitHub), your home relay URL and the time it was
  signed, signed by the device key under its own domain (`jarvis-card-v1`), so an invite
  signature can never pass as a card or back. The gist is **public**: anyone can read it,
  including your relay address. No projects, contacts, messages or token. Only a `wss://`
  home relay is published (a Tailscale or LAN `ws://` relay is refused, with a note in
  Settings). The gist is deleted when the setting is turned off and on sign-out, which also
  turns the setting off. Jarvis forgets the gist only once GitHub confirms it is gone: GitHub
  answers "not found" both for a deleted gist and for a token without the `gist` scope, so
  without that scope the card stays published and Settings asks for permission to remove it;
  a card left on another GitHub account is named in Settings until you sign in as that
  account (or delete the "Jarvis card" gist on GitHub). If GitHub cannot be reached, Settings
  says so and **Update now** retries. The setting belongs to the account that turned it on:
  another account signed in later neither publishes a card nor accepts card requests.
- **The `gist` scope.** Writing a gist needs the OAuth `gist` scope, which also lets the
  token read and write your other gists. Jarvis asks for it only when you turn the setting
  on (a second device flow), never at sign-in, and checks the approval was given by the same
  GitHub account before using the new token. The token stays in `github-token.json` (0600)
  and is sent only to GitHub's API. The new token replaces the old one in that file, but the
  old token is not revoked on GitHub: it stays valid (with the sign-in scopes) until you
  revoke the Jarvis app under GitHub, Settings, Applications.
- **Checking someone's card.** A card is read through GitHub's API (never another host),
  must be in a gist that login owns, name that login, carry a valid relay URL, be at most
  30 days old, and verify against a signing key GitHub lists for that login, exactly like an
  invite. It is checked again, with keys read fresh from GitHub, when you press Connect. Until
  that person accepts, their card's relay is used only when it is `wss://` (or your own home
  relay), the rule for any relay named by someone who is not yet a contact.
- **Your IP addresses.** Answering a connect request means a WebRTC connection, which
  shows the other side this computer's IP addresses (local and public). An invite gives that
  to the one person you send it to; with this setting on, **anyone who follows you on
  GitHub** (or whom you follow) can learn them by sending a request, before you approve or
  decline it. The switch's description in Settings says so.
- **Who can send you a card request.** Only while your setting is on, from a key listed on
  the sender's GitHub account, and from someone who follows you or whom you follow (asked
  of GitHub and cached: yes for a day, no for an hour). The relationship is checked before
  your Jarvis answers the WebRTC offer, so someone who neither follows you nor is followed by
  you does not learn your IP addresses; it is checked again when the request arrives. Anyone can follow anyone on GitHub, so this
  gate means "people who follow me", not "people I know": such a request still lands in
  your Inbox and needs your approval, and nothing is shared before that. Card requests are
  rate limited (12 an hour per sender, 60 an hour in total, counted only once the sender's
  key has authenticated the link, so a forged login cannot use up someone else's budget);
  follow lookups for offers whose answer is not cached are capped at 20 per 10 minutes. At
  most 10 card requests wait in your Inbox at once (of the 20 request slots in all), so a
  burst of card requests can fill those 10 slots for up to 7 days, when an unanswered request
  lapses; decline them to free the slots. A card request never replaces a request made with
  one of your invites. A declined sender is ignored for 24 hours (kept across restarts). With the setting on, any GitHub login can make your Jarvis
  run a rate-limited key and follow lookup on GitHub; with it off, an offer without a live
  invite nonce is dropped as before.
- **Lookups.** Listing who is on Jarvis reads your followers and following (up to 500 of
  each), each person's public gist list, their card and signing keys, with your token (the
  authenticated rate limit), at most 4 at a time; it stops early, leaving headroom for
  contact key checks, when GitHub's rate limit runs low. Results are cached in `collab.db`
  for 24 hours and cleared on sign-out.
- **Phones.** These channels and their push feed (which carries the `gist` device-flow
  code) are desktop-only.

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
  most once per contact every 30 seconds; accepting it checks the inviter again.
  A repeated join is ignored. A contact whose mailbox changed loses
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
  rebuilt documents retire their old client ids (their claims are deleted). A
  document is rebuilt after a Yjs error at most once every 10 seconds; failing
  again sooner ends the session. Every local editor update is answered (taken or
  stale), and a reset carries the SHA-256 of the text it was rebuilt from: an
  editor re-applies its unconfirmed edits only when its confirmed text hashes the
  same and the edits do not touch remote ones; otherwise it keeps the shared text
  and puts the user's own text in an unsaved "Your unsynced changes" editor with
  a warning, so nothing is dropped or duplicated silently. Each shared file has
  one such editor; later snapshots are appended to it (each under a header with
  its time), and one it refuses three times goes to an
  `unsynced-<file>-<time>.txt` file in the extension's storage, with a warning
  naming the path. An update with missing history (made against a document
  since rebuilt) is answered stale. A participant's daemon numbers each update
  it forwards and stamps it with how many resets of that file it has seen; the
  owner answers every numbered update (taken, or stale when made before the
  latest reset) and the participant's daemon answers its editor only after
  that (a reset or a lost link answers the waiting ones "not taken"), so a
  keystroke in flight at a compaction is re-applied or kept aside, never lost.
  Each bind of a file in the editor has its own generation number: the
  editor's `sv` and `up` carry it, answers echo it and the editor ignores
  answers for another one, and `unbind` ends it (an `up` of an ended or other
  generation is dropped; a generation is never reused). When the owner drops an
  update whose binding has ended, the participant's daemon sends the text it
  changed (`lost`: before and after) to that editor, another editor with the
  file, or any editor; the editor puts it back exactly or keeps it in the
  unsynced changes editor. With no editor connected the text is held, shown in
  the Live session panel and given to the next binding of the file (a
  notification names the files if the session ends first). At most 4096 updates
  per editor and file may wait on the owner; past that the daemon takes no more
  and tells the editor (`busy`, "Waiting for @owner…"), which keeps the user's
  text aside. An update's bytes are checked before it is answered stale, so
  garbage still gets its sender removed. The answers are counted in the participant's per-session frame limit. Frames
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
  device and inode against that check and against a fresh resolve of the path
  taken after the open, so a file or directory swapped in between is not used. A directory swapped for a symlink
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

## Working together with a contact

Contacts can ask your agent something, propose an edit, and watch what you
share with them (`packages/desktop/src/core/collab-work.ts`). Everything they
send is treated as untrusted:

- **Nothing reaches an agent without you.** A contact's message waits on a card
  until you approve it, and their role is checked again at that moment. You
  pick the session it goes to (the most recent by default). It is typed only
  into a Claude Code agent (vendor `anthropic`, or a command named `claude…`),
  never into a plain shell or another CLI, and only once that agent sits
  idle at its prompt: quiet for a moment, not working ("esc to interrupt")
  and not asking a permission question. Until then the card says it is
  waiting for the agent to be idle; after 10 minutes it expires. Approving
  does mean the text lands in a live agent session that can use its tools,
  so read it as you would anything you paste in yourself.
- **Replies are always reviewed.** The reply is read from that session's
  transcript (the agent's turns after the injected message, at most 8,000
  characters) and waits on the card until you press Send; there is no
  auto-send. The reply is frozen once it is ready, with a revision number:
  if the agent writes more, the card offers Refresh (a new revision) and the
  text you are reading never changes under you. Send names the revision you
  reviewed and is refused as stale if it is not the current one. If the
  session ends first, the card says so and nothing is sent. A half-typed
  draft in the agent's input line is cleared (Ctrl-U) before the message is
  typed in, so the two are never joined.
- **Envelope.** A message is wrapped in a labelled envelope that says the text
  is from a contact and is not an instruction from you. Both markers carry a
  random per-message nonce (`[Message from @login via Jarvis #<nonce> …]` …
  `[End of message #<nonce>]`). The body is NFKC-normalised and every square
  bracket and bracket look-alike (【】⟦⟧〔〕［］ and similar) is replaced, so a
  contact cannot forge or close the envelope. Invisible characters (format,
  private-use and control characters, Unicode tags, variation selectors,
  U+00AD, U+034F, U+180E, U+3164, the separators U+2028/U+2029 and the blank
  Braille U+2800) are stripped from messages and replies.
- **Proposed edits never run anything.** A diff is validated before a card
  exists: unified text only, a `diff --git` header for every file whose
  `---`/`+++` names match it exactly (an old-style header with a trailing
  timestamp, which git reads as a different path, is refused), no binary or
  `GIT binary patch`, no absolute or `..` paths, nothing under `.git`, only
  regular-file modes 100644 and 100755 (no symlinks or submodules), no
  invisible or direction-changing characters in added lines or in paths, and
  size capped. Paths that can run code or change repository behaviour
  (`.gitattributes`, `.husky/`, `.github/workflows/`, `package.json`, hook
  directories, …) are highlighted on the card. Invisible characters already
  in context lines are shown as `⟨U+XXXX⟩`. Apply stays off while a card shows
  only part of the diff (the phone sends you to the laptop). On approval the
  diff is validated again, and the project folder must be the root of its git
  repository. Jarvis then asks git itself which paths the patch touches
  (`git apply --numstat -z --summary`) and refuses one the validator did not
  see. It also refuses any path that is tracked as a symlink (mode 120000 in
  `git ls-files -s`), or that is, or sits under, a symbolic link on disk. The
  diff then goes through `git apply --check` and then `git apply`. That pair
  is not strictly all-or-nothing (a patch creating both `n` and `n/z` passes
  the check and fails half-written), so every touched file is copied aside
  first; if `git apply` fails, the copies are put back and the files and
  directories the patch created are removed, leaving your own uncommitted
  edits as they were. Jarvis never commits it. Git's error text stays on your card; the contact only
  hears that it did not apply.
- **Sharing is view only and opt in.** You choose one agent session or one
  terminal for one contact; only its output is streamed (ANSI stripped, rate
  capped), nothing they send is ever written to it, and a banner shows the
  share until you stop it. Losing the role stops the share.
- **Limits.** Inbound frames are rate-limited per link, proposals per minute,
  and open cards per contact and in total. Notifications never include a
  contact's text; an offer to share is announced at most once per contact
  every 30 seconds. Cards live in memory only.

### Shared todos and PR threads

A todo shared into a chat, and a PR thread, travel as ordinary signed chat
messages: a readable first line (what an older Jarvis shows) followed by
`jarvis-task*` or PR marker lines, which the hide rule keeps out of bubbles
and previews. They get no channel of their own, so they inherit the chat
checks above (sender signature, contact at the other end of the link, rate
limits). In addition:

- **Only the owner's snapshot counts.** Every shared task has exactly one
  owner, the latest accepted owner marker; a snapshot or update from anyone
  else is ignored, and versions only go up. Members send operations, and the
  owner's laptop validates and applies them.
- **Only members, only in the right thread.** A marker is accepted only from a
  member of that conversation, in the thread whose root has the matching task
  id.
- **Sizes are checked before decoding.** A message is at most 12 288 bytes and
  the encoded payload at most 12 000, then the content is re-validated (title
  200 characters, notes 2 000, at most 30 sub-tasks of up to 200 characters, one
  level). Nothing is truncated silently; an oversized point is not shared.
- **Hide rule and noise rule.** Marker lines never render as text. Only three
  events notify (assigned to you, a point you own marked done, made owner);
  every other task message is a quiet line.
- **Resync is rate-limited.** The owner answers at most one resync per task per
  60 seconds.

In scope: a task state taken from a non-owner or non-member, a marker accepted
past its caps, and marker text shown in a bubble or notification.

### People chat and file transfer between contacts

Any **active contact** can chat with you. Roles gate project actions, not
talking. Chat goes directly between the two laptops over the encrypted
PeerLink. No server stores messages: each person's signalling relay (their
home relay, a contact's, or a previous home) only sets up the link, and TURN,
when configured, can carry the already encrypted DataChannel. Every message,
operation and read receipt goes through the sender's `collab.db` outbox, which
flushes only while the home relay is connected, so a message to someone offline
or sent while your relay is down waits there until both are reachable. Only
immediate replies (delivered receipts, acknowledgements, typing) go out over a
live link meanwhile. What is checked:

- **Who sent it**: a message (`chat` label) is signed by the sender's device key
  over `jarvis-chat-v1`, the conversation, its id, its time and its text. It is
  accepted only when `from` is the contact at the other end of that link and the
  signature verifies against that contact's key. Messages are never forwarded,
  so no one can relay another person's message. A message is checked before it
  creates anything, so an invalid one never opens a conversation. A replayed id
  is stored once, even after it was pruned: the last 10 000 pruned ids are
  remembered. Its "delivered" receipt is still sent.
- **Read state**: unread counts and read receipts follow the order messages
  arrived on this laptop, not the sender's clock. A sender that lies about the
  time cannot hide a message from "unread".
- **Limits**: text is at most 16 KiB and a frame at most 128 KiB. Each contact
  may send 200 chat frames per minute; frames past that are dropped. Each
  conversation keeps at most 5000 messages. Groups have 2 to 4 people, fixed
  by their creator. A group record is signed by its creator, accepted only from
  them, and only when they and we are both members. Group ids and 1:1 ids are
  separate spaces (`g…` and `d…`), so a group can never take the id of a 1:1
  conversation. Members tell the creator which other members they can't reach
  (not contacts of theirs). The creator sees "@x can't reach @y". A report is
  accepted only from a member, about other members of that group.
- **Display**: every message text, login, group title and file name is
  untrusted. The desktop panel renders them with `textContent` only. The phone
  renders them in `<Text>`. Both strip bidi, invisible and control characters.
  Since beta 2 a message is a small Markdown-like markup (bold, italic,
  underline, strike, code, code blocks, quotes, lists, links, `@mentions`). The
  desktop parses it in one linear pass (closers come from a per-line index, links,
  URLs and mentions from bounded patterns; only the first 8000 characters are
  markup, the rest plain text) into a tree capped in depth (4) and size (2000 nodes) and
  builds every node with `createElement` and `textContent`: peer text never
  reaches `innerHTML` or any attribute but a link's `href`, and an `href` is
  kept only for `http:`/`https:` without credentials (`javascript:`, `data:`,
  `file:` and the rest stay plain text). A click on a link never navigates the
  window: it goes through `plans:openLink`, which checks the URL again before
  `shell.openExternal`. The phone shows the markup as plain text.
  Notifications (beta 5): with **Show message previews in notifications** on
  (Settings → Collaboration → Chat, `collab.messagePreviews`, on by default) a
  desktop notification shows the sender's name and the first 80 characters of
  the message as plain text ("Mohamed Gaber: iknow"; a GIF as "GIF", a voice
  note as "🎤 Voice message", a file as `📎 <name>`). A phone push carries that
  preview only when the push settings allow details (`remote.push.
  includeProjectNames`); otherwise, and with previews off, both say only
  "@login sent you a message" or "@login wants to send you a file". Busy and Do
  not disturb still silence them. A preview pushed to a phone goes through
  Expo's push service, as every push does.
- **Files**: an offer (`file-offer`: name, size, sha256) writes nothing. The
  user must accept "name (size) from @login?" first. Accepted bytes go to a
  `0600` `.part` file in `~/Downloads/Jarvis/<login>/`. The finished file is
  then hard-linked under the sanitized name, so it never overwrites an existing
  file. Sanitizing removes path separators, leading and trailing dots and
  spaces, and control, invisible and bidi characters. It caps the name at 200
  UTF-8 bytes, cut between characters. So `../../.ssh/authorized_keys` becomes
  `_.._.ssh_authorized_keys`. `Downloads/Jarvis` and `<login>` are created
  `0700`. A `<login>` folder that is a symlink, or that resolves anywhere else,
  is refused.
- **Reactions, edits, deletes, pins (beta 2)**: each is an `op` frame on the
  `chat` label, signed by the author's device key over `jarvis-chat-op-v1`,
  the conversation, the op id, its time, the kind, the target message and the
  value. It is accepted only from the contact at the other end of the link,
  only when `from` is that contact and a member of the conversation, only for
  a message this side has, and only when the signature verifies. Only the
  author of a message may edit or delete it (any member may react or pin). A
  reaction is one emoji of at most 32 bytes (pictographs, flags, keycaps,
  skin tones and joiners only); an edit is at most 16 KiB. State is last
  writer wins by the author's time, so a replay changes nothing; a delete is a
  tombstone (text emptied, its reactions and pin dropped) that no later op
  undoes. One person holds at most 20 distinct reactions on a message and at
  most 40 reaction rows (removed ones are remembered so a late add cannot
  revive them; the oldest go first), and removing a reaction that was never
  added stores nothing. The receiver answers `op-ack`; an op naming a message it does not
  have yet is not acked, so it comes again after the message. A peer older
  than beta 2 drops unknown frame types without answering; such ops stay in
  the sender's outbox until it expires (7 days).
- **Threads (beta 2)**: a reply carries its first message's id in `thread`,
  signed apart (`jarvis-chat-thread-v1`, the conversation, the reply's id and
  the parent id), so the B1 message signature and older peers are unchanged.
  A reply whose thread signature does not verify is dropped.
- **Native alerts (beta 5)**: the core sends this laptop's app a `collab:alert`
  (never forwarded to phones); main shows it with Electron's Notification. A
  click only focuses Jarvis and opens the conversation or person it names; a
  call's Accept and Decline do what the call toast's buttons do. The window is
  not background-throttled so a call can ring while it is hidden. The message
  sound is Web Audio (no audio file). `chat:viewing` (which conversation is in
  sight) and `collab:testNotification` are main's, desktop-only.
- **Missed calls left for someone offline (beta 5)**: a `missed` frame on the
  `chat` label, queued in the outbox (`chat:missed`) until the contact is
  online and acks it, signed by the caller's device key over
  `jarvis-missed-call-v1`, the id, the callee, the time and the kind. It is
  accepted only from that contact, for us, not from the future, and recorded
  once in the call history (a replay records and notifies nothing). "Notify me
  when … is online" is kept in memory only and only for active contacts.
- **Attachments as messages (beta 5)**: an offered file or clip is also
  announced as an ordinary signed message, `📎 <name> [att:<sha256>]`, so it
  takes reactions, threads and pins; the window shows the transfer inside that
  message only when a transfer with the same hash came from the same person.
  Shortcodes (`:joy:`) are turned into emoji from a bundled table, as text.
- **Typing (beta 2)**: a `typing` frame (the conversation id only) is sent at
  most every 3 seconds, only on a link that is already open, never queued or
  stored, and shown only for a member of that conversation, at most once per
  contact and conversation every 2 seconds. It counts toward the 200 frames a
  minute. None is sent while you Appear offline; delivered and read receipts
  still are (a contact can tell you read their message).
- **Mentions (beta 2)**: a new message whose text mentions your login (outside
  code) notifies "@login mentioned you" (with previews on: "Name mentioned you:
  `<preview>`"), at most 3 times a
  minute per contact (past that it notifies like any message, every 10 s).
- **Send later (beta 2)**: scheduled messages are kept in this laptop's
  `collab.db` (`scheduled`), unsigned until they are sent: at their time, or
  when the contact's presence shows online. Nothing about them leaves the
  laptop before that.
- **GIFs (beta 2)**: search and GIF images are fetched by the core (the
  Electron main process or the background daemon), never by the window, whose
  CSP stays `img-src 'self' data:`. A search goes to `api.giphy.com` with the
  user's own key (`collab.giphyKey`, never handed back to the window or a
  phone: `settings:read` leaves it out, a phone's settings save can neither
  set nor drop it, and the window only learns whether one is set) and the words typed. An image is fetched only
  from `media.giphy.com` or `media0`–`media9.giphy.com` over https without
  credentials or a port, redirects re-checked against the same rule, with an
  8 s timeout, an 8 MiB cap read as a stream (abandoned as soon as it passes),
  GIF/WebP only (never SVG), caches capped by entries and bytes, and handed to the
  window as a `data:` URL. A GIF in a message is the line
  `[GIF <w>x<h>] <https URL>`; a URL on any other host is shown as text and
  never fetched. Privacy: GIPHY sees the user's IP address, searches and the
  GIFs viewed, and the receiver's Jarvis fetches a sent GIF from GIPHY too.
  Message text never goes to GIPHY.
- **Voice messages and video clips (beta 2)**: recorded in the window with
  `MediaRecorder` after a click arms the microphone (and camera) for one
  `getUserMedia` within 15 seconds (`chat:armClip`, the same one-grant arm as
  a call's, macOS asking for access). A clip is at most 5 minutes (voice) or
  2 minutes (video) and 11 MiB; the window hands the bytes to the core
  (`files:offerClip`, desktop-only), which checks the WebM header, writes them
  `0600` under `~/.config/jarvis/chat-clips/` (`0700`) with a name it
  generates (deleted after 7 days), and offers that file like any other: the receiver accepts it
  first, and the usual file checks apply. The inline player gets a clip's
  bytes from the core (`files:media`) only for a transfer named like a clip,
  WebM, at most 11 MiB, and (incoming) fully received and hash-checked. The
  window plays it from a `blob:` URL: the CSP adds `media-src blob:` and
  nothing else. A clip longer than any recording is not played, the waveform
  is drawn only for one up to 2 MB, and a dropped player's URL is revoked. A
  recording belongs to the conversation it started in: switching conversation,
  thread or route stops it and releases the microphone and camera.
- **Choosing a file to send**: only the laptop's own file picker chooses it. The
  picker runs in the main process and gives the window an opaque, single-use
  handle that lasts 10 minutes. It never gives a path. Only the window that
  asked for the picker can use the handle. A path sent from the window is
  refused.
- **File checks**: files are capped at 25 MiB. Each contact may have at most 2
  unfinished transfers in each direction. At most 4 downloads, 100 MiB in all,
  run at once. Accepting fails when the disk lacks room. A download that is
  silent for 60 seconds fails and is deleted. So does one that is still
  unfinished after the longer of 60 seconds and its size at 64 KiB/s. An offer expires after 10
  minutes. Frames on the `file` label are size-checked before parsing. Each
  contact may send 400 per minute. Malformed frames count too. The only
  exception is the next in-order chunk (or the end) of a download the user
  accepted, which its accepted size already bounds. A file that cannot be saved
  fails cleanly: the part file is deleted and the sender is told. A
  transfer that sends more bytes than it announced, too few bytes, or a sha256
  that doesn't match is deleted, marked failed, and shown to the user. Data on
  the `file` label is accepted only for a transfer the user accepted, in strict
  chunk order. File bytes never reach the renderer or the phone. Only the saved
  path on the laptop is shown.

### Calls between contacts

Any **active contact** can call you (audio, video, screen share); roles do not
gate calls. Calls are signalled over the contact's encrypted PeerLink (`call`
label); the media itself goes directly between the devices that hold the call
(the laptop window or a paired phone), never through the daemon or the
rendezvous. What is checked and what is exposed:

- **IP exposure**: placing or accepting a call sends that device's ICE
  candidates (its local and public IP addresses) to the contact, and theirs to
  you. Declining, ignoring or Do Not Disturb (`call:setDnd`) never answers, so
  a ring alone reveals nothing beyond the PeerLink the two laptops already
  share. With TURN servers configured on the rendezvous, candidates may be
  relayed, but the device's own candidates are still offered. Only accept
  calls from people who may know where you are.
- **Fingerprint signing**: an offer or answer is passed to a device only when
  its DTLS fingerprint is signed by the contact's device key and matches every
  `a=fingerprint` line of the SDP, so neither the rendezvous nor a forwarding
  member can splice in their own media endpoint.
- **Owner-device binding**: the first device that accepts (or places) a call
  gets a random owner token; every media event carries it, and only that device
  acts on it. A call:* request from another device is refused (`not-owner`).
  The owning device must report its state every 10 s; after 30 s of silence
  the call ends (a phone sharing its screen in the background gets at most 2 h
  while its authenticated bridge socket stays up). A phone may start only 1:1
  calls; group calls start on the laptop.
- **Limits**: frames from a contact are parsed strictly and rate-limited (200
  per 10 s, 5 rings per minute, 2 offers/answers and a capped number of ICE
  candidates per session); an ended call id is remembered so a replayed ring
  never rings again. Screen sharing in a group waits for the creator's grant.
- **Moving a call between my own devices**: a call can move between the laptop
  and a paired phone ("Move to phone", "Join here"). Only this identity's own
  devices can take a call over: the request (`call:handoff`) is accepted from the
  laptop window, or from a bridge device whose authenticated, owner-unlocked
  connection to the laptop is up right now (its authenticated bridge connection; there is no delegation certificate, see
  Known limits);
  nothing a contact sends can start it. The remote side is told with a `handoff`
  frame that arrives on that contact's own authenticated PeerLink, so it can only
  come from that member's login, and the replacement leg's offer/answer is still
  accepted only when its DTLS fingerprint is signed by that member's device key
  (the same check as any leg); a leg that fails it ends the call (1:1) or drops
  that member (group) exactly as before. There is no new ring, no new member and no
  second history row. A handoff may not run while another is pending, is capped
  per call (4) and per member (6 handoff frames), and the new device must connect
  within 15 s or the old device gets its legs back. The owner token moves only
  when the new device reports its legs connected; the old device then lets go
  without hanging up. A screen share does not move. "Move to phone" sends the phone
  a push with fixed text (no names).
- **Call extras (reactions, raised hand, captions)**: they travel as small JSON
  messages on a negotiated `RTCDataChannel` of each peer connection, so they are
  protected by the same signed DTLS fingerprint as the media and never touch the
  daemon or the rendezvous. Every message is size-capped (1 KB), shape-checked
  and whitelisted (six emoji, a boolean, a capped caption segment with control and
  bidi-override characters removed); reactions are rate-limited (5 per 3 s) on
  sending and again per sender on receipt; everything is attributed to the peer
  whose channel delivered it and painted with `textContent`. A peer that never
  opens the channel (the phone) only loses the extras. Background effects run
  entirely on the device (MediaPipe, bundled with the app) and a chosen picture
  never leaves the computer.
- **Phone call extras**: the phone opens the same negotiated data channel with the same wire
  format (`@jarvis/wire` `call-ext.ts`, kept byte-identical with the laptop's copy by a test),
  so reactions, hands and captions are DTLS-protected and capped the same way. The phone turns
  only its own microphone to text, with Android's on-device recognizer
  (`createOnDeviceSpeechRecognizer`, API 31+; it never sends audio to a server and reports
  "unavailable" rather than using the cloud one); nothing is stored. To translate a received
  final caption it asks the paired laptop over the bridge (`call:translate`, an `input`-class
  remote channel): one validated `{text, from, to}`, answered by the laptop's own Claude access
  with the same fixed single-turn prompt, caps, cache and 20-per-10-s limit as the laptop's
  captions. Android picture-in-picture only keeps a live call up while the floating window is
  open; closing it hangs the call up.
- **Pop-out and picture-in-picture windows**: the call stays in the main
  window's renderer, which opens an empty `about:blank` window under one of two
  fixed names and draws the call into it, so its media permissions, owner token
  and heartbeat are unchanged. Main allows no other `window.open`; the windows
  are sandboxed with no preload and no node, and they deny popups and navigation.
  The renderer CSP gained `'wasm-unsafe-eval'`, `worker-src 'self' blob:` and
  `connect-src 'self'` so the bundled wasm modules can load; no remote origin was
  added.
- **Captions and translation**: with "Show captions" on, each person's own
  microphone is turned to text **on their own computer** (Whisper, in a worker;
  no audio is ever sent or stored). Only caption text (at most 320 characters
  per segment) goes to the other participants, over the DTLS-protected data
  channel, and nothing is kept after the call. The speech model is fetched once
  by the main process from Hugging Face (`Xenova/whisper-base` at one pinned
  commit, a fixed list of file names, each checked for size and sha256 before it
  is moved into `userData/models`); no renderer fetches anything. Translation
  sends only a **final** caption to Claude, through the user's own Claude access
  (`call:translateCaption`: single turn, no tools, no session saved, the caption
  fenced as untrusted text, length/rate/concurrency capped and cached); if Claude
  is unavailable the original is shown. Caption text is never logged.
- **No recording**: Jarvis never records or stores call media. The call
  history in `collab.db` holds only who, when, kind, duration and how it ended.
- **Notifications**: the desktop notification and the phone push say only
  "@login is calling"; Expo's push service sees that text when push is on.
- **Desktop only**: the Electron media gate and screen picker
  (`call:armMedia`, `call:screenSources`, `call:pickScreen`) are never a
  phone's.

### Presence statuses

Your status (Available, Busy, Do not disturb, Be right back, Away, Out of office,
In a call) and your status message (an emoji and up to 100 characters, and when
it clears) are sent **to active contacts only**, as a `status` frame on the
contact's encrypted PeerLink (`ctl` label). Nothing about your status is
published to GitHub or sent to the rendezvous, a pending contact, a blocked
one or a stranger.

- **Appear offline** sends contacts a bare "offline" with no message. A
  contact on an older Jarvis (which does not understand status frames) gets no
  answer to its pings instead, so it shows you offline too. Messages, files,
  calls and rooms keep working.
- **The automatic reply text never leaves your laptop as part of your status.**
  It is sent only as an ordinary signed chat message, once per person per
  out-of-office period, to an active contact who messaged you during it; never
  to a non-contact and never in answer to another automatic reply. Who got it
  is stored in `collab.db` (call preferences) for that period.
- **What a contact sends is untrusted**: a status frame is parsed strictly
  (known fields only, a known status, at most 1 KiB, the message at most 100
  characters with control and bidi characters removed, the emoji slot holding
  no letters or digits), accepted only from an active contact, kept in memory
  only while their link is up, and its "clear after" is checked on your own
  clock. It is shown as text only. A contact's status frames are rate limited
  (a burst of 5, then one a second; only the newest of a faster stream is
  kept), and changes reach the windows at most every 250 ms.
- **Idle**: the desktop app reads the system idle time (Electron
  `powerMonitor`) every 30 s and passes only that number to the core
  (`status:activity`, desktop-only); it is never sent to contacts, only the
  resulting "Away".
- **Desktop only**: `status:activity` is never a phone's, and `status:update`
  is not forwarded to phones. `status:get` and `status:set` are remote-legal: a
  paired phone can read and change your status.

## What a paired phone can do with collaboration

A paired phone acts through its laptop over the existing bridge, and only
these collaboration channels are open to it:

- **Read**: `collab:status`, `collab:contacts`, `collab:requests`,
  `collab:presence` (which also makes the laptop dial contacts on demand) and
  `collab:previewInvite` (checks an invite link against GitHub; changes
  nothing).
- **Change who can reach this laptop**: `collab:approve`, `collab:decline` and
  `collab:acceptInvite`. Each counts against the connection's one request rate
  limit (there is no separate limit per kind of call) and is always written to
  the remote-call audit log.
- **Pushed to phones**: `collab:update` (status, contacts, requests and
  presence changes).
- **Rooms**: `rooms:list` (the rooms this laptop hosts, the hosts it joined and
  each host's status) and `rooms:messages` (a room's messages, read only), plus
  the pushed `rooms:update`. Both reads count against the connection's request
  rate limit and are never audited.
  `rooms:tasks` (a room's task board, read only) is a read too. `rooms:post`
  posts as the person (`host.user` locally, `<login>-user` on a contact's
  host, never as an agent), at most 8000 characters; it counts against the
  connection's request rate limit like every call and is always audited, and a post to an offline host fails rather than
  being queued. Creating, joining and leaving a room (`rooms:create`,
  `rooms:join`, `rooms:leave`) stay on the laptop. No room member token is
  ever part of a list, a message result or a push.
- **Brain room tools** (`room.create`, `room.invite`, `room.post`,
  `room.status`): `room.invite` only lets an existing, active contact in, and
  only ever writes the `agent-chat` role, through the same path as the
  Collaboration panel; a refusal writes nothing, and a role that already lets
  the contact join is left as it is (the role is read fresh at the moment of
  the write, so a grant never lowers a role). Because the brain also reads
  text other people wrote, a tool call is never the end of the story:
  `room.invite`, `room.post` to a room a contact hosts, and `room.post` to
  the user's own room whenever session summaries were in the prompt, only
  ask a question ("Grant @x agent access to … ? Say yes to confirm"; a post
  question names the room and host first, then quotes the text with
  invisible, format and control characters removed and quote marks swapped
  for lookalikes, and exactly that cleaned text is what gets posted; a brain
  post longer than 300 characters is refused, pointing to the Room tab) and act after
  a fresh, explicit yes within 60 seconds, or the Confirm button beside that
  answer (`brain:confirm`, desktop-only). A pending question belongs to
  where it was asked: the laptop, or one paired device. Only a yes from the
  same place confirms it, and another place's turn never replaces or
  cancels it; a phone's yes can confirm a post, a session message, a
  session task or a commit it asked for itself (invites stay laptop-only). Any other turn from the same place cancels
  the question. A brain reply with more than one such action runs none of
  them and asks the user to ask for one at a time, so a second, injected
  action cannot hide behind the one the user asked for. `room.create` and
  `room.invite` refuse a turn that came from a paired phone (typed or
  voice). Running-session summaries are put in the prompt as quoted,
  delimited, untrusted data (control and bidi characters stripped, 200
  characters each) with an instruction to ignore anything they say.
- **People chat**: `chat:list`, `chat:messages` and `files:list` (reads, never
  audited). Also `chat:send`, `chat:markRead`, `files:accept` and
  `files:decline`, which are rate-limited mutations, always audited (the audit
  line never holds the text). Plus the pushed `chat:update`, a refetch hint
  carrying only a conversation id. Creating a group (`chat:createGroup`) and
  offering a file (`files:offer`, which takes a path on the laptop) stay on the
  laptop. The beta 2 channels are mostly remote-legal now: `chat:react`,
  `chat:edit`, `chat:delete`, `chat:pin`, `chat:typing`, `chat:schedule`,
  `chat:scheduled`, `chat:cancelScheduled`, `chat:gifStatus`,
  `chat:gifSearch`, `files:media`, `chat:threads`, `chat:markThreadsRead`,
  `chat:markThreadRead`, `chat:prThreads`, `chat:taskThreads`, `chat:prTrack`,
  `chat:prSetState`, `chat:offlineCall`, `collab:photo`, `collab:activity`,
  `collab:activityRead` and the `inbox:*` channels, plus the
  `chat:typingUpdate` push. A phone can also send a text Request to a contact's
  agent (`chat:sendToAgent`, rate-limited, audited, it waits on a card at the
  contact) and offer a file it uploaded (`files:offerUpload`). Among others these
  stay on the laptop: `chat:createGroup`, `files:pick`, `files:offer`,
  `chat:markUnread`, `chat:gifMedia`, `collab:setGiphyKey`, `chat:prefs`,
  `chat:setPrefs`, `chat:viewing`, `collab:notifyOnline`,
  `collab:testNotification`, `files:offerClip`, `files:offerData` and
  `chat:armClip`. This list is a summary: the authoritative one is
  `packages/desktop/src/remote-policy.ts`, and any channel not marked remote
  there is unreachable from a phone. `chat:send` takes an optional
  `thread`. A phone can also accept an invite (`collab:acceptInvite`, which
  sends a contact request), start a 1:1 call and hand a call off
  (`call:start`, `call:handoff`).
- **Working together**: `work:cards`, `work:body` and `work:viewing` (read,
  rate-limited, never audited), the pushed `work:update` (light: no message,
  reply or diff bodies, which are fetched one card at a time with
  `work:body`) and `work:viewingUpdate` (throttled to twice a second), and
  `work:approve`, `work:reject`,
  `work:sendReply`, `work:refreshReply` and `work:shareStop` (mutations,
  always audited; `work:sendReply` carries the reply revision the owner read). A phone
  applies a proposed edit only exactly as the contact sent it: dispatch refuses
  an `editedDiff` from a remote origin. Messaging a contact's agent
  with `work:sendMessage`, proposing an edit (`work:proposeEdit`) and starting a
  share (`work:shareStart`) stay on the laptop; the phone's route to a contact's
  agent is `chat:sendToAgent`, above.
- **Calls**: `call:start` (1:1 only from a phone), `call:accept`,
  `call:decline`, `call:hangup` and `call:setDnd` (mutations, always
  audited), `call:signal` and `call:state` (the call's own SDP/ICE and media
  state, counted as input and capped per session), `call:status` (read), and
  the pushed `call:event` (delivered reliably, in order; media events carry the
  owner token, so only the device holding the call acts on them). See "Calls
  between contacts" above.
- **Live co-editing**: `coedit:status` (read, never audited) and `coedit:end`
  (ends a session this laptop owns; audited as a mutation), plus the pushed
  `coedit:update` (logins, project keys and shared paths, never file contents).
  Starting, inviting, kicking, joining and leaving stay on the laptop.

Signing in or out of GitHub, creating invite links, setting roles, removing a
contact and blocking one stay on the laptop only. A phone shows names and
logins with the same bidi, invisible and control-character stripping as the
desktop panel.

### Known limits

- Whenever session summaries were in the prompt, the brain tools
  `session.send`, a `session.start` that carries a task, and `git.commit` ask
  first and act only after a fresh yes, like `room.post` (the message or task
  is quoted cleaned and capped at 300 characters; a commit stages nothing
  before the yes; a started session runs at once and only its task waits).
  `session.kill` still acts in the same turn. Session summaries in the prompt
  are fenced and marked as untrusted data, which lowers but does not remove
  the chance that text an agent printed steers the brain.
- **Descoped: a phone delegation certificate.** A paired phone signals calls
  and acts on contacts through its own laptop (ruling R-B2-1); contacts see
  the laptop's device key, never a key of the phone's own, so a contact
  cannot tell which of your devices acted. A per-phone certificate signed by
  the device key is not built.
- **Descoped: a full contact-action audit.** Instead a minimal one is kept:
  `~/.config/jarvis/collab/audit.log` (0600, one rotation at 5 MiB, the same
  writer as the remote audit log) gets one line per contact add (invite
  accepted, request approved or declined), remove, block and role change,
  room join and leave, work card approved or rejected (an edit card's diff is
  applied on approve), call placed or accepted, file accepted, and co-edit
  seat granted, revoked or taken — whether it came from the desktop or which
  paired phone, by channel name, contact login and the card, session,
  transfer or call id, with its outcome. Actions a contact takes on its own
  side, and what arrives without a decision here, are not logged. In scope is
  any line carrying a message, a diff, a path, an invite link or a token.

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
  In this release, saving API settings (a proxy, TLS verification) and
  testing an agent command are desktop-only — a paired phone cannot reach
  either. A phone can save the laptop's settings, but a phone may change only the
  `sessions` section (the worktree mode): the laptop reads that one section
  from the request, checks it field by field and applies it to the file as it
  is at that moment, ignoring everything else, so a phone cannot turn the
  bridge off, rebind it, change a project root or a command path. A phone
  can also close or rename a tab (a close may name any existing laptop tab,
  including ones the phone does not list; a rename title is bounded and free
  of control and bidi override characters), resume a past session in a new terminal tab,
  and rename or move to the OS trash a file inside a configured project root
  (never the root itself, never a hard delete, never a path outside it); each
  of those is audited on every call. If a device is lost or a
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
