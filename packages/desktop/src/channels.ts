import type { PhoneOpenRequest } from "./phone-open.js";
import type { RemoteStatus } from "@jarvis/remote";
import type { NewTabChoice } from "./new-tab-menu.js";
import type { DevToolsDock } from "./browser-host.js";
import type { HostKey } from "./hosted-keys.js";
import type { IpcChannels, RendererApi } from "./ipc.js";
import type { AwakeStatus } from "./keep-awake.js";
import type { MachineViewState } from "./machine-views.js";
import type { ScreenshotOutcome } from "./screenshot.js";
import type { TrackerActionChange, TrackerAlert } from "./tracker-action-events.js";
import type { AiFillEvent } from "./tracker-ai-fill.js";

import type { UpdateState } from "./updater.js";

/**
 * Every channel main pushes to the renderer.
 *
 * `IpcChannels` covers the thirteen that go through the interval wiring.
 * These five are outside it and were never in it, which is exactly the kind
 * of gap that lets a channel be forgotten when a second client is added —
 * so the broadcaster's type is an intersection (`&`) of both: the two sides
 * declare disjoint keys, so this merges them into one type with all 18. Four
 * of the five are sent directly from main.ts; the fifth, "remote:update", is
 * sent from remote-access.ts's `onStatus` instead (main.ts only builds and
 * starts the `RemoteAccess` that sends it). If a key were ever declared on
 * both sides with different payload types, that key would silently collapse
 * to `never` here, and the failure would surface confusingly at a
 * `send`/`local` call site rather than at this definition.
 *
 * Lives here, not in broadcast.ts, so `PayloadOf` below can be built on it
 * directly rather than on `IpcChannels` alone — the five channels outside
 * the interval wiring deserve real adapter types too.
 */
export type PushChannels = IpcChannels & {
  "setup:output": { id: string; chunk: string };
  "docker:log": { tabId: string; chunk: string };
  "workspace:devtoolsDockChosen": DevToolsDock;
  "workspace:devtoolsClosed": string;
  // Main pushes this after the tab menu's own Rename item is clicked (bug
  // 2): the renderer owns the inline rename input, so main only names which
  // chip should start it.
  "workspace:tabRename": string;
  // The "+" menu's choice: main draws the menu, the renderer does the opening.
  "workspace:newTabChosen": NewTabChoice;
  // A key a focused native view swallowed (Cmd+Shift+A, a ringing call's accept/decline); the
  // renderer replays it as a keydown so the existing chord handlers see it.
  "workspace:hostKey": HostKey;
  // Task 8: main pushes this after the tab menu's own Plans item is
  // clicked — the renderer owns every tab's plan panel, so main only names
  // which tab's panel should toggle (the same division of labour
  // workspace:tabRename already follows for Rename).
  "workspace:tabPlans": string;
  // remote-access.ts's `onStatus` — always local to this window (ruling 36).
  // A paired phone never receives this: the wire protocol
  // (packages/remote/src/protocol.ts's ServerMessage) has no message that
  // carries a RemoteStatus, and REMOTE_PUSH_POLICY (remote-push-policy.ts)
  // classifies this channel "desktop-only", so it never reaches
  // remotePushPolicies() for a phone to subscribe to in the first place.
  "remote:update": RemoteStatus;
  // phone-push: the Firebase setup changed (Save, Remove, or Google refusing the key). Carries
  // nothing: Settings and a phone ask again. Forwarded to phones (reliable).
  "remote:pushFirebaseChanged": null;
  // Task 5 (plan panel): a plan file main.ts is watching changed on disk.
  // The payload is the file's own path, never its contents — the same
  // "push says look again" contract turn:new and workspace:update already
  // follow — so the renderer (and, via REMOTE_PUSH_POLICY, a paired phone)
  // re-reads with plansRead/plansComments on receipt.
  "plans:changed": string;
  // This phone only: a program in its Linux asks to open a page or copy a text (phone-open.ts).
  // The app shows it and does neither without a tap.
  "phone:openRequest": PhoneOpenRequest;
  // Reviews (Task 10): the review service's own onChanged — the PR whose
  // state moved, or null for "anything may have" (a pause, a poll). The
  // payload is a key, never comment text; the renderer and a paired phone
  // re-read with reviewsList/reviewsThread on receipt.
  "reviews:changed": string | null;
  // Todos: any change to lists, points, comments or links. No payload; the
  // renderer and a paired phone re-read todosSnapshot on receipt.
  "todos:changed": null;
  // "Move work": a move ended, or the laptop asked for one. No payload; both re-read.
  "move:changed": null;
  // Tracker (Task 9): any write or finished sync cycle. No payload; the window re-reads what it
  // shows. Desktop-only (D10).
  "tracker:changed": null;
  // Tracker P4: an action's stored change, as PT's tracker:action event (its id and new state); the
  // window re-reads the approval queue and conflicts. Desktop-only (D10).
  "tracker:actionChanged": TrackerActionChange;
  // Tracker P4 (D13): an action event that needs the user, for main to show natively (like
  // collab:alert); a click opens Tracker → Approvals on it. Never forwarded to phones.
  "tracker:alert": TrackerAlert;
  // Fill with AI: one log line of the Reading step. flowId lets the window cancel a pending draft;
  // never a token. Desktop-only (D10).
  "tracker:aiFillEvent": AiFillEvent;
  // Main → window: a Tracker notification was clicked; open Approvals on that action id. The
  // window then takes it with trackerTakeOpenApproval, which also covers a click before it listened.
  "tracker:openApproval": string;
  // Keep awake (Task 18): the whole status, after it changes — small, and
  // nothing in it is private; the renderer and a paired phone redraw from it.
  "awake:changed": AwakeStatus;
  // The updater's state (updater.ts), after every change. Local to this
  // window: a phone has no business installing the laptop's app.
  "update:state": UpdateState;
  // Tailnet machines: a machine view's load state (machine-views.ts). Local
  // to this window: the views are this app's own.
  "machine:state": MachineViewState;
  // Pop-outs (popout.ts), all to this host's own windows: the popped tab
  // ids after a change; a request for a terminal tab's layout and drafts
  // (answered with popout:handedOver); a pane to focus in a pop-out.
  "popout:changed": string[];
  "popout:handover": string;
  "popout:focusPane": string;
  // The screenshot button: how a capture ended, to this window only.
  "screenshot:result": ScreenshotOutcome;
};

/**
 * Every RendererApi member that is a request: a method returning a Promise,
 * excluding the `on*` listeners. Derived from the interface rather than
 * listed, so the `satisfies` below can hold the table to it.
 */
export type InvokeKey = {
  [K in keyof RendererApi]: RendererApi[K] extends (...args: never[]) => Promise<unknown>
    ? K extends `on${string}`
      ? never
      : K
    : never;
}[keyof RendererApi];

/** Every RendererApi member that registers a push listener. */
export type PushKey = Extract<keyof RendererApi, `on${string}`>;

/** Every channel string a request can name — the values of INVOKE_CHANNELS.
 *  The dispatch table and the remote policy are both keyed by this, so a
 *  channel added to the table without a policy entry (or the reverse) is a
 *  tsc error, not a runtime surprise. */
export type InvokeChannel = (typeof INVOKE_CHANNELS)[InvokeKey];

/**
 * Method → channel, for every request. `satisfies` is what makes this the
 * single source of truth: `tsc` fails if a method is added to RendererApi
 * without a channel here, and fails if a channel is invented for a method
 * that does not exist. Neither a codegen step nor a runtime check could give
 * that, and this workspace has no bundler to run one in.
 */
export const INVOKE_CHANNELS = {
  checkPrerequisites: "setup:check",
  installPrerequisite: "setup:install",
  // The welcome screen's project finder: reads this machine's home folder (projects-scan.ts).
  scanProjects: "projects:scan",
  send: "input:send",
  // Read-only recovery for a phone that missed a turn:new push while
  // disconnected (M8 ruling 10). Not called by the renderer — it already
  // gets turn:new live — kept here so the channel exists to be reached at
  // all.
  listTurns: "turns:list",
  // I2: the desktop's confirm button for a brain action awaiting the person's yes.
  brainConfirm: "brain:confirm",
  startVoice: "voice:start",
  stopVoice: "voice:stop",
  getHistory: "history:list",
  // Bug 5: a main-process IP-geolocation fallback, called only after
  // navigator.geolocation has already failed in the renderer. Desktop-only
  // (remote-policy.ts) — an outbound request a paired phone must never be
  // able to trigger through the laptop.
  locateByIp: "prayer:locateIp",
  // Bug 7: edits a stored session's summary/project/agentId/model/state on
  // top of what the transcript importer or SessionManager last wrote —
  // see SessionStore.edit's own doc (core/session/types.ts) for why this
  // never touches the row those two maintain.
  editSession: "history:edit",
  listSessions: "sessions:list",
  // A phone or the desktop's own Refresh button asking for a fresh look at
  // the machine, not just Jarvis's own state: re-imports any new
  // transcripts and re-scans the process table for agents running outside
  // Jarvis (process-scan.ts). Resolves once both have run and
  // "sessions:update" has already gone out with the merged result.
  refreshSessions: "sessions:refresh",
  gitChanges: "git:changes",
  gitDiff: "git:diff",
  gitSetStaged: "git:setStaged",
  gitCommit: "git:commit",
  gitBranches: "git:branches",
  gitSwitchBranch: "git:switchBranch",
  gitPull: "git:pull",
  gitPush: "git:push",
  gitPullRequest: "git:pullRequest",
  gitWorktree: "git:worktree",
  gitMergeWorktree: "git:mergeWorktree",
  gitRemoveWorktree: "git:removeWorktree",
  getSessionLog: "session:log",
  sessionSnapshot: "session:snapshot",
  getSessionTranscript: "session:transcript",
  resumeSession: "session:resume",
  sendSessionInput: "session:input",
  resizeSession: "session:resize",
  setVoiceTarget: "voice:target",
  refreshProviders: "providers:refresh",
  sessionPrompt: "session:prompt",
  answerSession: "session:answer",
  usageHistory: "usage:history",
  openTab: "workspace:open",
  closeTab: "workspace:close",
  activateTab: "workspace:activate",
  renameTab: "workspace:rename",
  setTabUi: "workspace:ui",
  moveTab: "workspace:move",
  navigateTab: "workspace:navigate",
  tabBack: "workspace:back",
  tabForward: "workspace:forward",
  tabReload: "workspace:reload",
  setWorkspaceBounds: "workspace:bounds",
  setDevTools: "workspace:devtools",
  setDevToolsBounds: "workspace:devtoolsBounds",
  setDevToolsDock: "workspace:devtoolsDock",
  showDevToolsDockMenu: "workspace:devtoolsDockMenu",
  // Bug 2: a native Electron context menu (Rename/Reload/Close) rather than
  // a DOM popover — a hosted tab's WebContentsView paints above the
  // renderer regardless of any popover, so the old DOM menu had to be sunk
  // under it and immediately vanished. [tabId, x, y]; x/y are the click's
  // own clientX/clientY, so the menu opens where the user right-clicked.
  tabMenu: "workspace:tabMenu",
  // The project tree's "+": native, like tabMenu above. [project, items, x, y].
  newTabMenu: "workspace:newTabMenu",
  setWorkspaceVisible: "workspace:visible",
  hideAllTabs: "workspace:hideAll",
  requestPictureInPicture: "workspace:pip",
  workspaceSnapshot: "workspace:snapshot",
  terminalPanes: "terminal:panes",
  openEditor: "editor:open",
  editorRoots: "editor:roots",
  openDatabase: "database:open",
  openCluster: "cluster:open",
  clusterNames: "cluster:names",
  openChat: "chat:open",
  chatNames: "chat:names",
  claudeNames: "claude:names",
  repositoryTools: "repository:tools",
  openClaude: "claude:open",
  openTerminal: "terminal:open",
  suggestCompletions: "terminal:suggest",
  terminalHistory: "terminal:history",
  listTerminalDir: "terminal:listDir",
  openTerminalFile: "terminal:openFile",
  openTerminalFolder: "terminal:openFolder",
  createTerminalEntry: "terminal:createEntry",
  renameTerminalEntry: "terminal:renameEntry",
  trashTerminalEntry: "terminal:trashEntry",
  terminalSettings: "terminal:settings",
  terminalWorkflows: "terminal:workflows",
  terminalAi: "terminal:ai",
  terminalChips: "terminal:chips",
  attachTerminal: "terminal:attach",
  terminalSnapshot: "terminal:snapshot",
  terminalClaudeView: "terminal:claudeView",
  terminalAnswer: "terminal:answer",
  terminalAttention: "terminal:attention",
  terminalAgentView: "terminal:agentView",
  terminalAgentAnswer: "terminal:agentAnswer",
  terminalAgentSend: "terminal:agentSend",
  terminalAgentChat: "terminal:agentChat",
  terminalAgentStop: "terminal:agentStop",
  terminalAgentMode: "terminal:agentMode",
  terminalAgentCommand: "terminal:agentCommand",
  terminalAgentCommands: "terminal:agentCommands",
  terminalAgentFiles: "terminal:agentFiles",
  terminalAgentAttach: "terminal:agentAttach",
  terminalAgentOpenFile: "terminal:agentOpenFile",
  terminalDictateStart: "terminal:dictateStart",
  terminalDictateKeep: "terminal:dictateKeep",
  terminalDictateFinish: "terminal:dictateFinish",
  terminalDictateCancel: "terminal:dictateCancel",
  officeActivity: "office:activity",
  officeViewing: "office:viewing",
  officeScreen: "office:screen",
  // Electron-bound (the page's view): a still of a hosted page.
  officePageShot: "office:pageShot",
  // Electron-bound and desktop-only: the topbar screenshot button. The menu
  // is native; the PNG stays in main and is saved by its opaque id.
  showScreenshotMenu: "screenshot:menu",
  saveScreenshot: "screenshot:save",
  terminalAttachUpload: "terminal:attachUpload",
  sendTerminalInput: "terminal:input",
  resizeTerminal: "terminal:resize",
  splitTerminal: "terminal:split",
  closeTerminalPane: "terminal:closePane",
  // M10 Task 4: a slow block's own duration/exit code, reported so the
  // laptop can decide whether to push — never the command itself.
  reportCommandFinished: "terminal:commandFinished",
  openDockerTab: "docker:open",
  openRoomTab: "room:open",
  dockerNames: "docker:names",
  dockerView: "docker:view",
  dockerContainers: "docker:containers",
  dockerStart: "docker:start",
  dockerStop: "docker:stop",
  dockerRestart: "docker:restart",
  dockerComposeUp: "docker:composeUp",
  dockerComposeDown: "docker:composeDown",
  dockerShell: "docker:shell",
  dockerFollow: "docker:follow",
  dockerUnfollow: "docker:unfollow",
  openApiTab: "api:open",
  listApiCollections: "api:collections",
  readApiTree: "api:tree",
  readApiRequest: "api:request",
  saveApiRequest: "api:save",
  sendApiRequest: "api:send",
  apiCurl: "api:curl",
  apiHistory: "api:history",
  clearApiHistory: "api:clearHistory",
  apiCookies: "api:cookies",
  clearApiCookies: "api:clearCookies",
  removeApiCookie: "api:removeCookie",
  apiSettings: "api:settings",
  saveApiSettings: "api:saveSettings",
  createApiRequest: "api:createRequest",
  createApiFolder: "api:createFolder",
  renameApiEntry: "api:rename",
  deleteApiEntry: "api:delete",
  createApiCollection: "api:createCollection",
  saveApiEnvironment: "api:saveEnvironment",
  importPostmanCollection: "api:importPostman",
  listVoices: "voice:list",
  previewVoice: "voice:preview",
  pickFiles: "dialog:pickFiles",
  readJsonFile: "dialog:readJson",
  readJsonUpload: "remote:readJsonUpload",
  listBookmarks: "bookmarks:list",
  addBookmark: "bookmarks:add",
  removeBookmark: "bookmarks:remove",
  setBookmarkPinned: "bookmarks:setPinned",
  renameBookmark: "bookmarks:rename",
  reorderBookmarks: "bookmarks:reorder",
  getSettings: "settings:read",
  saveSettings: "settings:save",
  testAgent: "settings:testAgent",
  restartApp: "settings:restart",
  backgroundStatus: "background:status",
  setBackgroundEnabled: "background:setEnabled",
  restartBackground: "background:restart",
  stopBackgroundNow: "background:stopNow",
  getProjects: "projects:list",
  remoteBindChoices: "remote:bindChoices",
  remoteStatus: "remote:status",
  openRemotePairing: "remote:pair",
  cancelRemotePairing: "remote:cancelPair",
  decideRemotePairing: "remote:decidePair",
  revokeRemoteDevice: "remote:revoke",
  // Phase 0, owner login: the owner account is created and managed only
  // from the laptop — all four are desktop-only (remote-policy.ts).
  ownerStatus: "remote:ownerStatus",
  setOwnerPassword: "remote:setOwnerPassword",
  deletePasskey: "remote:deletePasskey",
  signOutEverywhere: "remote:signOutEverywhere",
  // M10 Task 4: a phone's own Expo push registration — acts only on the
  // authenticated device, never a device id in the arguments.
  registerPush: "remote:registerPush",
  unregisterPush: "remote:unregisterPush",
  // phone-push: the phone's Firebase announce and registration (remote-legal, origin-bound),
  // and the laptop's own Firebase settings (desktop-only: they touch the service-account key).
  pushFirebase: "remote:pushFirebase",
  registerFcm: "remote:registerFcm",
  firebaseInfo: "remote:firebaseInfo",
  firebaseSave: "remote:firebaseSave",
  firebaseTest: "remote:firebaseTest",
  firebaseRemove: "remote:firebaseRemove",
  // Desktop-only: finds Tailscale, reads this machine's own MagicDNS name,
  // and runs `tailscale cert` for it — then writes remote.tls.certPath/
  // keyPath and turns remote.sidecarProxy on, through the same serialized
  // writeConfig queue Settings' own save uses. See tailscale-cert.ts.
  tailscaleCert: "remote:tailscaleCert",
  // Desktop-only: the Settings "Tailscale access" switch (tailnet-switch.ts).
  tailnetEnable: "remote:tailnetEnable",
  tailnetDisable: "remote:tailnetDisable",
  // Task 5 (plan panel): main's own read/write/comment surface for a plan
  // file — reachable from a paired phone exactly like every other
  // remote-legal channel (remote-policy.ts).
  plansList: "plans:list",
  plansRead: "plans:read",
  plansWriteBlock: "plans:writeBlock",
  plansComments: "plans:comments",
  plansAddComment: "plans:addComment",
  plansUpdateComment: "plans:updateComment",
  plansDeleteComment: "plans:deleteComment",
  plansSend: "plans:send",
  // Task 8 (controller ruling): main's webContents deny every
  // target=_blank outright (setWindowOpenHandler), so a plan block's own
  // rendered link has no route to the OS browser without this. Electron-
  // bound (dispatch.ts's ElectronBoundChannel) and desktop-only
  // (remote-policy.ts) — see desktop-only.ts's own handler for the scheme
  // and length gate before shell.openExternal ever runs.
  plansOpenLink: "plans:openLink",
  // Reviews (Task 10): the review service's own surface. Every one but
  // openOnGithub is remote-legal (remote-policy.ts); dispatch.ts checks
  // every argument first regardless of origin.
  reviewsStatus: "reviews:status",
  reviewsList: "reviews:list",
  reviewsThread: "reviews:thread",
  reviewsReply: "reviews:reply",
  reviewsLink: "reviews:link",
  reviewsPause: "reviews:pause",
  reviewsDeliverNow: "reviews:deliverNow",
  reviewsSendReview: "reviews:sendReview",
  reviewsPostSummary: "reviews:postSummary",
  reviewsPollNow: "reviews:pollNow",
  reviewsPanes: "reviews:panes",
  reviewsRequeue: "reviews:requeue",
  reviewsCancelInstruction: "reviews:cancelInstruction",
  reviewsSubmitReview: "reviews:submitReview",
  reviewsResolveThread: "reviews:resolveThread",
  reviewsCheckout: "reviews:checkout",
  // Desktop-only: opens the PR in the laptop's own browser.
  reviewsOpenOnGithub: "reviews:openOnGithub",
  // Desktop-only: posts review comments into a fix room as the user.
  reviewsSendFindings: "reviews:sendFindings",
  // Todos: the todo service's surface. Policy per channel in remote-policy.ts;
  // dispatch.ts checks every argument first regardless of origin.
  todosSnapshot: "todos:snapshot",
  todosDetail: "todos:detail",
  todosCreateList: "todos:createList",
  todosRenameList: "todos:renameList",
  todosDeleteList: "todos:deleteList",
  todosQuickAdd: "todos:quickAdd",
  todosAddPoint: "todos:addPoint",
  todosUpdatePoint: "todos:updatePoint",
  todosDeletePoint: "todos:deletePoint",
  todosAddComment: "todos:addComment",
  todosEditComment: "todos:editComment",
  todosDeleteComment: "todos:deleteComment",
  todosLink: "todos:link",
  todosUnlink: "todos:unlink",
  todosPointsForSession: "todos:pointsForSession",
  todosShare: "todos:share",
  todosAssign: "todos:assign",
  todosMakeOwner: "todos:makeOwner",
  todosUnshare: "todos:unshare",
  todosFromMessage: "todos:fromMessage",
  todosShareTargets: "todos:shareTargets",
  todosSync: "todos:sync",
  // Desktop-only: the laptop's Sync screen.
  todosSyncReport: "todos:syncReport",
  // Tracker (Task 9): one channel per TrackerService method, all desktop-only (D10).
  trackerGetSettings: "tracker:getSettings",
  trackerUpdateSettings: "tracker:updateSettings",
  trackerListAccountProfiles: "tracker:listAccountProfiles",
  trackerFindAccountProfile: "tracker:findAccountProfile",
  trackerAddAccountProfile: "tracker:addAccountProfile",
  trackerUpdateAccountProfile: "tracker:updateAccountProfile",
  trackerRemoveAccountProfile: "tracker:removeAccountProfile",
  trackerListGhAccounts: "tracker:listGhAccounts",
  trackerSetProfileToken: "tracker:setProfileToken",
  trackerClearProfileToken: "tracker:clearProfileToken",
  trackerHasProfileToken: "tracker:hasProfileToken",
  trackerCheckRepositoryAccess: "tracker:checkRepositoryAccess",
  trackerGetRepositoryAccessCheck: "tracker:getRepositoryAccessCheck",
  trackerFailingChecks: "tracker:failingChecks",
  trackerRerunFailedChecks: "tracker:rerunFailedChecks",
  claudeSessionOpen: "claudeSession:open",
  trackerDisableRepository: "tracker:disableRepository",
  trackerListRepositories: "tracker:listRepositories",
  trackerFindRepository: "tracker:findRepository",
  trackerAddRepository: "tracker:addRepository",
  trackerUpdateRepository: "tracker:updateRepository",
  trackerSetRepositoryEnvironments: "tracker:setRepositoryEnvironments",
  trackerRemoveRepository: "tracker:removeRepository",
  trackerGetMirrorStatus: "tracker:getMirrorStatus",
  trackerListRepositoryBranches: "tracker:listRepositoryBranches",
  trackerInspectGitHubRepository: "tracker:inspectGitHubRepository",
  trackerGetSyncStatus: "tracker:getSyncStatus",
  trackerGetAllSyncStatus: "tracker:getAllSyncStatus",
  trackerListPullRequests: "tracker:listPullRequests",
  trackerListWorkspaces: "tracker:listWorkspaces",
  trackerGetDefaultWorkspaceId: "tracker:getDefaultWorkspaceId",
  trackerCreateWorkspace: "tracker:createWorkspace",
  trackerRenameWorkspace: "tracker:renameWorkspace",
  trackerGetWorkspaceContents: "tracker:getWorkspaceContents",
  trackerDeleteWorkspace: "tracker:deleteWorkspace",
  trackerLinkWorkspaceProject: "tracker:linkWorkspaceProject",
  trackerSetUpProjectTracker: "tracker:setUpProjectTracker",
  trackerApplyTrackerDrafts: "tracker:applyTrackerDrafts",
  trackerAiFillProjects: "tracker:aiFillProjects",
  trackerAiFillDraft: "tracker:aiFillDraft",
  trackerAiFillRevise: "tracker:aiFillRevise",
  trackerAiFillCancel: "tracker:aiFillCancel",
  trackerGhStatus: "tracker:ghStatus",
  trackerResolveWorkspace: "tracker:resolveWorkspace",
  trackerListEnvironments: "tracker:listEnvironments",
  trackerUpdateEnvironments: "tracker:updateEnvironments",
  trackerRenameEnvironment: "tracker:renameEnvironment",
  trackerListTrackedBranches: "tracker:listTrackedBranches",
  trackerGetChangeSet: "tracker:getChangeSet",
  trackerGetBranchPresence: "tracker:getBranchPresence",
  trackerGetChangeSetWithPresence: "tracker:getChangeSetWithPresence",
  trackerListFeatures: "tracker:listFeatures",
  trackerGetFeature: "tracker:getFeature",
  trackerFindFeature: "tracker:findFeature",
  trackerGetFeatureWorkspace: "tracker:getFeatureWorkspace",
  trackerListUnassigned: "tracker:listUnassigned",
  trackerListSuggestions: "tracker:listSuggestions",
  trackerCreateFeature: "tracker:createFeature",
  trackerUpdateFeature: "tracker:updateFeature",
  trackerLink: "tracker:link",
  trackerUnlink: "tracker:unlink",
  trackerAcceptSuggestion: "tracker:acceptSuggestion",
  trackerDismissSuggestion: "tracker:dismissSuggestion",
  trackerArchiveFeature: "tracker:archiveFeature",
  trackerGetMatrix: "tracker:getMatrix",
  trackerGetMatrixSnapshot: "tracker:getMatrixSnapshot",
  trackerGetFeatureStatus: "tracker:getFeatureStatus",
  trackerListNeedsAttention: "tracker:listNeedsAttention",
  trackerCountNeedsAttention: "tracker:countNeedsAttention",
  trackerListCleanup: "tracker:listCleanup",
  trackerCompareEnvironments: "tracker:compareEnvironments",
  trackerSetHold: "tracker:setHold",
  trackerReleaseHold: "tracker:releaseHold",
  // P4: plans, approvals, conflicts, the activity log, the overrides and the cleanup reads.
  trackerListActions: "tracker:listActions",
  trackerGetAction: "tracker:getAction",
  trackerGetPlan: "tracker:getPlan",
  trackerPlanAction: "tracker:planAction",
  trackerConfirmPlan: "tracker:confirmPlan",
  trackerApproveAction: "tracker:approveAction",
  trackerOverrideGuard: "tracker:overrideGuard",
  trackerRejectAction: "tracker:rejectAction",
  trackerListActionConflicts: "tracker:listActionConflicts",
  trackerListConflictDetails: "tracker:listConflictDetails",
  trackerAbortConflict: "tracker:abortConflict",
  trackerListActivity: "tracker:listActivity",
  trackerGetApprovalOverrides: "tracker:getApprovalOverrides",
  trackerUpdateApprovalOverrides: "tracker:updateApprovalOverrides",
  trackerCheckBranchDeletions: "tracker:checkBranchDeletions",
  trackerListDeletedBranches: "tracker:listDeletedBranches",
  // Main's own (a clicked approval notification), never the core's: electron-bound.
  trackerTakeOpenApproval: "tracker:takeOpenApproval",
  trackerRefresh: "tracker:refresh",
  trackerExportDefinitions: "tracker:exportDefinitions",
  trackerImportDefinitions: "tracker:importDefinitions",
  // Keep awake (Task 18, keep-awake.ts): both remote-legal — a phone may
  // read it and flip it; idleSeconds changes only through Settings' save.
  awakeStatus: "awake:status",
  setAwake: "awake:set",
  // Tailnet machines (tailnet-peers.ts): the other Jarvis machines this
  // core found on the tailnet. Remote-legal: a read.
  tailnetPeers: "tailnet:peers",
  // The browser in the phone's own Linux (phone-browser.ts). Only the phone's app gets an answer.
  phoneBrowserOpen: "phoneBrowser:open",
  phoneBrowserFrame: "phoneBrowser:frame",
  phoneBrowserNavigate: "phoneBrowser:navigate",
  phoneBrowserHistory: "phoneBrowser:history",
  phoneBrowserTab: "phoneBrowser:tab",
  phoneBrowserTap: "phoneBrowser:tap",
  phoneBrowserScroll: "phoneBrowser:scroll",
  phoneBrowserText: "phoneBrowser:text",
  phoneBrowserKey: "phoneBrowser:key",
  phoneBrowserDialog: "phoneBrowser:dialog",
  phoneBrowserFiles: "phoneBrowser:files",
  phoneBrowserUpload: "phoneBrowser:upload",
  phoneBrowserKeep: "phoneBrowser:keep",
  phoneBrowserStop: "phoneBrowser:stop",
  phoneBrowserClear: "phoneBrowser:clear",
  // Project access (config.ts's `access:`): a phone reads it, only the
  // laptop changes it.
  listProjectAccess: "access:list",
  setProjectAccess: "access:set",
  // Moving projects and finished Claude conversations between the laptop's
  // core and the phone's (project-copy.ts, session-copy.ts).
  copyInfo: "copy:info",
  copyOffer: "copy:offer",
  copyRead: "copy:read",
  copyClose: "copy:close",
  copyReceiveBegin: "copy:receiveBegin",
  copyReceiveAppend: "copy:receiveAppend",
  copyReceiveFinish: "copy:receiveFinish",
  copyReceiveCancel: "copy:receiveCancel",
  copyArrived: "copy:arrived",
  copyFileDiff: "copy:fileDiff",
  copyTake: "copy:take",
  copyDiscard: "copy:discard",
  copyConfirm: "copy:confirm",
  copyRemove: "copy:remove",
  copyAccounts: "copy:accounts",
  copyAgents: "copy:agents",
  copySetAccount: "copy:setAccount",
  // People on phone (phone-people.ts): the switch is this computer's window only.
  peopleView: "people:view",
  peopleSetEnabled: "people:setEnabled",
  peopleReclaim: "people:reclaim",
  peopleReplaceIdentity: "people:replaceIdentity",
  alertsIssue: "alerts:issue",
  alertsRevoke: "alerts:revoke",
  peopleExport: "people:export",
  peopleApply: "people:apply",
  peopleRead: "people:read",
  peopleWrite: "people:write",
  peopleState: "people:state",
  peopleMerge: "people:merge",
  peopleCommit: "people:commit",
  peopleHandback: "people:handback",
  peopleTake: "people:take",
  peopleWipe: "people:wipe",
  // Secrets on phone (phone-secrets-channels.ts): the choices are this computer's window only.
  secretsView: "secrets:view",
  secretsSetProject: "secrets:setProject",
  secretsSetSignins: "secrets:setSignins",
  secretsForget: "secrets:forget",
  secretsSetTerminal: "secrets:setTerminal",
  secretsAccounts: "secrets:accounts",
  secretsManifest: "secrets:manifest",
  secretsRead: "secrets:read",
  secretsAck: "secrets:ack",
  secretsState: "secrets:state",
  secretsPut: "secrets:put",
  secretsDrop: "secrets:drop",
  secretsKeep: "secrets:keep",
  secretsNote: "secrets:note",
  secretsSshKey: "secrets:sshKey",
  // "Build your phone" (phone-parts-*.ts): all but the last two are the laptop's window.
  // iPhone and iPad (apple-device/service.ts): this Mac's window only.
  appleView: "apple:view",
  appleOpen: "apple:open",
  appleInstall: "apple:install",
  appleCancel: "apple:cancel",
  appleForget: "apple:forget",
  appleAutoRenew: "apple:autoRenew",
  // Asked by the app on an iPhone or iPad: switch its Linux on.
  appleWake: "apple:wake",
  phoneSetupView: "phoneSetup:view",
  phoneSetupBuild: "phoneSetup:build",
  phoneSetupSend: "phoneSetup:send",
  phoneSetupCancel: "phoneSetup:cancel",
  partsView: "parts:view",
  partsFind: "parts:find",
  partsSave: "parts:save",
  partsAsk: "parts:ask",
  partsTalk: "parts:talk",
  partsCancel: "parts:cancel",
  partsState: "parts:state",
  partsAccept: "parts:accept",
  // Claude's memory of a project, the same on both machines (phone-memories.ts).
  memoriesList: "memories:list",
  memoriesRead: "memories:read",
  memoriesWrite: "memories:write",
  memoriesBase: "memories:base",
  memoriesSaveBase: "memories:saveBase",
  // The person's own todos, the same on both machines (phone-todos.ts).
  ownTodosList: "ownTodos:list",
  ownTodosRead: "ownTodos:read",
  ownTodosWrite: "ownTodos:write",
  ownTodosBase: "ownTodos:base",
  ownTodosSaveBase: "ownTodos:saveBase",
  ownTodosWaiting: "ownTodos:waiting",
  // "Move work" between the laptop and the phone (work-move.ts).
  movePreview: "move:preview",
  moveHold: "move:hold",
  moveLand: "move:land",
  moveSettle: "move:settle",
  moveOverview: "move:overview",
  moveRestore: "move:restore",
  moveDrop: "move:drop",
  moveAsk: "move:ask",
  moveCancelAsk: "move:cancelAsk",
  moveAsked: "move:asked",
  moveTake: "move:take",
  moveFinish: "move:finish",
  moveReport: "move:report",
  sessionCopyList: "sessionCopy:list",
  sessionCopyOffer: "sessionCopy:offer",
  sessionCopyRead: "sessionCopy:read",
  sessionCopyClose: "sessionCopy:close",
  sessionCopyReceiveBegin: "sessionCopy:receiveBegin",
  sessionCopyReceiveAppend: "sessionCopy:receiveAppend",
  sessionCopyReceiveFinish: "sessionCopy:receiveFinish",
  sessionCopyReceiveCancel: "sessionCopy:receiveCancel",
  // Machine views (machine-views.ts): another machine's web client in a
  // view over this window. Electron-bound and desktop-only.
  showMachine: "machine:show",
  showLocalMachine: "machine:showLocal",
  setMachineBounds: "machine:bounds",
  closeMachine: "machine:close",
  // Pop-outs (popout.ts): a tab in a window of its own. Electron-bound and
  // desktop-only: the windows are this host's.
  popoutOpen: "popout:open",
  popoutReturn: "popout:return",
  popoutFocus: "popout:focus",
  popoutList: "popout:list",
  popoutShowMain: "popout:showMain",
  popoutEmployeeMenu: "popout:employeeMenu",
  popoutReady: "popout:ready",
  popoutReportState: "popout:state",
  popoutHandedOver: "popout:handedOver",
  popoutTakeReturned: "popout:take",
  // The updater (updater.ts). Electron-bound and desktop-only: they act on
  // this app's own install and quit it.
  updateCheck: "update:check",
  updateDownload: "update:download",
  updateCancel: "update:cancel",
  updateCounts: "update:counts",
  updateInstall: "update:install",
  updateSetBetas: "update:setBetas",
  // Desktop-only (Phase 1): opens the browser client in the system
  // browser. Takes no URL — main builds it from the bridge's own status.
  openWebClient: "remote:openWebClient",
  // Collaboration (C0a): GitHub sign-in, invites and contacts. All
  // desktop-only — identity and consent live on the laptop (remote-policy.ts).
  collabStatus: "collab:status",
  collabSignIn: "collab:signIn",
  collabCancelSignIn: "collab:cancelSignIn",
  collabSignOut: "collab:signOut",
  collabMyAvatar: "collab:myAvatar",
  collabAvatarFor: "collab:avatarFor",
  collabCreateInvite: "collab:createInvite",
  collabPreviewInvite: "collab:previewInvite",
  collabAcceptInvite: "collab:acceptInvite",
  collabContacts: "collab:contacts",
  collabSetRole: "collab:setRole",
  collabProjects: "collab:projects",
  collabRemoveContact: "collab:removeContact",
  collabBlock: "collab:block",
  collabUnblock: "collab:unblock",
  // C0b: contact requests and presence (desktop-only until the phone parity task).
  collabRequests: "collab:requests",
  collabApprove: "collab:approve",
  collabDecline: "collab:decline",
  collabPresence: "collab:presence",
  // Beta 2: Settings → Collaboration (connection method, Cloudflare relay, GitHub app, guard).
  // All desktop-only: they change how this laptop is reached and carry the Cloudflare key.
  collabNetwork: "collab:network",
  collabSetNetwork: "collab:setNetwork",
  collabCloudflareSetup: "collab:cloudflareSetup",
  collabCloudflareChoose: "collab:cloudflareChoose",
  collabCloudflareRetest: "collab:cloudflareRetest",
  collabCloudflareRemove: "collab:cloudflareRemove",
  collabTestRelay: "collab:testRelay",
  collabSetClientId: "collab:setClientId",
  collabSetGuard: "collab:setGuard",
  // Beta 2: "Let people find me on GitHub" and Add person → From GitHub. All desktop-only: they
  // publish a card on the owner's GitHub account and carry the gist-scope device-flow code.
  collabDiscovery: "collab:discovery",
  collabSetDiscoverable: "collab:setDiscoverable",
  collabDiscoveryAllow: "collab:discoveryAllow",
  collabDiscoveryCancel: "collab:discoveryCancel",
  collabDiscoveryUpdate: "collab:discoveryUpdate",
  collabGithubPeople: "collab:githubPeople",
  collabGithubConnect: "collab:githubConnect",
  // A1 Task 6: rooms. List and messages are phone-visible reads; join and leave are desktop-only.
  roomsList: "rooms:list",
  roomsJoin: "rooms:join",
  roomsLeave: "rooms:leave",
  roomsMessages: "rooms:messages",
  // B4 Task 5: live co-editing. Status and end are phone-visible; the rest are desktop-only.
  coeditStatus: "coedit:status",
  coeditStart: "coedit:start",
  coeditInvite: "coedit:invite",
  coeditKick: "coedit:kick",
  coeditEnd: "coedit:end",
  coeditJoin: "coedit:join",
  coeditLeave: "coedit:leave",
  coeditOpen: "coedit:open",
  // B3: working together. Cards and approvals reach a phone; sending stays on the laptop.
  workCards: "work:cards",
  workApprove: "work:approve",
  workReject: "work:reject",
  workSendReply: "work:sendReply",
  workRefreshReply: "work:refreshReply",
  workSendMessage: "work:sendMessage",
  workRequest: "work:request",
  workProposeEdit: "work:proposeEdit",
  workShareStart: "work:shareStart",
  workShareStop: "work:shareStop",
  workViewing: "work:viewing",
  workBody: "work:body",
  // B2: calls. Signaling only (media is peer to peer); every one is phone-legal, except that
  // dispatch refuses a phone's call:start to more than one person.
  callStart: "call:start",
  callAccept: "call:accept",
  callDecline: "call:decline",
  callHangup: "call:hangup",
  callSignal: "call:signal",
  callState: "call:state",
  callHandoff: "call:handoff",
  callHandoffDone: "call:handoffDone",
  callMoveRequest: "call:moveRequest",
  callStatus: "call:status",
  callSetDnd: "call:setDnd",
  callTranslate: "call:translate",
  // Beta 2: presence statuses (collab-status.ts). Desktop-only: my status, its message and the
  // automatic reply are set on the laptop; status:activity is the app's idle report (main.ts).
  statusGet: "status:get",
  statusSet: "status:set",
  statusActivity: "status:activity",
  // The Electron host's half (call-media.ts): arming the camera/microphone
  // from a click, and the screen-share picker. Desktop-only.
  callArmMedia: "call:armMedia",
  callScreenSources: "call:screenSources",
  callPickScreen: "call:pickScreen",
  // Beta 2 captions: the speech model's download (whisper-model.ts) and translating one final
  // caption through the user's own Claude (call-translate.ts). Desktop-only.
  callCaptionModelStatus: "call:captionModelStatus",
  callCaptionModelDownload: "call:captionModelDownload",
  callCaptionModelCancel: "call:captionModelCancel",
  callCaptionModelDelete: "call:captionModelDelete",
  callTranslateCaption: "call:translateCaption",
  // B1: people chat and file transfer. createGroup and filesOffer are desktop-only (remote-policy).
  chatList: "chat:list",
  chatMessages: "chat:messages",
  chatSend: "chat:send",
  chatSendToAgent: "chat:sendToAgent",
  chatMarkRead: "chat:markRead",
  chatMarkThreadsRead: "chat:markThreadsRead",
  chatThreads: "chat:threads",
  chatMarkThreadRead: "chat:markThreadRead",
  chatPrThreads: "chat:prThreads",
  chatTaskThreads: "chat:taskThreads",
  chatPrTrack: "chat:prTrack",
  chatPrSetState: "chat:prSetState",
  chatCreateGroup: "chat:createGroup",
  // Beta 2: Slack-style chat. Desktop-only for now (remote-policy); phones keep plain text.
  chatReact: "chat:react",
  chatEdit: "chat:edit",
  chatDelete: "chat:delete",
  chatPin: "chat:pin",
  chatTyping: "chat:typing",
  chatMarkUnread: "chat:markUnread",
  chatSchedule: "chat:schedule",
  chatScheduled: "chat:scheduled",
  chatCancelScheduled: "chat:cancelScheduled",
  chatGifStatus: "chat:gifStatus",
  chatGifSearch: "chat:gifSearch",
  chatGifMedia: "chat:gifMedia",
  collabSetGiphyKey: "collab:setGiphyKey",
  chatPrefs: "chat:prefs",
  chatSetPrefs: "chat:setPrefs",
  chatOfflineCall: "chat:offlineCall",
  inboxDismissedCalls: "inbox:dismissedCalls",
  inboxDismissCall: "inbox:dismissCall",
  // A contact's GitHub photo for a paired phone, served from this laptop's cache (phone-photo.ts).
  collabPhoto: "collab:photo",
  // C3: the Activity log (what notified me): list with a filter, mark read.
  collabActivity: "collab:activity",
  collabActivityRead: "collab:activityRead",
  collabNotifyOnline: "collab:notifyOnline",
  chatViewing: "chat:viewing",
  collabTestNotification: "collab:testNotification",
  filesOfferClip: "files:offerClip",
  filesOfferData: "files:offerData",
  chatArmClip: "chat:armClip",
  filesMedia: "files:media",
  filesOfferUpload: "files:offerUpload",
  filesPick: "files:pick",
  filesOffer: "files:offer",
  filesAccept: "files:accept",
  filesDecline: "files:decline",
  filesList: "files:list",
  // A2: create is desktop-only; post and the task board are phone-visible too (R-A2-2).
  roomsCreate: "rooms:create",
  roomsPost: "rooms:post",
  roomsTasks: "rooms:tasks",
  // PR fix rooms. Only pending and decidePush reach a phone; the rest are this laptop's own.
  fixroomOpenOptions: "fixroom:openOptions",
  fixroomOpen: "fixroom:open",
  fixroomSetMembers: "fixroom:setMembers",
  fixroomJoin: "fixroom:join",
  fixroomDecline: "fixroom:decline",
  fixroomConnectOptions: "fixroom:connectOptions",
  fixroomConnect: "fixroom:connect",
  fixroomDisconnect: "fixroom:disconnect",
  fixroomPending: "fixroom:pending",
  fixroomDecidePush: "fixroom:decidePush",
} as const satisfies Record<InvokeKey, string>;

/** Method → channel, for every push. */
export const PUSH_CHANNELS = {
  onInstallOutput: "setup:output",
  onMetrics: "metrics:update",
  onSessions: "sessions:update",
  onTurn: "turn:new",
  onSpeaking: "voice:speaking",
  onListening: "voice:listening",
  onVoiceHotkeys: "voice:hotkeys",
  onNotice: "voice:notice",
  onChangeCounts: "git:counts",
  onSessionOutput: "session:output",
  onProviders: "providers:update",
  onWorkspace: "workspace:update",
  onDevToolsDockChosen: "workspace:devtoolsDockChosen",
  onDevToolsClosed: "workspace:devtoolsClosed",
  onTerminalData: "terminal:data",
  onTerminalExit: "terminal:exit",
  onTerminalLayout: "terminal:layout",
  onTerminalClaudeViewChanged: "terminal:claudeViewChanged",
  onTerminalAttentionChanged: "terminal:attentionChanged",
  onOfficeChanged: "office:changed",
  onDockerLog: "docker:log",
  onRemoteStatus: "remote:update",
  onTabRename: "workspace:tabRename",
  onNewTabChosen: "workspace:newTabChosen",
  onHostKey: "workspace:hostKey",
  onCollab: "collab:update",
  onCollabRelay: "collab:relay",
  onCollabGithub: "collab:github",
  onRooms: "rooms:update",
  onFixroom: "fixroom:update",
  onCoedit: "coedit:update",
  onWork: "work:update",
  onWorkViewing: "work:viewingUpdate",
  onCall: "call:event",
  onCallCaptionModel: "call:captionModel",
  onStatus: "status:update",
  onChat: "chat:update",
  onChatTyping: "chat:typingUpdate",
  onCollabAlert: "collab:alert",
  onCollabActivity: "collab:activityUpdate",
  onPushFirebaseChanged: "remote:pushFirebaseChanged",
  onChatOpen: "chat:openTarget",
  onTrayOpen: "tray:open",
  onCallNotificationAction: "call:notificationAction",
  onAppFocus: "window:appFocus",
  onSystemClock: "window:systemClock",
  onPlansChanged: "plans:changed",
  onPhoneOpenRequest: "phone:openRequest",
  onReviewsChanged: "reviews:changed",
  onTodosChanged: "todos:changed",
  onMoveChanged: "move:changed",
  onTrackerChanged: "tracker:changed",
  onTrackerActionChanged: "tracker:actionChanged",
  onTrackerAlert: "tracker:alert",
  onTrackerAiFillEvent: "tracker:aiFillEvent",
  onTrackerOpenApproval: "tracker:openApproval",
  onAwakeChanged: "awake:changed",
  onTabPlans: "workspace:tabPlans",
  onUpdateState: "update:state",
  onMachineState: "machine:state",
  onPopoutChanged: "popout:changed",
  onPopoutHandover: "popout:handover",
  onPopoutFocusPane: "popout:focusPane",
  onScreenshotResult: "screenshot:result",
} as const satisfies Record<PushKey, string>;

/**
 * Map a push method key to its channel string, then to the payload type that
 * channel sends. Derived rather than restated so an adapter cannot be
 * annotated with a payload shape its channel never sends — `(payload: never)`
 * could not express that, because parameter contravariance makes every
 * one-argument function assignable to it.
 *
 * Built on `PushChannels`, not `IpcChannels`: every channel `PUSH_CHANNELS`
 * names is one of `PushChannels`'s 18 keys (the assertion below is what
 * guarantees that at compile time), so every one of these 18 adapters gets a
 * real payload type — none of them needs to fall back to `unknown`.
 */
type ChannelOf<K extends PushKey> = (typeof PUSH_CHANNELS)[K];
type PayloadOf<K extends PushKey> =
  ChannelOf<K> extends keyof PushChannels ? PushChannels[ChannelOf<K>] : never;

/**
 * Compile-time proof that `PUSH_CHANNELS`'s values and `PushChannels`'s keys
 * are the same 18 strings, checked in both directions: a channel added to
 * one but not the other fails `tsc` right here rather than surfacing later
 * as a stray `unknown` in `PayloadOf`, or worse, silently at a call site.
 * `AssertTrue<false>` is a type error ("does not satisfy the constraint
 * 'true'"), which is what turns a mismatch into a build failure; the two
 * aliases are exported so `tsc` cannot call them unused and skip evaluating
 * them.
 */
type AssertTrue<T extends true> = T;
type PushChannelValue = (typeof PUSH_CHANNELS)[PushKey];
export type EveryPushChannelHasAPayloadType = AssertTrue<
  PushChannelValue extends keyof PushChannels ? true : false
>;
export type EveryPushChannelsKeyIsSent = AssertTrue<
  keyof PushChannels extends PushChannelValue ? true : false
>;

/**
 * The two listeners whose callback takes two arguments rather than the
 * payload itself. Every other push passes its payload straight through, so
 * the generic loop in preload needs to know only about these. The mapped type
 * ensures each adapter's parameter type matches its channel's actual payload,
 * catching annotation errors at compile time.
 */
// `satisfies`, not `:`, so the inferred type keeps exactly these two keys
// rather than widening to all of PushKey as optional — preload.cts's own
// copy of these two adapters checks its key set against `keyof typeof
// PUSH_ADAPTERS`, and that check is only meaningful if this stays narrow.
export const PUSH_ADAPTERS = {
  onTerminalData: (payload) => [payload.paneKey, payload.chunk],
  onTerminalExit: (payload) => [payload.paneKey, payload.code],
} satisfies { [K in PushKey]?: (payload: PayloadOf<K>) => unknown[] };

/**
 * The argv flag main.ts hands the channel table to preload on. A sandboxed
 * preload (see main.ts's BrowserWindow) can only `require` Electron's own
 * built-ins, never `require("./channels.js")`, so the table has to arrive
 * some other way. preload.cts keeps its own copy of this exact string —
 * it can only `import type` from this file, so it cannot read the constant
 * back from here at runtime.
 */
export const CHANNELS_ARG_PREFIX = "--jarvis-channels=";

/**
 * The `additionalArguments` entries carrying INVOKE_CHANNELS and
 * PUSH_CHANNELS to preload, JSON-encoded as one argv string — the same path
 * `--jarvis-first-run` already uses, since the renderer needs both while it
 * is deciding what to draw, before any round trip could answer. A pure,
 * Electron-free function so main.ts's window construction stays testable
 * without a BrowserWindow.
 */
export function preloadChannelArgs(): string[] {
  return [
    `${CHANNELS_ARG_PREFIX}${JSON.stringify({ invoke: INVOKE_CHANNELS, push: PUSH_CHANNELS })}`,
  ];
}
