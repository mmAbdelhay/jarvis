import type { InvokeChannel } from "./channels.js";
import { describe, expect, it } from "vitest";
import { INVOKE_CHANNELS } from "./channels.js";
import {
  PHONE_CHANNEL_POLICY,
  auditPolicyFor,
  CHANNEL_POLICY,
  isRemoteAllowed,
  REMOTE_EFFECT,
} from "./remote-policy.js";
import { remotePushPolicies } from "./remote-push-policy.js";

describe("remote policy", () => {
  it("classifies every invoke channel, and nothing else", () => {
    expect(new Set(Object.keys(CHANNEL_POLICY))).toEqual(new Set(Object.values(INVOKE_CHANNELS)));
  });

  it("is fail-closed: an unknown channel is never remote", () => {
    expect(isRemoteAllowed("nope:nope")).toBe(false);
    expect(isRemoteAllowed("")).toBe(false);
    // Prototype names must not leak through an object lookup.
    expect(isRemoteAllowed("constructor")).toBe(false);
    expect(isRemoteAllowed("__proto__")).toBe(false);
  });

  // The spec's denied list ("Capability policy, fail-closed" + finding 3).
  it.each([
    "workspace:open",
    "workspace:move",
    "workspace:activate",
    "workspace:navigate",
    "workspace:back",
    "workspace:forward",
    "workspace:reload",
    "workspace:bounds",
    "workspace:devtools",
    "workspace:devtoolsBounds",
    "workspace:devtoolsDock",
    "workspace:devtoolsDockMenu",
    "workspace:tabMenu",
    "workspace:newTabMenu",
    "workspace:visible",
    "workspace:hideAll",
    "workspace:pip",
    "setup:install",
    "projects:scan",
    "dialog:pickFiles",
    "files:pick",
    "dialog:readJson",
    "voice:target",
    "voice:start",
    "voice:stop",
    "voice:preview",
    // M4 final review D1/D2: this persistently rewrites laptop state or runs
    // phone-controlled code/files on it.
    "api:saveSettings",
    "remote:tailscaleCert",
    // Tailscale access: the switch itself is the owner's, on the machine.
    "remote:tailnetEnable",
    "remote:tailnetDisable",
    // Bug 5: an outbound IP-geolocation request the laptop makes for
    // itself only after navigator.geolocation has already failed there.
    "prayer:locateIp",
    // Bug 7: no phone Sessions UI exists yet to edit a record from.
    "history:edit",
    // Task 8: runs shell.openExternal on the laptop.
    "plans:openLink",
    // Reviews: opens the laptop's own browser.
    "reviews:openOnGithub",
    // Reviews: posts PR comment text into a fix room as the user.
    "reviews:sendFindings",
    // Todos: lists, deletes, comment edits and session links wait for the phone PR.
    "todos:createList",
    "todos:renameList",
    "todos:deleteList",
    "todos:deletePoint",
    "todos:editComment",
    "todos:deleteComment",
    "todos:link",
    "todos:unlink",
    "todos:pointsForSession",
    // The file sidebar's "Open in editor" for a folder: opens a tab on the
    // laptop, like terminal:openFile.
    "terminal:openFolder",
    "terminal:openFile",
    // The project tree's "Claude session": the phone has terminal:open.
    "claude:names",
    "repository:tools",
    "claude:open",
    // The desktop's Chat view of an agent pane: typing into an agent and
    // answering its prompts stay on the laptop (the phone has its own
    // terminal:claudeView / terminal:answer).
    "terminal:agentView",
    "terminal:agentAnswer",
    "terminal:agentSend",
    "terminal:agentChat",
    "terminal:agentStop",
    "terminal:agentMode",
    "terminal:agentCommand",
    "terminal:agentCommands",
    "terminal:agentFiles",
    "terminal:agentAttach",
    "terminal:agentOpenFile",
    // Dictation opens the laptop's own microphone: never for a phone.
    "terminal:dictateStart",
    "terminal:dictateKeep",
    "terminal:dictateFinish",
    "terminal:dictateCancel",
    // The Office: never read for a phone.
    "office:activity",
    "office:viewing",
    "office:screen",
    "office:pageShot",
    "screenshot:menu",
    "screenshot:save",
  ])("denies %s remotely", (channel) => {
    expect(CHANNEL_POLICY[channel as keyof typeof CHANNEL_POLICY]).toBe("desktop-only");
    expect(isRemoteAllowed(channel)).toBe(false);
  });

  // Owner decision 2026-10-03: a phone may rename/close a laptop tab, save
  // the laptop's settings, and rename/trash a file inside a project root.
  it.each([
    "workspace:close",
    "workspace:rename",
    "session:resume",
    "settings:save",
    "terminal:renameEntry",
    "terminal:trashEntry",
    "terminal:split",
    "terminal:closePane",
    "docker:shell",
    "terminal:createEntry",
    "settings:testAgent",
    "settings:restart",
  ])("allows %s remotely and audits it as a mutation", (channel) => {
    expect(CHANNEL_POLICY[channel as keyof typeof CHANNEL_POLICY]).toBe("remote");
    expect(isRemoteAllowed(channel)).toBe(true);
    expect(REMOTE_EFFECT[channel as keyof typeof REMOTE_EFFECT]).toBe("mutate");
    expect(auditPolicyFor(channel, () => false)).toBe("always");
  });

  it("allows the guarded api send path remotely", () => {
    expect(CHANNEL_POLICY["api:send"]).toBe("remote");
    expect(isRemoteAllowed("api:send")).toBe(true);
  });

  it.each([
    "projects:list",
    "session:log",
    "git:changes",
    "terminal:attach",
    "settings:read",
    "editor:open",
    "workspace:snapshot",
    "terminal:panes",
    "terminal:snapshot",
    "session:snapshot",
    // M11 Task 4 (ruling 6): remote-legal now that dispatch.ts forces
    // `{ background: true }` for a remote origin — see the dedicated test
    // below for that forcing itself.
    "cluster:open",
    // A phone may create a new terminal tab the same way it already types
    // into an existing one (terminal:input) — dispatch.ts membership-checks
    // the project for a remote origin, see dispatch.test.ts.
    "terminal:open",
  ])("allows %s remotely", (channel) => {
    expect(isRemoteAllowed(channel)).toBe(true);
  });

  // M7: the live session list a phone can pull before the first
  // sessions:update push (ruling 10). Read-only, so it is remote.
  // [bite-proof: mark it "desktop-only" in CHANNEL_POLICY; this test fails]
  it("allows sessions:list remotely", () => {
    expect(CHANNEL_POLICY["sessions:list"]).toBe("remote");
    expect(isRemoteAllowed("sessions:list")).toBe(true);
  });

  // M8 ruling 10: read-only recovery for a phone that missed a turn:new
  // push while disconnected.
  it("allows turns:list remotely", () => {
    expect(CHANNEL_POLICY["turns:list"]).toBe("remote");
    expect(isRemoteAllowed("turns:list")).toBe(true);
  });

  // M9 Task 3: a phone's own path to "a JSON file the user picked", since
  // it has no filesystem for dialog:readJson (desktop-only, below) to read
  // from — dispatch.ts's own handler additionally refuses a desktop origin.
  it("allows remote:readJsonUpload remotely", () => {
    expect(CHANNEL_POLICY["remote:readJsonUpload"]).toBe("remote");
    expect(isRemoteAllowed("remote:readJsonUpload")).toBe(true);
  });

  // A phone has no business enumerating the laptop's network interfaces —
  // least of all before it is paired, which is when it would want to.
  it("keeps remote:bindChoices desktop-only", () => {
    expect(CHANNEL_POLICY["remote:bindChoices"]).toBe("desktop-only");
    expect(isRemoteAllowed("remote:bindChoices")).toBe(false);
  });

  // Pairing, status and revocation are the laptop's own consent gate on
  // who gets a device token — a phone must not open its own pairing
  // window, approve itself, see the pairing secret, or revoke.
  it.each([
    "remote:status",
    "remote:pair",
    "remote:cancelPair",
    "remote:decidePair",
    "remote:revoke",
    // Phase 0: the owner account is created and changed only on the laptop.
    "remote:ownerStatus",
    "remote:setOwnerPassword",
    "remote:deletePasskey",
    "remote:signOutEverywhere",
    // Phase 1: opens the system browser on the laptop.
    "remote:openWebClient",
    // Collaboration (C0a): the owner's identity, invites and contacts.
    "collab:signIn",
    "collab:cancelSignIn",
    "collab:signOut",
    "collab:createInvite",
    "collab:setRole",
    "collab:projects",
    "collab:removeContact",
    "collab:block",
    "collab:unblock",
  ])("keeps %s desktop-only", (channel) => {
    expect(CHANNEL_POLICY[channel as keyof typeof CHANNEL_POLICY]).toBe("desktop-only");
    expect(isRemoteAllowed(channel)).toBe(false);
  });

  // Collaboration (C0b Task 7): exactly these collab channels are remote.
  const COLLAB_REMOTE = [
    "collab:status",
    "collab:contacts",
    "collab:requests",
    "collab:approve",
    "collab:decline",
    "collab:presence",
    "collab:previewInvite",
    "collab:acceptInvite",
    "collab:photo",
    "collab:activity",
    "collab:activityRead",
  ];
  it("makes exactly the listed collab channels remote", () => {
    const remote = Object.entries(CHANNEL_POLICY)
      .filter(([c, a]) => c.startsWith("collab:") && a === "remote")
      .map(([c]) => c);
    expect(new Set(remote)).toEqual(new Set(COLLAB_REMOTE));
  });

  // Rooms (A1 Task 6): exactly list and messages are remote; join and leave never leave the laptop.
  // A2 (R-A2-2): a phone may also post and read the task board; create stays on the laptop.
  it("makes exactly rooms:list, messages, post and tasks remote", () => {
    const remote = Object.entries(CHANNEL_POLICY)
      .filter(([c, a]) => c.startsWith("rooms:") && a === "remote")
      .map(([c]) => c);
    expect(new Set(remote)).toEqual(
      new Set(["rooms:list", "rooms:messages", "rooms:post", "rooms:tasks"]),
    );
    expect(CHANNEL_POLICY["rooms:create"]).toBe("desktop-only");
    expect(isRemoteAllowed("rooms:create")).toBe(false);
    expect(CHANNEL_POLICY["rooms:join"]).toBe("desktop-only");
    expect(CHANNEL_POLICY["rooms:leave"]).toBe("desktop-only");
    expect(isRemoteAllowed("rooms:join")).toBe(false);
    expect(isRemoteAllowed("rooms:leave")).toBe(false);
    expect(isRemoteAllowed("rooms:list")).toBe(true);
    expect(isRemoteAllowed("rooms:messages")).toBe(true);
  });

  // PR fix rooms: a phone sees the waiting push requests and answers them; nothing else.
  it("makes exactly fixroom:pending and fixroom:decidePush remote", () => {
    const fix = Object.entries(CHANNEL_POLICY).filter(([c]) => c.startsWith("fixroom:"));
    expect(new Set(fix.filter(([, a]) => a === "remote").map(([c]) => c))).toEqual(
      new Set(["fixroom:pending", "fixroom:decidePush"]),
    );
    expect(new Set(fix.filter(([, a]) => a === "desktop-only").map(([c]) => c))).toEqual(
      new Set([
        "fixroom:openOptions",
        "fixroom:open",
        "fixroom:setMembers",
        "fixroom:join",
        "fixroom:decline",
        "fixroom:connectOptions",
        "fixroom:connect",
        "fixroom:disconnect",
      ]),
    );
    expect(REMOTE_EFFECT["fixroom:pending"]).toBe("read");
    expect(REMOTE_EFFECT["fixroom:decidePush"]).toBe("mutate");
    // The approval is audited every time; the read never is.
    expect(auditPolicyFor("fixroom:decidePush", () => false)).toBe("always");
    expect(auditPolicyFor("fixroom:pending", () => false)).toBe("never");
  });

  // The Room tab (collab UI Task 4): opening a tab is a laptop-window decision, like docker:open.
  it("keeps room:open desktop-only", () => {
    expect(CHANNEL_POLICY["room:open"]).toBe("desktop-only");
    expect(isRemoteAllowed("room:open")).toBe(false);
  });

  // Live co-editing (B4 Task 5): a phone sees the session status and may end it; starting,
  // inviting, kicking, joining and leaving stay on the laptop.
  it("makes exactly coedit:status and coedit:end remote", () => {
    const remote = Object.entries(CHANNEL_POLICY)
      .filter(([c, a]) => c.startsWith("coedit:") && a === "remote")
      .map(([c]) => c);
    expect(new Set(remote)).toEqual(new Set(["coedit:status", "coedit:end"]));
    for (const c of [
      "coedit:start",
      "coedit:invite",
      "coedit:kick",
      "coedit:join",
      "coedit:leave",
    ]) {
      expect(CHANNEL_POLICY[c as keyof typeof CHANNEL_POLICY]).toBe("desktop-only");
      expect(isRemoteAllowed(c)).toBe(false);
    }
  });

  // B3: a phone reads and decides on cards; sending to a contact stays on the laptop.
  it("makes exactly the listed work channels remote", () => {
    const remote = Object.entries(CHANNEL_POLICY)
      .filter(([c, a]) => c.startsWith("work:") && a === "remote")
      .map(([c]) => c);
    expect(new Set(remote)).toEqual(
      new Set([
        "work:cards",
        "work:approve",
        "work:reject",
        "work:sendReply",
        "work:refreshReply",
        "work:shareStop",
        "work:viewing",
        "work:body",
      ]),
    );
    expect(isRemoteAllowed("work:sendMessage")).toBe(false);
    expect(isRemoteAllowed("work:request")).toBe(false);
    expect(isRemoteAllowed("work:shareStart")).toBe(false);
    expect(isRemoteAllowed("work:proposeEdit")).toBe(false);
  });

  // Calls (B2): the phone may use every call channel (R-B2-1); dispatch refuses a phone's
  // call:start to more than one person.
  it("makes every call channel remote", () => {
    const calls = Object.entries(CHANNEL_POLICY)
      .filter(([c, a]) => c.startsWith("call:") && a === "remote")
      .map(([c]) => c);
    expect(calls.sort()).toEqual([
      "call:accept",
      "call:decline",
      "call:handoff",
      "call:handoffDone",
      "call:hangup",
      "call:moveRequest",
      "call:setDnd",
      "call:signal",
      "call:start",
      "call:state",
      "call:status",
      "call:translate",
    ]);
    for (const c of calls) expect(isRemoteAllowed(c)).toBe(true);
    // The Electron host's media arm and screen picker never are.
    for (const c of ["call:armMedia", "call:screenSources", "call:pickScreen"]) {
      expect(isRemoteAllowed(c)).toBe(false);
    }
  });

  // People chat (B1): the phone reads, sends, marks read and answers offers; it never creates a
  // group or offers a laptop file.
  it("makes exactly the listed chat and files channels remote", () => {
    const remote = Object.entries(CHANNEL_POLICY)
      .filter(([c, a]) => (c.startsWith("chat:") || c.startsWith("files:")) && a === "remote")
      .map(([c]) => c);
    expect(new Set(remote)).toEqual(
      new Set([
        // The project Chat tab's own channels (not people chat), remote since before B1.
        "chat:open",
        "chat:names",
        "chat:list",
        "chat:messages",
        "chat:send",
        "chat:sendToAgent",
        "chat:markRead",
        "chat:threads",
        "chat:markThreadRead",
        "chat:markThreadsRead",
        "chat:prThreads",
        "chat:taskThreads",
        "chat:prTrack",
        "chat:prSetState",
        // Beta 6: the phone's chat header leaves an offline contact a missed call.
        "chat:offlineCall",
        // Beta 2 chat parity: the phone's own chat actions on messages, send later, GIF search,
        // playing clips/images, and sending a file it staged on the laptop.
        "chat:react",
        "chat:edit",
        "chat:delete",
        "chat:pin",
        "chat:typing",
        "chat:schedule",
        "chat:scheduled",
        "chat:cancelScheduled",
        "chat:gifStatus",
        "chat:gifSearch",
        "files:media",
        "files:offerUpload",
        "files:accept",
        "files:decline",
        "files:list",
      ]),
    );
    expect(isRemoteAllowed("chat:createGroup")).toBe(false);
    expect(isRemoteAllowed("files:offer")).toBe(false);
    // Not the phone's: a path on the laptop, the GIPHY key (and the proxy that holds it),
    // the laptop's own notification prefs and the mark-unread move.
    for (const c of [
      "files:pick",
      "files:offerClip",
      "files:offerData",
      "chat:armClip",
      "chat:gifMedia",
      "collab:setGiphyKey",
      "chat:prefs",
      "chat:setPrefs",
      "chat:markUnread",
      "chat:viewing",
    ]) {
      expect(isRemoteAllowed(c), c).toBe(false);
    }
  });

  it("audits every chat mutation a phone makes, and only the first typing frame", () => {
    const no = () => false;
    for (const c of [
      "chat:react",
      "chat:edit",
      "chat:delete",
      "chat:pin",
      "chat:schedule",
      "chat:cancelScheduled",
      "files:offerUpload",
    ]) {
      expect(auditPolicyFor(c, no), c).toBe("always");
    }
    expect(auditPolicyFor("chat:typing", no)).toBe("first-per-key");
    for (const c of ["chat:scheduled", "chat:gifStatus", "chat:gifSearch", "files:media"]) {
      expect(auditPolicyFor(c, no), c).toBe("never");
    }
  });

  // Statuses (beta 2 phone): the phone reads and sets the owner's status; the idle report stays
  // the laptop app's own.
  it("makes status:get and status:set remote, status:activity desktop-only", () => {
    expect(isRemoteAllowed("status:get")).toBe(true);
    expect(isRemoteAllowed("status:set")).toBe(true);
    expect(isRemoteAllowed("status:activity")).toBe(false);
  });

  it("keeps brain:confirm on the laptop: a phone never confirms a brain action (I2)", () => {
    expect(CHANNEL_POLICY["brain:confirm"]).toBe("desktop-only");
    expect(isRemoteAllowed("brain:confirm")).toBe(false);
  });

  it.each([
    ["coedit:status", "never"],
    ["coedit:end", "always"],
    ["work:cards", "never"],
    ["work:approve", "always"],
    ["work:reject", "always"],
    ["work:sendReply", "always"],
    ["work:refreshReply", "always"],
    ["work:shareStop", "always"],
    ["work:viewing", "never"],
    ["work:body", "never"],
    ["rooms:list", "never"],
    ["chat:list", "never"],
    ["chat:messages", "never"],
    ["files:list", "never"],
    ["chat:send", "always"],
    ["chat:markRead", "always"],
    ["chat:threads", "never"],
    ["chat:markThreadRead", "always"],
    ["chat:markThreadsRead", "always"],
    ["chat:prThreads", "never"],
    ["chat:taskThreads", "never"],
    ["chat:prTrack", "always"],
    ["chat:prSetState", "always"],
    ["files:accept", "always"],
    ["files:decline", "always"],
    ["rooms:messages", "never"],
    ["rooms:tasks", "never"],
    ["rooms:post", "always"],
    ["collab:status", "never"],
    ["collab:contacts", "never"],
    ["collab:requests", "never"],
    ["collab:presence", "never"],
    ["collab:previewInvite", "never"],
    ["collab:approve", "always"],
    ["collab:decline", "always"],
    ["collab:acceptInvite", "always"],
    ["collab:photo", "never"],
    ["collab:activity", "never"],
    ["collab:activityRead", "always"],
    ["call:status", "never"],
    ["call:start", "always"],
    ["call:accept", "always"],
    ["call:decline", "always"],
    ["call:hangup", "always"],
    ["call:setDnd", "always"],
    ["status:get", "never"],
    ["status:set", "always"],
    ["call:signal", "first-per-key"],
    ["call:state", "first-per-key"],
  ])("audits %s as %s", (channel, expected) => {
    expect(auditPolicyFor(channel, () => false)).toBe(expected);
  });

  // M10 Task 4: a phone registers and clears only its own push token.
  it.each(["remote:registerPush", "remote:unregisterPush"])("allows %s remotely", (channel) => {
    expect(CHANNEL_POLICY[channel as keyof typeof CHANNEL_POLICY]).toBe("remote");
    expect(isRemoteAllowed(channel)).toBe(true);
  });

  // phone-push: the phone's two Firebase channels are remote; the laptop's four are not.
  it.each([
    ["remote:pushFirebase", "remote", true],
    ["remote:registerFcm", "remote", true],
    ["remote:firebaseInfo", "desktop-only", false],
    ["remote:firebaseSave", "desktop-only", false],
    ["remote:firebaseTest", "desktop-only", false],
    ["remote:firebaseRemove", "desktop-only", false],
  ])("classifies %s as %s", (channel, policy, allowed) => {
    expect(CHANNEL_POLICY[channel as keyof typeof CHANNEL_POLICY]).toBe(policy);
    expect(isRemoteAllowed(channel)).toBe(allowed);
  });

  it("audits the Firebase registration as a mutation and the offer as a read", () => {
    expect(auditPolicyFor("remote:registerFcm", () => false)).toBe("always");
    expect(auditPolicyFor("remote:pushFirebase", () => false)).toBe("never");
  });

  // [bite-proof: mark `terminal:commandFinished` `remote`; this fails]
  it("keeps terminal:commandFinished desktop-only", () => {
    expect(CHANNEL_POLICY["terminal:commandFinished"]).toBe("desktop-only");
    expect(isRemoteAllowed("terminal:commandFinished")).toBe(false);
  });
});

// M12 Task 3.
describe("REMOTE_EFFECT", () => {
  // [bite-proof: delete a cell from REMOTE_EFFECT; `tsc -b` fails on the
  // `satisfies Record<RemoteChannel, …>` clause — the missing key is not a
  // runtime failure this test alone can prove, only a compile one.]
  it("has a cell for every remote channel and no other key", () => {
    const remoteChannels = Object.entries(CHANNEL_POLICY)
      .filter(([, access]) => access === "remote")
      .map(([channel]) => channel);
    expect(new Set(Object.keys(REMOTE_EFFECT))).toEqual(new Set(remoteChannels));
  });

  it("classifies docker:unfollow as a mutation", () => {
    expect(REMOTE_EFFECT["docker:unfollow"]).toBe("mutate");
  });

  it("classifies terminal:open as a mutation, always audited", () => {
    expect(REMOTE_EFFECT["terminal:open"]).toBe("mutate");
    expect(auditPolicyFor("terminal:open", () => false)).toBe("always");
  });
});

describe("reviews:* policy", () => {
  it.each(["reviews:status", "reviews:list", "reviews:thread"])(
    "allows %s remotely as a read",
    (channel) => {
      expect(isRemoteAllowed(channel)).toBe(true);
      expect(REMOTE_EFFECT[channel as keyof typeof REMOTE_EFFECT]).toBe("read");
    },
  );

  it.each([
    "reviews:reply",
    "reviews:link",
    "reviews:pause",
    "reviews:deliverNow",
    "reviews:sendReview",
    "reviews:postSummary",
    "reviews:pollNow",
    "reviews:requeue",
  ])("allows %s remotely and audits it as a mutation", (channel) => {
    expect(isRemoteAllowed(channel)).toBe(true);
    expect(REMOTE_EFFECT[channel as keyof typeof REMOTE_EFFECT]).toBe("mutate");
    expect(auditPolicyFor(channel, () => false)).toBe("always");
  });
});

describe("shared todos policy", () => {
  it.each([
    ["todos:share", "mutate"],
    ["todos:assign", "mutate"],
    ["todos:makeOwner", "mutate"],
    ["todos:unshare", "mutate"],
    ["todos:fromMessage", "mutate"],
    ["todos:shareTargets", "read"],
    ["todos:sync", "mutate"],
    ["chat:taskThreads", "read"],
  ] as const)("allows %s remotely, classified %s", (channel, effect) => {
    expect(isRemoteAllowed(channel)).toBe(true);
    expect(REMOTE_EFFECT[channel]).toBe(effect);
  });
});

describe("todos:* policy", () => {
  it.each(["todos:snapshot", "todos:detail"])("allows %s remotely as a read", (channel) => {
    expect(isRemoteAllowed(channel)).toBe(true);
    expect(REMOTE_EFFECT[channel as keyof typeof REMOTE_EFFECT]).toBe("read");
  });

  it.each([
    "todos:quickAdd",
    "todos:addPoint",
    "todos:updatePoint",
    "todos:addComment",
    "todos:sync",
  ])("allows %s remotely and audits it as a mutation", (channel) => {
    expect(isRemoteAllowed(channel)).toBe(true);
    expect(REMOTE_EFFECT[channel as keyof typeof REMOTE_EFFECT]).toBe("mutate");
    expect(auditPolicyFor(channel, () => false)).toBe("always");
  });
});

describe("tracker:* policy", () => {
  const trackerChannels = Object.values(INVOKE_CHANNELS).filter((channel) =>
    channel.startsWith("tracker:"),
  );

  // Credentials, profiles, repositories, settings, workspaces, a guard override,
  // branch deletion, AI fill and this window's own notification stay here.
  const desktopOnly = [
    "getSettings",
    "updateSettings",
    "listAccountProfiles",
    "findAccountProfile",
    "addAccountProfile",
    "updateAccountProfile",
    "removeAccountProfile",
    "listGhAccounts",
    "setProfileToken",
    "clearProfileToken",
    "hasProfileToken",
    "checkRepositoryAccess",
    "disableRepository",
    "addRepository",
    "updateRepository",
    "setRepositoryEnvironments",
    "removeRepository",
    "inspectGitHubRepository",
    "createWorkspace",
    "renameWorkspace",
    "deleteWorkspace",
    "linkWorkspaceProject",
    "setUpProjectTracker",
    "applyTrackerDrafts",
    "aiFillProjects",
    "aiFillDraft",
    "aiFillRevise",
    "aiFillCancel",
    "updateEnvironments",
    "renameEnvironment",
    "overrideGuard",
    "listConflictDetails",
    "updateApprovalOverrides",
    "checkBranchDeletions",
    "listDeletedBranches",
    "takeOpenApproval",
    "importDefinitions",
  ].map((name) => `tracker:${name}`);

  it("keeps the laptop's own channels off the bridge", () => {
    for (const channel of desktopOnly) {
      expect(trackerChannels).toContain(channel);
      expect(isRemoteAllowed(channel)).toBe(false);
      expect(Object.hasOwn(REMOTE_EFFECT, channel)).toBe(false);
    }
  });

  it("classifies every other one as a read or a change", () => {
    for (const channel of trackerChannels.filter((one) => !desktopOnly.includes(one))) {
      expect(isRemoteAllowed(channel)).toBe(true);
      expect(["read", "mutate"]).toContain(REMOTE_EFFECT[channel as keyof typeof REMOTE_EFFECT]);
    }
  });

  it.each(["planAction", "confirmPlan", "approveAction", "rejectAction", "refresh", "setHold"])(
    "audits %s as a change",
    (name) => {
      expect(auditPolicyFor(`tracker:${name}`, () => false)).toBe("always");
    },
  );

  it("tells a phone about changes, never about this window's alerts", () => {
    expect(remotePushPolicies().has("tracker:changed")).toBe(true);
    expect(remotePushPolicies().has("tracker:actionChanged")).toBe(true);
    for (const channel of ["tracker:alert", "tracker:openApproval", "tracker:aiFillEvent"]) {
      expect(remotePushPolicies().has(channel)).toBe(false);
    }
  });
});

describe("this phone's own core", () => {
  const listed = Object.keys(PHONE_CHANNEL_POLICY);

  it("lets its app do what only a window could, and a laptop refuses each one", () => {
    expect(listed.length).toBeGreaterThan(15);
    for (const channel of listed) {
      expect(Object.values(INVOKE_CHANNELS)).toContain(channel);
      expect(isRemoteAllowed(channel)).toBe(false);
      expect(auditPolicyFor(channel, () => false)).toBe(
        PHONE_CHANNEL_POLICY[channel as InvokeChannel] === "mutate" ? "always" : "never",
      );
      expect(isRemoteAllowed(channel, true)).toBe(true);
    }
  });

  it.each([
    "access:set",
    "brain:confirm",
    "secrets:setProject",
    "secrets:setSignins",
    "secrets:view",
    "update:install",
    "tracker:setProfileToken",
    "tracker:updateSettings",
    "tracker:deleteWorkspace",
    "tracker:overrideGuard",
    "tracker:updateApprovalOverrides",
    "collab:signIn",
    "collab:setClientId",
    "made:up",
    "constructor",
  ])("never opens %s", (channel) => {
    expect(isRemoteAllowed(channel, true)).toBe(false);
  });

  it("lists nothing that manages the bridge or the app itself", () => {
    expect(listed.filter((c) => /^(remote|secrets|access|brain|update):/.test(c))).toEqual([]);
  });
});

// The phone's chat view of a terminal pane: a read, a verified prompt
// answer (a keystroke into the pane, like session:answer), and the attach
// handoff of a staged upload (a write into the project, like
// remote:readJsonUpload's handoff).
describe("terminal chat view policy", () => {
  it.each([
    ["terminal:claudeView", "read"],
    ["terminal:answer", "input"],
    ["terminal:attachUpload", "mutate"],
  ] as const)("lets a phone call %s, classified %s", (channel, effect) => {
    expect(isRemoteAllowed(channel)).toBe(true);
    expect(REMOTE_EFFECT[channel]).toBe(effect);
  });

  it("classifies them like their session/upload counterparts", () => {
    expect(REMOTE_EFFECT["terminal:claudeView"]).toBe(REMOTE_EFFECT["session:transcript"]);
    expect(REMOTE_EFFECT["terminal:answer"]).toBe(REMOTE_EFFECT["session:answer"]);
    expect(REMOTE_EFFECT["terminal:attachUpload"]).toBe(REMOTE_EFFECT["remote:readJsonUpload"]);
  });
});

describe("access:* policy", () => {
  it("lets a phone read project access", () => {
    expect(isRemoteAllowed("access:list")).toBe(true);
    expect(REMOTE_EFFECT["access:list"]).toBe("read");
    expect(auditPolicyFor("access:list", () => false)).toBe("never");
  });

  it("keeps changing it on the laptop", () => {
    expect(isRemoteAllowed("access:set")).toBe(false);
    expect(Object.hasOwn(REMOTE_EFFECT, "access:set")).toBe(false);
  });
});

describe("copy:* and sessionCopy:* policy", () => {
  const channels = Object.values(INVOKE_CHANNELS).filter((channel) =>
    /^(copy|sessionCopy):/.test(channel),
  );

  it("lets the phone app reach all of them; the services check the rest", () => {
    expect(channels).toHaveLength(25);
    for (const channel of channels) expect(isRemoteAllowed(channel)).toBe(true);
  });

  it("audits mutations, and one line for a whole chunked transfer", () => {
    for (const channel of ["copy:offer", "copy:receiveFinish", "copy:take", "copy:remove"]) {
      expect(auditPolicyFor(channel, () => false)).toBe("always");
    }
    for (const channel of ["copy:receiveAppend", "sessionCopy:receiveAppend"]) {
      expect(auditPolicyFor(channel, () => false)).toBe("first-per-key");
    }
    expect(auditPolicyFor("copy:read", () => false)).toBe("never");
  });
});

describe("awake:* policy", () => {
  it("lets a phone read the keep-awake status", () => {
    expect(isRemoteAllowed("awake:status")).toBe(true);
    expect(REMOTE_EFFECT["awake:status"]).toBe("read");
  });

  it("lets a phone flip it, audited as a mutation", () => {
    expect(isRemoteAllowed("awake:set")).toBe(true);
    expect(REMOTE_EFFECT["awake:set"]).toBe("mutate");
    expect(auditPolicyFor("awake:set", () => false)).toBe("always");
  });
});

describe("machine:* policy", () => {
  // A machine view is a view over the laptop's own window: never a phone's.
  it.each(["machine:show", "machine:showLocal", "machine:bounds", "machine:close"])(
    "keeps %s desktop-only",
    (channel) => {
      expect(CHANNEL_POLICY[channel as keyof typeof CHANNEL_POLICY]).toBe("desktop-only");
      expect(isRemoteAllowed(channel)).toBe(false);
    },
  );
});

describe("popout:* policy", () => {
  // A pop-out is a window of the laptop's own: never a phone's.
  it.each([
    "popout:open",
    "popout:return",
    "popout:focus",
    "popout:list",
    "popout:employeeMenu",
    "popout:ready",
    "popout:state",
    "popout:handedOver",
    "popout:take",
  ])("keeps %s desktop-only", (channel) => {
    expect(CHANNEL_POLICY[channel as keyof typeof CHANNEL_POLICY]).toBe("desktop-only");
    expect(isRemoteAllowed(channel)).toBe(false);
  });
});

describe("tailnet:peers policy", () => {
  it("lets a phone read the other machines on the tailnet", () => {
    expect(isRemoteAllowed("tailnet:peers")).toBe(true);
    expect(REMOTE_EFFECT["tailnet:peers"]).toBe("read");
  });
});

describe("auditPolicyFor", () => {
  const noBlobs = () => false;
  const isVoiceUpload = (channel: string) => channel === "remote:uploadAudio";

  it("always for a mutate channel", () => {
    expect(auditPolicyFor("git:commit", noBlobs)).toBe("always");
  });

  it("first-per-key for an input channel", () => {
    expect(auditPolicyFor("session:input", noBlobs)).toBe("first-per-key");
  });

  it("never for a read channel", () => {
    expect(auditPolicyFor("projects:list", noBlobs)).toBe("never");
  });

  it("always for a blob channel, regardless of REMOTE_EFFECT", () => {
    expect(auditPolicyFor("remote:uploadAudio", isVoiceUpload)).toBe("always");
  });

  it("never for an unknown channel", () => {
    expect(auditPolicyFor("nope:nope", noBlobs)).toBe("never");
  });

  // Prototype names must not leak through an object lookup.
  it("never for __proto__", () => {
    expect(auditPolicyFor("__proto__", noBlobs)).toBe("never");
  });
});
