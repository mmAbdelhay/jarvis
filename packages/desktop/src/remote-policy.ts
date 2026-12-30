// Which invoke channels a paired phone may call.
//
// No default. A channel nobody has marked `remote` is refused, so a new
// RendererApi method is unreachable from a phone until someone writes down
// here that it is safe — and `satisfies Record<InvokeChannel, …>` makes
// forgetting to write it down a compile error.
//
// The rule (spec, finding 3): parity of content, not of the tab model.
// Anything that creates, destroys or rearranges a tab, pane or view on the
// LAPTOP's screen is desktop-only; the phone reads `workspace:update` and
// opens its own surfaces. The two exceptions, by owner decision 2026-10-03,
// are `workspace:rename` and `workspace:close`: they touch only a tab's
// title or its existence, never the layout of the laptop's screen. Anything that speaks, records or shows a native
// dialog on the laptop is desktop-only. Everything that reads or mutates
// project state — sessions, git, files, Docker, API collections, bookmarks,
// settings — is remote, because a paired device is the user.
import type { InvokeChannel } from "./channels.js";

export type ChannelAccess = "remote" | "desktop-only";

export const CHANNEL_POLICY = {
  "setup:check": "remote",
  "setup:install": "desktop-only",
  // Lists folders in the laptop's home directory: never for a phone.
  "projects:scan": "desktop-only",
  "input:send": "remote",
  // Read-only recovery for a reply the phone missed while disconnected
  // (M8 ruling 10) — the same conversation turn:new already shares live.
  "turns:list": "remote",
  // Desktop-only (I2): confirming a brain action (letting a contact in, posting as the person to
  // a contact's room) is the person's own yes on the laptop, never a phone's.
  "brain:confirm": "desktop-only",
  "voice:start": "desktop-only",
  "voice:stop": "desktop-only",
  "voice:target": "desktop-only",
  "voice:list": "remote",
  "voice:preview": "desktop-only",
  "history:list": "remote",
  // Desktop-only: an outbound request to a third-party IP-geolocation
  // service, made only from the laptop's own "Use my location" button
  // after navigator.geolocation has already failed there — a paired phone
  // has its own device location and must never be able to trigger a
  // laptop-side network request like this one.
  "prayer:locateIp": "desktop-only",
  // Desktop-only (bug 7): edits a session's own recorded fields — the same
  // class of persistent, laptop-controlled state settings:save and
  // api:saveSettings are already desktop-only for. Revisit alongside those
  // when a phone Settings/Sessions UI ships.
  "history:edit": "desktop-only",
  // Remote (M7): the same read-only Session[] as the sessions:update push,
  // pullable so a phone can render the session table before the first push.
  "sessions:list": "remote",
  // Remote: a paired phone may ask the laptop to look again — the same
  // read a pull-to-refresh triggers, never a write. See SECURITY.md for
  // what this exposes (agent names, cwd and pids of the user's own agents,
  // never their arguments).
  "sessions:refresh": "remote",
  "git:changes": "remote",
  "git:diff": "remote",
  "git:setStaged": "remote",
  "git:commit": "remote",
  "git:branches": "remote",
  "git:switchBranch": "remote",
  "git:pull": "remote",
  "git:push": "remote",
  "git:pullRequest": "remote",
  "git:worktree": "remote",
  "git:mergeWorktree": "remote",
  "git:removeWorktree": "remote",
  "session:log": "remote",
  "session:transcript": "remote",
  // Owner decision 2026-10-03: a phone may continue a past session in a new
  // laptop terminal tab. The handler only resumes a session already in
  // history, with its own configured agent, in a configured project.
  "session:resume": "remote",
  "session:input": "remote",
  // Read and answer a waiting prompt: the same reach session:log and
  // session:input already give a phone, narrowed to one keystroke set.
  "session:prompt": "remote",
  "session:answer": "remote",
  "session:resize": "remote",
  // Ruling 10's client attach rule (M7): subscribe to session:output first,
  // then call this, then drop any push already covered by the returned
  // `end` (`o + c.length <= end`) rather than rendering it a second time.
  "session:snapshot": "remote",
  "providers:refresh": "remote",
  "usage:history": "remote",
  "workspace:open": "desktop-only",
  // Owner decision 2026-10-03: a phone may close a tab. Closing changes
  // the tab's existence, not the layout; dispatch.ts requires the id to name
  // an existing tab for a remote origin (any laptop tab, listed on the phone
  // or not).
  "workspace:close": "remote",
  // Owner decision 2026-10-03: renaming touches only a tab's title.
  // dispatch.ts requires an existing tab and bounds a remote title (80
  // chars, no control or bidi override characters).
  "workspace:rename": "remote",
  "workspace:move": "desktop-only",
  "workspace:ui": "desktop-only",
  "workspace:activate": "desktop-only",
  "workspace:navigate": "desktop-only",
  "workspace:back": "desktop-only",
  "workspace:forward": "desktop-only",
  "workspace:reload": "desktop-only",
  "workspace:bounds": "desktop-only",
  "workspace:devtools": "desktop-only",
  "workspace:devtoolsBounds": "desktop-only",
  "workspace:devtoolsDock": "desktop-only",
  "workspace:devtoolsDockMenu": "desktop-only",
  // Bug 2: pops a native menu over the LAPTOP's own window at a laptop
  // screen coordinate — the same class of laptop-screen concern
  // workspace:devtoolsDockMenu is desktop-only for.
  "workspace:tabMenu": "desktop-only",
  // The same, for the project tree's "+" menu.
  "workspace:newTabMenu": "desktop-only",
  "workspace:visible": "desktop-only",
  "workspace:hideAll": "desktop-only",
  "workspace:pip": "desktop-only",
  "workspace:snapshot": "remote",
  "editor:open": "remote",
  "editor:roots": "remote",
  "database:open": "remote",
  // M11 Task 4 (ruling 6): remote-legal now that dispatch.ts forces
  // `{ background: true }` for a remote origin regardless of what the
  // phone sent — a remote call can never open a login terminal tab or
  // trigger an MFA push on the laptop, only warm an already-connected
  // cluster or give up with the sidecar's own localised text.
  "cluster:open": "remote",
  "cluster:names": "remote",
  "chat:open": "remote",
  "chat:names": "remote",
  // Remote: a phone may create a new terminal tab in a configured project
  // the same way it already types into an existing one (terminal:input,
  // already remote above) — dispatch.ts requires the project to be one of
  // `deps.projects` for a remote origin and refuses anything else as
  // unknownProject, the same membership gate docker:open/api:open apply.
  "terminal:open": "remote",
  "terminal:suggest": "remote",
  "terminal:history": "remote",
  "terminal:listDir": "remote",
  "terminal:openFile": "desktop-only",
  // The project tree's "Claude session" (claude-terminal.ts). The phone has
  // no such menu; it opens a terminal and types.
  "claude:names": "desktop-only",
  "repository:tools": "desktop-only",
  "claude:open": "desktop-only",
  "terminal:openFolder": "desktop-only",
  // The desktop's Chat view of a pane running Claude, Copilot or Codex
  // (agent-view.ts): reading it, answering its prompt and typing into the
  // agent all stay on the laptop. The phone has terminal:claudeView and
  // terminal:answer for Claude only, and its protocol is unchanged.
  "terminal:agentView": "desktop-only",
  "terminal:agentAnswer": "desktop-only",
  "terminal:agentSend": "desktop-only",
  // The chat redesign's controls: the document, stop, mode, commands, files,
  // attachments and the file opener are all the laptop's own.
  "terminal:agentChat": "desktop-only",
  "terminal:agentStop": "desktop-only",
  "terminal:agentMode": "desktop-only",
  "terminal:agentCommand": "desktop-only",
  "terminal:agentCommands": "desktop-only",
  "terminal:agentFiles": "desktop-only",
  "terminal:agentAttach": "desktop-only",
  "terminal:agentOpenFile": "desktop-only",
  // Dictation: the laptop's own microphone and whisper, never a phone's.
  "terminal:dictateStart": "desktop-only",
  "terminal:dictateKeep": "desktop-only",
  "terminal:dictateFinish": "desktop-only",
  "terminal:dictateCancel": "desktop-only",
  // The Office (office-activity.ts): what each agent is doing and which tabs
  // this window shows. Never run for a phone.
  "office:activity": "desktop-only",
  "office:viewing": "desktop-only",
  // Presence statuses (beta 2): a paired phone reads and sets the owner's own status (a paired
  // device is the owner; status:set is audited). The idle report is the laptop app's own.
  "status:get": "remote",
  "status:set": "remote",
  "status:activity": "desktop-only",
  // What a tab shows right now, for the hover card: never leaves the laptop.
  "office:screen": "desktop-only",
  "office:pageShot": "desktop-only",
  // The screenshot button: the laptop's own screen, clipboard and save dialog.
  "screenshot:menu": "desktop-only",
  "screenshot:save": "desktop-only",
  // The file sidebar's writes. Owner decision 2026-10-03: rename and trash
  // are remote — the phone's file list drives them. Both stay inside a
  // configured project root (ipc.ts's resolveWithin/entryWithin, the same
  // containment terminal:listDir uses, never loosened for a remote origin),
  // refuse the root itself, and trash goes through the DesktopHost seam to
  // the OS trash, never a hard delete. Creating a file or folder is remote
  // too, under the same containment (createEntry resolves its parent with
  // resolveWithin and refuses a name that is not a plain new name).
  "terminal:createEntry": "remote",
  "terminal:renameEntry": "remote",
  "terminal:trashEntry": "remote",
  "terminal:settings": "remote",
  "terminal:workflows": "remote",
  "terminal:ai": "remote",
  "terminal:chips": "remote",
  "terminal:attach": "remote",
  "terminal:panes": "remote",
  // Ruling 10's client attach rule (M7): subscribe to terminal:data first,
  // then call this, then drop any push already covered by the returned
  // `end` (`o + c.length <= end`) rather than rendering it a second time.
  "terminal:snapshot": "remote",
  // The phone's chat view of a pane running Claude Code (claude-view.ts):
  // a read, a prompt answer the host verifies against the screen first
  // (session:answer's rule), and the attach of a file this same device
  // staged — dispatch.ts refuses a desktop origin for that one itself.
  "terminal:claudeView": "remote",
  "terminal:answer": "remote",
  "terminal:attention": "remote",
  "terminal:attachUpload": "remote",
  "terminal:input": "remote",
  "terminal:resize": "remote",
  // A phone may split and close panes of a terminal tab: dispatch.ts
  // validates the tab, caps the count, makes the pane id itself and refuses
  // a bare tab id on close; the laptop's layout follows via terminal:layout.
  "terminal:split": "remote",
  "terminal:closePane": "remote",
  // Desktop-only (M10 Task 4): the laptop's own local decision to push,
  // reported by the pane that watched the block finish — a phone has no
  // pane of its own to report from, and dispatch.ts refuses a remote
  // origin outright as belt and braces even though this policy already
  // does.
  "terminal:commandFinished": "desktop-only",
  "docker:open": "desktop-only",
  "room:open": "desktop-only",
  "docker:names": "remote",
  "docker:view": "remote",
  "docker:containers": "remote",
  "docker:start": "remote",
  "docker:stop": "remote",
  "docker:restart": "remote",
  "docker:composeUp": "remote",
  "docker:composeDown": "remote",
  "docker:shell": "remote",
  "docker:follow": "remote",
  "docker:unfollow": "remote",
  "api:open": "desktop-only",
  "api:collections": "remote",
  "api:tree": "remote",
  "api:request": "remote",
  "api:save": "remote",
  // M9 Task 4: dispatch supplies the authenticated origin only to the
  // guarded path, which rebuilds the request before history or execution.
  "api:send": "remote",
  "api:curl": "remote",
  "api:history": "remote",
  "api:clearHistory": "remote",
  "api:cookies": "remote",
  "api:clearCookies": "remote",
  "api:removeCookie": "remote",
  "api:settings": "remote",
  // Desktop-only (M4 final review, I3): saveSettings can pin a persistent
  // upstream proxy or turn off TLS verification for every future request,
  // from a phone that will not be sitting there to notice. Revisit in the
  // M9 phone API pane.
  "api:saveSettings": "desktop-only",
  "api:createRequest": "remote",
  "api:createFolder": "remote",
  "api:rename": "remote",
  "api:delete": "remote",
  "api:createCollection": "remote",
  "api:saveEnvironment": "remote",
  "api:importPostman": "remote",
  "dialog:pickFiles": "desktop-only",
  "dialog:readJson": "desktop-only",
  // Remote (M9 Task 3): the phone's own path to "a JSON file the user
  // picked" — it decodes a file this same device already staged with
  // remote:uploadFile, since it has no filesystem for dialog:readJson to
  // read from. dispatch.ts additionally refuses this for a desktop origin
  // (it has dialog:readJson instead) — policy alone would allow either, the
  // handler is what actually narrows it to remote-only.
  "remote:readJsonUpload": "remote",
  "bookmarks:list": "remote",
  "bookmarks:add": "remote",
  "bookmarks:remove": "remote",
  "bookmarks:setPinned": "remote",
  "bookmarks:rename": "remote",
  "bookmarks:reorder": "remote",
  "settings:read": "remote",
  // Remote: the phone saves the whole settings draft. The `remote` and
  // `daemon` sections are never the draft's: the write keeps whatever is on
  // disk for both (ipc.ts saveFromRemote).
  "settings:save": "remote",
  // Remote, but a phone sends an agent id, never a command: the host looks
  // the id up in the on-disk registry and runs only that configured command.
  "settings:testAgent": "remote",
  // Remote: restarts the app, or the daemon when a service manager would
  // start it again; answers no-service otherwise.
  "settings:restart": "remote",
  // Desktop-only, all four (Task 23): they install, start, stop and remove
  // the background service and replace the app's core. The Electron host
  // answers them (desktop-only.ts); no core, and so no phone, ever sees them.
  "background:status": "desktop-only",
  "background:setEnabled": "desktop-only",
  "background:restart": "desktop-only",
  "background:stopNow": "desktop-only",
  "projects:list": "remote",
  // Desktop-only: the laptop's interface list is reconnaissance to anyone
  // who is not already sitting at it, and a phone only ever needs the one
  // address the pairing QR hands it.
  "remote:bindChoices": "desktop-only",
  // Desktop-only, all five: a phone must not open its own pairing window,
  // approve its own request, see the pairing secret (the QR/link carries
  // it), read the raw status feed outside its own connection, or revoke
  // (including itself). Pairing and revocation are the laptop's own consent
  // gate on who gets a device token at all — granting them over the bridge
  // that same token controls would let a paired phone widen its own access.
  // Collaboration (C0a): GitHub identity, invites and contacts are the
  // owner's, on the laptop. Eight channels are remote since C0b Task 7 (see
  // the list near REMOTE_EFFECT); sign-in, sign-out, createInvite, setRole,
  // remove and block stay desktop-only.
  "collab:status": "remote",
  "collab:signIn": "desktop-only",
  // Beta 2: how this laptop is reached, its Cloudflare relay (the access key travels on
  // cloudflareSetup/Remove), its GitHub app and the room guard are the owner's, on the laptop.
  "collab:network": "desktop-only",
  "collab:setNetwork": "desktop-only",
  "collab:cloudflareSetup": "desktop-only",
  "collab:cloudflareChoose": "desktop-only",
  "collab:cloudflareRetest": "desktop-only",
  "collab:cloudflareRemove": "desktop-only",
  "collab:testRelay": "desktop-only",
  "collab:setClientId": "desktop-only",
  "collab:setGuard": "desktop-only",
  // "Let people find me on GitHub" publishes on the owner's account (and its device-flow code is
  // the owner's to enter); the From GitHub list and Connect are the laptop's Add person.
  "collab:discovery": "desktop-only",
  "collab:setDiscoverable": "desktop-only",
  "collab:discoveryAllow": "desktop-only",
  "collab:discoveryCancel": "desktop-only",
  "collab:discoveryUpdate": "desktop-only",
  "collab:githubPeople": "desktop-only",
  "collab:githubConnect": "desktop-only",
  "collab:cancelSignIn": "desktop-only",
  "collab:signOut": "desktop-only",
  // My own photo for the laptop's top bar: main fetches it over the network (collab-avatar.ts).
  "collab:myAvatar": "desktop-only",
  "collab:avatarFor": "desktop-only",
  "collab:createInvite": "desktop-only",
  "collab:previewInvite": "remote",
  "collab:acceptInvite": "remote",
  "collab:contacts": "remote",
  "collab:setRole": "desktop-only",
  "collab:projects": "desktop-only",
  "collab:removeContact": "desktop-only",
  "collab:block": "desktop-only",
  "collab:unblock": "desktop-only",
  "collab:requests": "remote",
  "collab:approve": "remote",
  "collab:decline": "remote",
  "collab:presence": "remote",
  // Rooms (A1 Task 6): a phone may list rooms and read messages (never a token); joining and
  // leaving change which hosts' agents reach this laptop's agents, so they stay on the laptop.
  "rooms:list": "remote",
  "rooms:join": "desktop-only",
  "rooms:leave": "desktop-only",
  // Live co-editing (B4 Task 5): a phone may watch a session and end one (stopping sharing is
  // always safe); starting, inviting, kicking, joining and leaving stay on the laptop.
  "coedit:status": "remote",
  "coedit:start": "desktop-only",
  "coedit:invite": "desktop-only",
  "coedit:kick": "desktop-only",
  "coedit:end": "remote",
  "coedit:join": "desktop-only",
  "coedit:leave": "desktop-only",
  "coedit:open": "desktop-only",
  "rooms:messages": "remote",
  // B3: a phone may read cards and approve, reject or send a reviewed reply. Sending a message
  // to a contact's agent is desktop-only.
  "work:cards": "remote",
  "work:approve": "remote",
  "work:reject": "remote",
  "work:sendReply": "remote",
  "work:refreshReply": "remote",
  "work:sendMessage": "desktop-only",
  "work:request": "desktop-only",
  "work:proposeEdit": "desktop-only",
  // R-B3-4: only the laptop starts a share; a phone may stop one and watch what it receives.
  "work:shareStart": "desktop-only",
  "work:shareStop": "remote",
  "work:viewing": "remote",
  // I7: a card's bodies, fetched when it is opened.
  "work:body": "remote",
  // Calls (B2): the phone signals through its own laptop (ruling R-B2-1). call:start to more
  // than one person is refused for a phone in dispatch (v1: group calls start on the desktop).
  "call:start": "remote",
  "call:accept": "remote",
  "call:decline": "remote",
  "call:hangup": "remote",
  "call:signal": "remote",
  "call:state": "remote",
  "call:handoff": "remote",
  "call:handoffDone": "remote",
  "call:moveRequest": "remote",
  "call:status": "remote",
  "call:setDnd": "remote",
  // Phone captions: one final caption translated by this laptop's Claude (narrow, capped, rate-limited).
  "call:translate": "remote",
  // The Electron host's own media gate and screen picker: never a phone's.
  "call:armMedia": "desktop-only",
  "call:screenSources": "desktop-only",
  "call:pickScreen": "desktop-only",
  "call:captionModelStatus": "desktop-only",
  "call:captionModelDownload": "desktop-only",
  "call:captionModelCancel": "desktop-only",
  "call:captionModelDelete": "desktop-only",
  "call:translateCaption": "desktop-only",
  // People chat (B1): a phone may read, send, mark read and answer file offers. Creating a group
  // and offering a file (a laptop path) stay on the laptop in v1.
  "chat:list": "remote",
  "chat:messages": "remote",
  "chat:send": "remote",
  // Beta 6: @x-agent from the phone's chat — a text Request to a contact's agent (never a diff;
  // the owner still approves it under their own role rules).
  "chat:sendToAgent": "remote",
  "chat:markRead": "remote",
  "chat:markThreadsRead": "remote",
  // The Threads list and reading one thread: the phone has the same segment.
  "chat:threads": "remote",
  "chat:markThreadRead": "remote",
  // PR review threads: the phone lists them and posts markers (gh stays on the laptop).
  "chat:prThreads": "remote",
  "chat:taskThreads": "remote",
  "chat:prTrack": "remote",
  "chat:prSetState": "remote",
  "chat:createGroup": "desktop-only",
  "files:pick": "desktop-only",
  "files:offer": "desktop-only",
  // Beta 2 (Slack-style chat), phone parity: reactions, edits, deletes, pins, typing, send later
  // and GIF search are the person's own chat actions, so a paired phone may do them. The service
  // checks authorship (edit/delete are the author's own only) and every id; the GIPHY key stays
  // on the laptop (collab:setGiphyKey is desktop-only) and a phone loads GIF images itself.
  "chat:react": "remote",
  "chat:edit": "remote",
  "chat:delete": "remote",
  "chat:pin": "remote",
  "chat:typing": "remote",
  "chat:markUnread": "desktop-only",
  "chat:schedule": "remote",
  "chat:scheduled": "remote",
  "chat:cancelScheduled": "remote",
  "chat:gifStatus": "remote",
  "chat:gifSearch": "remote",
  "chat:gifMedia": "desktop-only",
  "collab:setGiphyKey": "desktop-only",
  "chat:prefs": "desktop-only",
  // Leaving an offline contact a missed call: the phone's chat header does it too (beta 6).
  "chat:offlineCall": "remote",
  // The Inbox's dismissed missed calls: the phone's Inbox lists them too.
  "inbox:dismissedCalls": "remote",
  "inbox:dismissCall": "remote",
  // A contact's cached photo (data URL, <=256 KB, active contacts and me only): a read.
  "collab:photo": "remote",
  // The Activity log: the phone's Inbox has the same list.
  "collab:activity": "remote",
  "collab:activityRead": "remote",
  "collab:notifyOnline": "desktop-only",
  "chat:viewing": "desktop-only",
  "collab:testNotification": "desktop-only",
  "chat:setPrefs": "desktop-only",
  "files:offerClip": "desktop-only",
  // A pasted or dropped file's bytes (base64, 25 MiB cap) from the desktop window.
  "files:offerData": "desktop-only",
  "chat:armClip": "desktop-only",
  // The phone plays a finished clip and shows an image attachment (bytes of a transfer the
  // person's own laptop holds; the service refuses anything that is not a clip or an image).
  "files:media": "remote",
  // Sends a file the phone staged on the laptop (remote:uploadFile) into a conversation: the
  // staged id must belong to that very device (dispatch.ts), and a desktop origin is refused.
  "files:offerUpload": "remote",
  "files:accept": "remote",
  "files:decline": "remote",
  "files:list": "remote",
  // A2 (R-A2-2): a phone may post as the person and read the task board; creating stays here.
  "rooms:create": "desktop-only",
  "rooms:post": "remote",
  "rooms:tasks": "remote",
  // PR fix rooms: a phone sees what waits for the author's push decision and answers it (the
  // approval is the person's own yes); opening, members, joining and connecting agents stay on
  // the laptop.
  "fixroom:openOptions": "desktop-only",
  "fixroom:open": "desktop-only",
  "fixroom:setMembers": "desktop-only",
  "fixroom:join": "desktop-only",
  "fixroom:decline": "desktop-only",
  "fixroom:connectOptions": "desktop-only",
  "fixroom:connect": "desktop-only",
  "fixroom:disconnect": "desktop-only",
  "fixroom:pending": "remote",
  "fixroom:decidePush": "remote",
  "remote:status": "desktop-only",
  "remote:pair": "desktop-only",
  "remote:cancelPair": "desktop-only",
  "remote:decidePair": "desktop-only",
  "remote:revoke": "desktop-only",
  // Desktop-only, all four (Phase 0): the owner account can never be
  // created, reset or changed remotely — a paired device changing the
  // password that is meant to prove the person behind it would defeat the
  // whole second layer.
  "remote:ownerStatus": "desktop-only",
  "remote:setOwnerPassword": "desktop-only",
  "remote:deletePasskey": "desktop-only",
  "remote:signOutEverywhere": "desktop-only",
  // Remote (M10 Task 4): a phone registers and clears only its own Expo
  // push token — dispatch.ts's handlers act on `origin.deviceId` alone,
  // never a device id carried in the arguments, so this being remote-legal
  // never lets one paired phone touch another's registration.
  "remote:registerPush": "remote",
  "remote:unregisterPush": "remote",
  // phone-push: a phone asks how to push (the client config of the user's Firebase project,
  // never the service account) and registers its own token and push key. Like registerPush,
  // dispatch.ts acts on `origin.deviceId` alone and refuses a desktop origin.
  "remote:pushFirebase": "remote",
  "remote:registerFcm": "remote",
  // phone-push: the laptop's own Firebase settings — they hold or touch the service-account
  // key, which no phone may ever read, replace or remove.
  "remote:firebaseInfo": "desktop-only",
  "remote:firebaseSave": "desktop-only",
  "remote:firebaseTest": "desktop-only",
  "remote:firebaseRemove": "desktop-only",
  // Desktop-only: runs `tailscale cert` on the laptop and writes
  // jarvis.yaml (remote.tls.certPath/keyPath, remote.sidecarProxy) —
  // exactly the class of persistent, laptop-controlled-tool config change
  // settings:save and settings:testAgent are already desktop-only for.
  "remote:tailscaleCert": "desktop-only",
  // Desktop-only: whether this machine accepts the owner password from its
  // Tailscale network is decided on the machine, never by a joined device.
  "remote:tailnetEnable": "desktop-only",
  "remote:tailnetDisable": "desktop-only",
  // Remote, all eight (Task 5, plan panel spec): the same "parity of
  // content, not of the tab model" rule this file's header states for
  // sessions/git/bookmarks applies to a plan and its comments — a paired
  // phone reads, comments on and sends feedback on exactly the plan
  // surface the desktop panel does. `plans:list`'s own `cwd` argument and
  // `plans:writeBlock`/`plans:read`/`plans:comments`'s `path` are
  // re-checked against `PlanFiles.isAllowed` in the handler regardless of
  // origin (dispatch.ts) — this entry only decides whether a phone may
  // call the channel at all, never whether a given path is inside the
  // allowed plan directories.
  "plans:list": "remote",
  "plans:read": "remote",
  "plans:writeBlock": "remote",
  "plans:comments": "remote",
  "plans:addComment": "remote",
  "plans:updateComment": "remote",
  "plans:deleteComment": "remote",
  "plans:send": "remote",
  // Desktop-only (Task 8, controller ruling): runs Electron's
  // `shell.openExternal` on the LAPTOP, opening the OS's own browser — the
  // same class of laptop-screen/laptop-process concern every other
  // Electron-bound channel in this table already is. A paired phone opens
  // a plan's links with its own OS, not this one's.
  "plans:openLink": "desktop-only",
  // Todos: the phone reads, adds and updates points and comments; lists,
  // deletes, comment edits and session links stay on the desktop until the
  // phone PR.
  "todos:snapshot": "remote",
  "todos:detail": "remote",
  "todos:createList": "desktop-only",
  "todos:renameList": "desktop-only",
  "todos:deleteList": "desktop-only",
  "todos:quickAdd": "remote",
  "todos:addPoint": "remote",
  "todos:updatePoint": "remote",
  "todos:deletePoint": "desktop-only",
  "todos:addComment": "remote",
  "todos:editComment": "desktop-only",
  "todos:deleteComment": "desktop-only",
  "todos:link": "desktop-only",
  "todos:unlink": "desktop-only",
  "todos:pointsForSession": "desktop-only",
  // Shared tasks: the owner's or a member's own actions, so a phone may make them.
  "todos:share": "remote",
  "todos:assign": "remote",
  "todos:makeOwner": "remote",
  "todos:unshare": "remote",
  "todos:fromMessage": "remote",
  "todos:shareTargets": "remote",
  // A phone sends what it did offline; refused from this machine's own window.
  "todos:sync": "remote",
  "todos:syncReport": "desktop-only",
  // Reviews (Task 10): remote, all but openOnGithub — the phone reads and
  // answers PR conversations the same as the desktop page. Every argument
  // (prKey shape, body size, paneKey liveness) is re-checked in
  // dispatch.ts regardless of origin.
  "reviews:status": "remote",
  "reviews:list": "remote",
  "reviews:thread": "remote",
  "reviews:reply": "remote",
  "reviews:link": "remote",
  "reviews:pause": "remote",
  "reviews:deliverNow": "remote",
  "reviews:sendReview": "remote",
  "reviews:postSummary": "remote",
  "reviews:pollNow": "remote",
  "reviews:panes": "remote",
  "reviews:requeue": "remote",
  "reviews:cancelInstruction": "remote",
  "reviews:submitReview": "remote",
  "reviews:resolveThread": "remote",
  "reviews:checkout": "remote",
  // Desktop-only: opens the laptop's own browser, plans:openLink's reason.
  "reviews:openOnGithub": "desktop-only",
  // Desktop-only: it posts PR comment text into a fix room as the user (R23).
  "reviews:sendFindings": "desktop-only",
  // Tracker: a phone reads the features and their state, organises them and runs a send
  // through the same plan, confirm and approval checks as the window (dispatch.ts narrows a
  // phone's plans to a send: tracker-remote.ts). Accounts, tokens, repositories, settings,
  // workspaces, a teammate-branch override and deleting branches stay on this machine.
  "tracker:getSettings": "desktop-only",
  "tracker:updateSettings": "desktop-only",
  "tracker:listAccountProfiles": "desktop-only",
  "tracker:findAccountProfile": "desktop-only",
  "tracker:addAccountProfile": "desktop-only",
  "tracker:updateAccountProfile": "desktop-only",
  "tracker:removeAccountProfile": "desktop-only",
  "tracker:listGhAccounts": "desktop-only",
  "tracker:setProfileToken": "desktop-only",
  "tracker:clearProfileToken": "desktop-only",
  "tracker:hasProfileToken": "desktop-only",
  "tracker:checkRepositoryAccess": "desktop-only",
  "tracker:getRepositoryAccessCheck": "remote",
  "claudeSession:open": "remote",
  "tracker:rerunFailedChecks": "remote",
  "tracker:failingChecks": "remote",
  "tracker:disableRepository": "desktop-only",
  "tracker:listRepositories": "remote",
  "tracker:findRepository": "remote",
  "tracker:addRepository": "desktop-only",
  "tracker:updateRepository": "desktop-only",
  "tracker:setRepositoryEnvironments": "desktop-only",
  "tracker:removeRepository": "desktop-only",
  "tracker:getMirrorStatus": "remote",
  "tracker:listRepositoryBranches": "remote",
  "tracker:inspectGitHubRepository": "desktop-only",
  "tracker:getSyncStatus": "remote",
  "tracker:getAllSyncStatus": "remote",
  "tracker:listPullRequests": "remote",
  "tracker:listWorkspaces": "remote",
  "tracker:getDefaultWorkspaceId": "remote",
  "tracker:createWorkspace": "desktop-only",
  "tracker:renameWorkspace": "desktop-only",
  "tracker:getWorkspaceContents": "remote",
  "tracker:deleteWorkspace": "desktop-only",
  "tracker:linkWorkspaceProject": "desktop-only",
  "tracker:setUpProjectTracker": "desktop-only",
  "tracker:applyTrackerDrafts": "desktop-only",
  "tracker:aiFillProjects": "desktop-only",
  "tracker:aiFillDraft": "desktop-only",
  "tracker:aiFillRevise": "desktop-only",
  "tracker:aiFillCancel": "desktop-only",
  "tracker:ghStatus": "remote",
  "tracker:resolveWorkspace": "remote",
  "tracker:listEnvironments": "remote",
  "tracker:updateEnvironments": "desktop-only",
  "tracker:renameEnvironment": "desktop-only",
  "tracker:listTrackedBranches": "remote",
  "tracker:getChangeSet": "remote",
  "tracker:getBranchPresence": "remote",
  "tracker:getChangeSetWithPresence": "remote",
  "tracker:listFeatures": "remote",
  "tracker:getFeature": "remote",
  "tracker:findFeature": "remote",
  "tracker:getFeatureWorkspace": "remote",
  "tracker:listUnassigned": "remote",
  "tracker:listSuggestions": "remote",
  "tracker:createFeature": "remote",
  "tracker:updateFeature": "remote",
  "tracker:link": "remote",
  "tracker:unlink": "remote",
  "tracker:acceptSuggestion": "remote",
  "tracker:dismissSuggestion": "remote",
  "tracker:archiveFeature": "remote",
  "tracker:getMatrix": "remote",
  "tracker:getMatrixSnapshot": "remote",
  "tracker:getFeatureStatus": "remote",
  "tracker:listNeedsAttention": "remote",
  "tracker:countNeedsAttention": "remote",
  "tracker:listCleanup": "remote",
  "tracker:compareEnvironments": "remote",
  "tracker:setHold": "remote",
  "tracker:releaseHold": "remote",
  "tracker:listActions": "remote",
  "tracker:getAction": "remote",
  "tracker:getPlan": "remote",
  "tracker:planAction": "remote",
  "tracker:confirmPlan": "remote",
  "tracker:approveAction": "remote",
  "tracker:overrideGuard": "desktop-only",
  "tracker:rejectAction": "remote",
  "tracker:listActionConflicts": "remote",
  "tracker:listConflictDetails": "desktop-only",
  "tracker:abortConflict": "remote",
  "tracker:listActivity": "remote",
  "tracker:getApprovalOverrides": "remote",
  "tracker:updateApprovalOverrides": "desktop-only",
  "tracker:checkBranchDeletions": "desktop-only",
  "tracker:listDeletedBranches": "desktop-only",
  "tracker:takeOpenApproval": "desktop-only",
  "tracker:refresh": "remote",
  // Names and branch mappings only, for projects a phone may copy (tracker-remote.ts).
  "tracker:exportDefinitions": "remote",
  // Only the phone's own core takes a copy (PHONE_CHANNEL_POLICY).
  "tracker:importDefinitions": "desktop-only",
  // Keep awake (Task 18): the phone may see and flip whether the laptop
  // stays awake — a setting of the user's own machine, like settings:save.
  // dispatch.ts accepts only `mode` and `simulateInput` from anyone.
  "awake:status": "remote",
  "awake:set": "remote",
  // Tailnet machines: the phone and browser list the other machines too.
  "tailnet:peers": "remote",
  // The phone's own browser: dispatch.ts answers only a paired app of the phone's core.
  "phoneBrowser:open": "remote",
  "phoneBrowser:frame": "remote",
  "phoneBrowser:navigate": "remote",
  "phoneBrowser:history": "remote",
  "phoneBrowser:tab": "remote",
  "phoneBrowser:tap": "remote",
  "phoneBrowser:scroll": "remote",
  "phoneBrowser:text": "remote",
  "phoneBrowser:key": "remote",
  "phoneBrowser:dialog": "remote",
  "phoneBrowser:files": "remote",
  "phoneBrowser:upload": "remote",
  "phoneBrowser:keep": "remote",
  "phoneBrowser:stop": "remote",
  "phoneBrowser:clear": "remote",
  // Project access: the phone shows it; only the laptop decides it.
  "access:list": "remote",
  "access:set": "desktop-only",
  // People on phone: only the desktop switches it. A signed-in phone app carries the data; the
  // service turns away browsers, and each channel answers one core only.
  "people:view": "desktop-only",
  "people:setEnabled": "desktop-only",
  "people:reclaim": "desktop-only",
  "people:replaceIdentity": "desktop-only",
  "alerts:issue": "remote",
  "alerts:revoke": "remote",
  "people:export": "remote",
  "people:apply": "remote",
  "people:read": "remote",
  "people:write": "remote",
  "people:state": "remote",
  "people:merge": "remote",
  "people:commit": "remote",
  "people:handback": "remote",
  "people:take": "remote",
  "people:wipe": "remote",
  // Secrets on phone: only the desktop sees or changes the choices. A signed-in phone app may
  // ask for what is allowed; the service turns away browsers and checks every item again.
  "secrets:view": "desktop-only",
  "secrets:setProject": "desktop-only",
  "secrets:setSignins": "desktop-only",
  "secrets:forget": "desktop-only",
  "secrets:setTerminal": "desktop-only",
  "secrets:accounts": "remote",
  "secrets:manifest": "remote",
  "secrets:read": "remote",
  "secrets:ack": "remote",
  "secrets:state": "remote",
  "secrets:put": "remote",
  "secrets:drop": "remote",
  "secrets:keep": "remote",
  "secrets:note": "remote",
  "secrets:sshKey": "remote",
  "apple:view": "desktop-only",
  "apple:open": "desktop-only",
  "apple:install": "desktop-only",
  "apple:cancel": "desktop-only",
  "apple:forget": "desktop-only",
  "apple:autoRenew": "desktop-only",
  // Remote: only the iPhone or iPad itself knows that its Linux waits to be allowed. All it can
  // reach is the Jarvis this Mac put on a device of the person's own.
  "apple:wake": "remote",
  "phoneSetup:view": "desktop-only",
  "phoneSetup:build": "desktop-only",
  "phoneSetup:send": "desktop-only",
  "phoneSetup:cancel": "desktop-only",
  "parts:view": "desktop-only",
  "parts:find": "desktop-only",
  "parts:save": "desktop-only",
  "parts:ask": "desktop-only",
  "parts:talk": "desktop-only",
  "parts:cancel": "desktop-only",
  "parts:state": "remote",
  "parts:accept": "remote",
  "memories:list": "remote",
  "memories:read": "remote",
  "memories:write": "remote",
  "memories:base": "remote",
  "memories:saveBase": "remote",
  "ownTodos:list": "remote",
  "ownTodos:read": "remote",
  "ownTodos:write": "remote",
  "ownTodos:base": "remote",
  "ownTodos:saveBase": "remote",
  "ownTodos:waiting": "remote",
  // Copying projects and conversations to the phone and back. The services
  // check the project's access level and which core they are in themselves.
  "copy:info": "remote",
  "copy:offer": "remote",
  "copy:read": "remote",
  "copy:close": "remote",
  "copy:receiveBegin": "remote",
  "copy:receiveAppend": "remote",
  "copy:receiveFinish": "remote",
  "copy:receiveCancel": "remote",
  "copy:arrived": "remote",
  "copy:fileDiff": "remote",
  "copy:take": "remote",
  "copy:discard": "remote",
  "copy:confirm": "remote",
  "copy:remove": "remote",
  "copy:accounts": "remote",
  "copy:agents": "remote",
  "copy:setAccount": "remote",
  "move:preview": "remote",
  "move:hold": "remote",
  "move:land": "remote",
  "move:settle": "remote",
  "move:overview": "remote",
  "move:restore": "remote",
  "move:drop": "remote",
  "move:ask": "desktop-only",
  "move:cancelAsk": "desktop-only",
  "move:asked": "remote",
  "move:take": "remote",
  "move:finish": "remote",
  "move:report": "remote",
  "sessionCopy:list": "remote",
  "sessionCopy:offer": "remote",
  "sessionCopy:read": "remote",
  "sessionCopy:close": "remote",
  "sessionCopy:receiveBegin": "remote",
  "sessionCopy:receiveAppend": "remote",
  "sessionCopy:receiveFinish": "remote",
  "sessionCopy:receiveCancel": "remote",
  // Machine views open views over the laptop's own window; never a phone's.
  "machine:show": "desktop-only",
  "machine:showLocal": "desktop-only",
  "machine:bounds": "desktop-only",
  "machine:close": "desktop-only",
  // Pop-outs are windows of the laptop's own; never a phone's.
  "popout:open": "desktop-only",
  "popout:return": "desktop-only",
  "popout:focus": "desktop-only",
  "popout:list": "desktop-only",
  "popout:showMain": "desktop-only",
  "popout:employeeMenu": "desktop-only",
  "popout:ready": "desktop-only",
  "popout:state": "desktop-only",
  "popout:handedOver": "desktop-only",
  "popout:take": "desktop-only",
  // The updater replaces and quits the laptop's own app; never a phone's
  // call to make.
  "update:check": "desktop-only",
  "update:download": "desktop-only",
  "update:cancel": "desktop-only",
  "update:counts": "desktop-only",
  "update:install": "desktop-only",
  "update:setBetas": "desktop-only",
  // Desktop-only (Phase 1): opens a browser on the laptop itself; a phone
  // has no business launching programs here.
  "remote:openWebClient": "desktop-only",
} as const satisfies Record<InvokeChannel, ChannelAccess>;

type PolicyEntries = typeof CHANNEL_POLICY;

/** Channels a paired phone may call. */
export type RemoteChannel = {
  [C in keyof PolicyEntries]: PolicyEntries[C] extends "remote" ? C : never;
}[keyof PolicyEntries];

/** Channels only this window's renderer may call. */
export type DesktopOnlyChannel = Exclude<keyof PolicyEntries, RemoteChannel>;

/**
 * This phone's own core has no window: its app is the owner, and an action only
 * a window had would be impossible everywhere. These are the ones the app has a
 * screen for, open to a paired device of that core alone (JARVIS_PHONE=1). A
 * laptop keeps refusing every one. Never here: remote:*, access:set, secrets
 * choices, brain:confirm, update:*, tokens or any other credential.
 */
export const PHONE_CHANNEL_POLICY: Partial<Record<InvokeChannel, "read" | "mutate">> = {
  "todos:link": "mutate",
  "todos:unlink": "mutate",
  "chat:markUnread": "mutate",
  "chat:prefs": "read",
  "chat:setPrefs": "mutate",
  "api:saveSettings": "mutate",
  "todos:createList": "mutate",
  "todos:renameList": "mutate",
  "todos:deleteList": "mutate",
  "todos:deletePoint": "mutate",
  "todos:editComment": "mutate",
  "todos:deleteComment": "mutate",
  "chat:createGroup": "mutate",
  "collab:createInvite": "mutate",
  "collab:removeContact": "mutate",
  "collab:block": "mutate",
  "collab:unblock": "mutate",
  // Setting a tracker up on a phone with no laptop. Profiles sign in with gh only.
  "tracker:listAccountProfiles": "read",
  "tracker:listGhAccounts": "read",
  "tracker:aiFillProjects": "read",
  "tracker:addAccountProfile": "mutate",
  "tracker:setUpProjectTracker": "mutate",
  "tracker:checkRepositoryAccess": "mutate",
  "tracker:setRepositoryEnvironments": "mutate",
  "tracker:importDefinitions": "mutate",
};

/**
 * Fail-closed lookup. `Object.hasOwn` rather than indexing, so a channel
 * named "constructor" or "__proto__" cannot read a value off the prototype.
 */
export function isRemoteAllowed(channel: string, isPhone = false): channel is RemoteChannel {
  return (
    (Object.hasOwn(CHANNEL_POLICY, channel) &&
      CHANNEL_POLICY[channel as InvokeChannel] === "remote") ||
    (isPhone && Object.hasOwn(PHONE_CHANNEL_POLICY, channel))
  );
}

// M12 Task 3: what a remote-legal channel's own effect is, for the audit
// log alone — a second, parallel table over the same `RemoteChannel` keys,
// never a change to `CHANNEL_POLICY`'s access values. `remote` (connection.ts)
// contains no channel names at all; this table, and `auditPolicyFor` below,
// are the only place that classifies one.
//
// `mutate`: every channel that writes laptop state — git, provider refresh,
// every API-collection write, Docker's start/stop/restart/compose,
// bookmarks, the phone's own push registration, its upload handoff, and the
// five sidecar/editor "opens" the controller ruled `mutate` (an open spawns
// or warms a real process/login on the laptop, the same weight as a write).
// Fix round 1 (review I2, controller-adopted): `terminal:ai` is also
// `mutate` — an on-demand brain call that spends the laptop's own provider
// credentials on every request, and whose `args[0]` is a two-value enum
// ("generate"/"explain") that would otherwise hide every call after the
// first under `first-per-key`. `docker:follow` is also `mutate` — it
// spawns a real `docker logs -f` child process on the laptop, the same
// weight as `docker:start`. `terminal:open` is also `mutate` — it creates a
// new tab and spawns a real shell process on the laptop, not a keystroke
// into one already running; unlike an `input` channel its own `key` field
// is never logged (connection.ts's `key` is first-per-key-only), so its
// audit line carries no project name, only the channel and outcome.
//
// `input`: a live keystroke-style stream into an already-open session or
// terminal pane — `args[0]` is always that pane/session's own id (safe to
// log up to AUDIT_KEY_MAX_CHARS chars), the rest of `args` is the actual
// keystrokes and is never logged. Auditing every one would flood the log
// for no security value, so only the first call per (channel, id) per
// connection gets a line (`auditPolicyFor`'s "first-per-key"). The six:
// `session:input`, `session:resize`, `terminal:input`, `terminal:resize`,
// `terminal:suggest`, `terminal:chips`.
//
// Everything else is `read`: it returns laptop state without changing it,
// so no remote-call line is worth the log space.
export const REMOTE_EFFECT = {
  "setup:check": "read",
  "input:send": "mutate",
  "turns:list": "read",
  "voice:list": "read",
  "history:list": "read",
  "sessions:list": "read",
  "sessions:refresh": "read",
  "git:changes": "read",
  "git:diff": "read",
  "git:setStaged": "mutate",
  "git:commit": "mutate",
  "git:branches": "read",
  "git:switchBranch": "mutate",
  "git:pull": "mutate",
  "git:push": "mutate",
  "git:pullRequest": "mutate",
  "git:worktree": "read",
  "git:mergeWorktree": "mutate",
  "git:removeWorktree": "mutate",
  "session:log": "read",
  "session:transcript": "read",
  "session:input": "input",
  "session:prompt": "read",
  "session:answer": "input",
  "session:resize": "input",
  "session:snapshot": "read",
  "providers:refresh": "mutate",
  "usage:history": "read",
  "workspace:snapshot": "read",
  "session:resume": "mutate",
  "workspace:close": "mutate",
  "workspace:rename": "mutate",
  "editor:open": "mutate",
  "editor:roots": "read",
  "database:open": "mutate",
  "cluster:open": "mutate",
  "cluster:names": "read",
  "chat:open": "mutate",
  "chat:names": "read",
  "terminal:open": "mutate",
  "terminal:suggest": "input",
  "terminal:history": "read",
  "terminal:listDir": "read",
  "terminal:renameEntry": "mutate",
  "terminal:trashEntry": "mutate",
  "terminal:split": "mutate",
  "terminal:closePane": "mutate",
  "terminal:createEntry": "mutate",
  "terminal:settings": "read",
  "terminal:workflows": "read",
  "terminal:ai": "mutate",
  "terminal:chips": "input",
  "terminal:attach": "mutate",
  "terminal:panes": "read",
  "terminal:snapshot": "read",
  "terminal:claudeView": "read",
  "terminal:answer": "input",
  "terminal:attention": "read",
  "terminal:attachUpload": "mutate",
  "terminal:input": "input",
  "terminal:resize": "input",
  "docker:names": "read",
  "docker:view": "read",
  "docker:containers": "read",
  "docker:start": "mutate",
  "docker:stop": "mutate",
  "docker:restart": "mutate",
  "docker:shell": "mutate",
  "docker:composeUp": "mutate",
  "docker:composeDown": "mutate",
  "docker:follow": "mutate",
  "docker:unfollow": "mutate",
  "api:collections": "read",
  "api:tree": "read",
  "api:request": "read",
  "api:save": "mutate",
  "api:send": "mutate",
  "api:curl": "read",
  "api:history": "read",
  "api:clearHistory": "mutate",
  "api:cookies": "read",
  "api:clearCookies": "mutate",
  "api:removeCookie": "mutate",
  "api:settings": "read",
  "api:createRequest": "mutate",
  "api:createFolder": "mutate",
  "api:rename": "mutate",
  "api:delete": "mutate",
  "api:createCollection": "mutate",
  "api:saveEnvironment": "mutate",
  "api:importPostman": "mutate",
  "remote:readJsonUpload": "mutate",
  "bookmarks:list": "read",
  "bookmarks:add": "mutate",
  "bookmarks:remove": "mutate",
  "bookmarks:setPinned": "mutate",
  "bookmarks:rename": "mutate",
  "bookmarks:reorder": "mutate",
  "settings:read": "read",
  "settings:save": "mutate",
  "settings:testAgent": "mutate",
  "settings:restart": "mutate",
  "projects:list": "read",
  "remote:registerPush": "mutate",
  "remote:unregisterPush": "mutate",
  "remote:pushFirebase": "read",
  "remote:registerFcm": "mutate",
  // Collaboration (C0b Task 7): a phone acts through its paired laptop.
  // Reads are never audited; approve/decline/acceptInvite change who may
  // reach this laptop, so each is `mutate` and always audited.
  "collab:status": "read",
  "collab:contacts": "read",
  "collab:requests": "read",
  "collab:presence": "read",
  "collab:previewInvite": "read",
  "collab:approve": "mutate",
  "collab:decline": "mutate",
  "collab:acceptInvite": "mutate",
  "rooms:list": "read",
  "rooms:messages": "read",
  "coedit:status": "read",
  "coedit:end": "mutate",
  // B3: approving injects into a session or applies a diff; each is audited.
  "work:cards": "read",
  "work:approve": "mutate",
  "work:reject": "mutate",
  "work:sendReply": "mutate",
  "work:refreshReply": "mutate",
  "work:shareStop": "mutate",
  "work:viewing": "read",
  "work:body": "read",
  // Calls (B2): placing, answering and ending a call are audited; SDP/ICE and mute state are
  // the call's own chatter (capped per session in collab-calls.ts), so they count as input.
  "call:start": "mutate",
  "call:accept": "mutate",
  "call:decline": "mutate",
  "call:hangup": "mutate",
  "call:setDnd": "mutate",
  "call:translate": "input",
  "status:get": "read",
  "status:set": "mutate",
  "call:signal": "input",
  "call:state": "input",
  "call:handoff": "mutate",
  "call:handoffDone": "input",
  "call:moveRequest": "mutate",
  "call:status": "read",
  "chat:list": "read",
  "inbox:dismissedCalls": "read",
  "inbox:dismissCall": "mutate",
  "collab:photo": "read",
  "collab:activity": "read",
  "collab:activityRead": "mutate",
  "chat:messages": "read",
  "chat:send": "mutate",
  "chat:sendToAgent": "mutate",
  "chat:offlineCall": "mutate",
  "chat:markRead": "mutate",
  "chat:markThreadsRead": "mutate",
  "chat:threads": "read",
  "chat:markThreadRead": "mutate",
  "chat:prThreads": "read",
  "chat:taskThreads": "read",
  "chat:prTrack": "mutate",
  "chat:prSetState": "mutate",
  "files:accept": "mutate",
  "files:decline": "mutate",
  "files:list": "read",
  "chat:react": "mutate",
  "chat:edit": "mutate",
  "chat:delete": "mutate",
  "chat:pin": "mutate",
  // A typing frame per few seconds: the first per connection is audited, not each.
  "chat:typing": "input",
  "chat:schedule": "mutate",
  "chat:scheduled": "read",
  "chat:cancelScheduled": "mutate",
  "chat:gifStatus": "read",
  "chat:gifSearch": "read",
  "files:media": "read",
  "files:offerUpload": "mutate",
  "rooms:tasks": "read",
  // A post writes to a room as the person: audited every time.
  "rooms:post": "mutate",
  "fixroom:pending": "read",
  // The author's push approval: audited every time.
  "fixroom:decidePush": "mutate",
  // Task 5: `plans:send` pastes formatted feedback into an already-open
  // pane's shell — a keystroke-style write into a live session, the same
  // class `terminal:input` is `input` for, keyed on its own `args[0]`
  // (`paneKey`). The four comment CRUD channels are `mutate` (they persist
  // to plan-comments.json); the three reads are `read`.
  "plans:list": "read",
  "plans:read": "read",
  "plans:comments": "read",
  "plans:writeBlock": "mutate",
  "plans:addComment": "mutate",
  "plans:updateComment": "mutate",
  "plans:deleteComment": "mutate",
  "plans:send": "input",
  // Reviews: three reads; every other channel posts to GitHub, persists
  // to reviews.json, pastes into a pane or spends a `gh` poll — always
  // audited, never first-per-key (none of them is a keystroke stream).
  "reviews:status": "read",
  "reviews:list": "read",
  "reviews:thread": "read",
  "reviews:reply": "mutate",
  "reviews:link": "mutate",
  "reviews:pause": "mutate",
  "reviews:deliverNow": "mutate",
  "reviews:sendReview": "mutate",
  "reviews:postSummary": "mutate",
  "reviews:pollNow": "mutate",
  "reviews:panes": "read",
  "reviews:requeue": "mutate",
  "reviews:cancelInstruction": "mutate",
  "reviews:submitReview": "mutate",
  "reviews:resolveThread": "mutate",
  "reviews:checkout": "mutate",
  // Todos: the reads and the remote-legal writes (which persist to todos.db).
  "todos:snapshot": "read",
  "todos:detail": "read",
  "todos:quickAdd": "mutate",
  "todos:addPoint": "mutate",
  "todos:updatePoint": "mutate",
  "todos:addComment": "mutate",
  "todos:share": "mutate",
  "todos:assign": "mutate",
  "todos:makeOwner": "mutate",
  "todos:unshare": "mutate",
  "todos:fromMessage": "mutate",
  "todos:shareTargets": "read",
  "todos:sync": "mutate",
  // Keep awake: the status is a read; a set writes jarvis.yaml.
  "awake:status": "read",
  "awake:set": "mutate",
  // Tailnet machines: runs `tailscale status` and probes peers; changes nothing.
  "tailnet:peers": "read",
  // Typing and touching are "input": no audit line ever holds what was typed or where.
  "phoneBrowser:open": "mutate",
  "phoneBrowser:frame": "read",
  "phoneBrowser:navigate": "mutate",
  "phoneBrowser:history": "mutate",
  "phoneBrowser:tab": "mutate",
  "phoneBrowser:tap": "input",
  "phoneBrowser:scroll": "input",
  "phoneBrowser:text": "input",
  "phoneBrowser:key": "input",
  "phoneBrowser:dialog": "mutate",
  "phoneBrowser:files": "read",
  "phoneBrowser:upload": "mutate",
  "phoneBrowser:keep": "mutate",
  "phoneBrowser:stop": "mutate",
  "phoneBrowser:clear": "mutate",
  "access:list": "read",
  "alerts:issue": "mutate",
  "alerts:revoke": "mutate",
  "people:export": "mutate",
  "people:apply": "mutate",
  "people:read": "read",
  "people:write": "read",
  "people:state": "read",
  "people:merge": "mutate",
  "people:commit": "read",
  "people:handback": "mutate",
  "people:take": "mutate",
  "people:wipe": "mutate",
  "apple:wake": "mutate",
  "secrets:manifest": "read",
  "secrets:accounts": "read",
  "secrets:read": "mutate",
  "secrets:ack": "read",
  "secrets:state": "read",
  "secrets:put": "mutate",
  "secrets:drop": "mutate",
  "secrets:keep": "mutate",
  "secrets:note": "read",
  "secrets:sshKey": "read",
  "parts:state": "read",
  "parts:accept": "mutate",
  "memories:list": "read",
  "memories:read": "read",
  "memories:write": "mutate",
  "memories:base": "read",
  "memories:saveBase": "mutate",
  "ownTodos:list": "read",
  "ownTodos:read": "read",
  "ownTodos:write": "mutate",
  "ownTodos:base": "read",
  "ownTodos:saveBase": "mutate",
  "ownTodos:waiting": "read",
  // A chunk is "input": one audit line for a transfer, not one for every chunk.
  "copy:info": "read",
  "copy:offer": "mutate",
  "copy:read": "read",
  "copy:close": "read",
  "copy:receiveBegin": "mutate",
  "copy:receiveAppend": "input",
  "copy:receiveFinish": "mutate",
  "copy:receiveCancel": "mutate",
  "copy:arrived": "read",
  "copy:fileDiff": "read",
  "copy:take": "mutate",
  "copy:discard": "mutate",
  "copy:confirm": "mutate",
  "copy:remove": "mutate",
  "copy:accounts": "read",
  "copy:agents": "read",
  "copy:setAccount": "mutate",
  "move:preview": "read",
  "move:hold": "mutate",
  "move:land": "mutate",
  "move:settle": "mutate",
  "move:overview": "read",
  "move:restore": "mutate",
  "move:drop": "mutate",
  "move:asked": "read",
  "move:take": "mutate",
  "move:finish": "mutate",
  "move:report": "mutate",
  "sessionCopy:list": "read",
  "sessionCopy:offer": "mutate",
  "sessionCopy:read": "read",
  "sessionCopy:close": "read",
  "sessionCopy:receiveBegin": "mutate",
  "sessionCopy:receiveAppend": "input",
  "sessionCopy:receiveFinish": "mutate",
  "sessionCopy:receiveCancel": "mutate",
  "tracker:ghStatus": "read",
  "tracker:getRepositoryAccessCheck": "read",
  "claudeSession:open": "mutate",
  "tracker:rerunFailedChecks": "mutate",
  "tracker:failingChecks": "read",
  "tracker:listRepositories": "read",
  "tracker:findRepository": "read",
  "tracker:getMirrorStatus": "read",
  "tracker:listRepositoryBranches": "read",
  "tracker:getSyncStatus": "read",
  "tracker:getAllSyncStatus": "read",
  "tracker:listPullRequests": "read",
  "tracker:listWorkspaces": "read",
  "tracker:getDefaultWorkspaceId": "read",
  "tracker:getWorkspaceContents": "read",
  "tracker:resolveWorkspace": "read",
  "tracker:listEnvironments": "read",
  "tracker:listTrackedBranches": "read",
  "tracker:getChangeSet": "read",
  "tracker:getBranchPresence": "read",
  "tracker:getChangeSetWithPresence": "read",
  "tracker:listFeatures": "read",
  "tracker:getFeature": "read",
  "tracker:findFeature": "read",
  "tracker:getFeatureWorkspace": "read",
  "tracker:listUnassigned": "read",
  "tracker:listSuggestions": "read",
  "tracker:getMatrix": "read",
  "tracker:getMatrixSnapshot": "read",
  "tracker:getFeatureStatus": "read",
  "tracker:listNeedsAttention": "read",
  "tracker:countNeedsAttention": "read",
  "tracker:listCleanup": "read",
  "tracker:compareEnvironments": "read",
  "tracker:listActions": "read",
  "tracker:getAction": "read",
  "tracker:getPlan": "read",
  "tracker:listActionConflicts": "read",
  "tracker:listActivity": "read",
  "tracker:getApprovalOverrides": "read",
  "tracker:exportDefinitions": "read",
  "tracker:createFeature": "mutate",
  "tracker:updateFeature": "mutate",
  "tracker:link": "mutate",
  "tracker:unlink": "mutate",
  "tracker:acceptSuggestion": "mutate",
  "tracker:dismissSuggestion": "mutate",
  "tracker:archiveFeature": "mutate",
  "tracker:setHold": "mutate",
  "tracker:releaseHold": "mutate",
  "tracker:planAction": "mutate",
  "tracker:confirmPlan": "mutate",
  "tracker:approveAction": "mutate",
  "tracker:rejectAction": "mutate",
  "tracker:abortConflict": "mutate",
  "tracker:refresh": "mutate",
} as const satisfies Record<RemoteChannel, "read" | "mutate" | "input">;

/** M12 Task 3: how often `channel`'s outcome gets a `remote-call` audit
 *  line — `auditPolicyFor` alone decides this; `@jarvis/remote` never
 *  names a channel. */
export type AuditPolicy = "always" | "first-per-key" | "never";

/**
 * Rule 2. `isBlobChannel` first: a blob upload channel (never listed in
 * `REMOTE_EFFECT`, since it is not an `InvokeChannel` at all) is always
 * `always` — every upload is worth an audit line regardless of its own
 * classification. Past that, `Object.hasOwn` keeps a channel named
 * `"constructor"`/`"__proto__"` from reading a value off the prototype —
 * `never`, the fail-closed default, same as `isRemoteAllowed`.
 */
export function auditPolicyFor(
  channel: string,
  isBlobChannel: (channel: string) => boolean,
): AuditPolicy {
  if (isBlobChannel(channel)) return "always";
  // A phone-only channel reaches the audit only on this phone's core.
  const effect = Object.hasOwn(REMOTE_EFFECT, channel)
    ? REMOTE_EFFECT[channel as RemoteChannel]
    : Object.hasOwn(PHONE_CHANNEL_POLICY, channel)
      ? PHONE_CHANNEL_POLICY[channel as InvokeChannel]
      : undefined;
  if (effect === undefined) return "never";
  if (effect === "mutate") return "always";
  if (effect === "input") return "first-per-key";
  return "never";
}
