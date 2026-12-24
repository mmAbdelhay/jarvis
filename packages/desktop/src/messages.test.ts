import { describe, expect, it } from "vitest";
import { PREREQUISITES } from "@jarvis/platform";
import { REMOTE_ERROR_CODES, type RemoteErrorCode } from "@jarvis/remote";
import { AUTH_CHANNELS, type AuthChannel, PUSH_KINDS } from "@jarvis/wire";
import { errorMessage, isWayland, MESSAGES } from "./messages.js";

// Important 9: main.ts must not carry an English-only lane of user-facing
// strings beside @jarvis/core's bilingual MESSAGES table — every string a
// person can see or hear must survive Arabic.
describe("MESSAGES", () => {
  it("says the tray's counts in both languages", () => {
    const en = MESSAGES.tray("en");
    const ar = MESSAGES.tray("ar");
    expect(en.agents(2, 1)).toBe("2 working, 1 waiting for you");
    expect(en.agents(2, 0)).toBe("2 working");
    expect(en.agents(0, 1)).toBe("1 waiting for you");
    expect(en.unread(99)).toBe("99 unread");
    expect(en.unread(100)).toBe("99+ unread");
    expect(en.tooltip(0)).toBe("Jarvis");
    expect(en.tooltip(3)).toBe("Jarvis: 3 unread");
    for (const key of ["open", "setStatus", "outOfOffice", "settings", "quit"] as const) {
      expect(ar[key]).not.toBe(en[key]);
      expect(ar[key]).toMatch(/[\u0600-\u06ff]/);
    }
    expect(ar.agents(2, 1)).toMatch(/2.*1/);
    expect(ar.unread(100)).toContain("99+");
  });

  it("localises settings-save, menu, block, and every prayer string", () => {
    const unary = [
      MESSAGES.settingsSavedLive,
      MESSAGES.settingsSavedRestart,
      MESSAGES.reloadJarvis,
      MESSAGES.deleteBlock,
      MESSAGES.deleteBlockTitle,
      MESSAGES.prayerHeading,
      MESSAGES.prayerShow,
      MESSAGES.prayerLatitude,
      MESSAGES.prayerLongitude,
      MESSAGES.prayerUseLocation,
      MESSAGES.prayerLocationNote,
      MESSAGES.prayerNotifyBefore,
      MESSAGES.prayerNotifyBeforeMinutes,
      MESSAGES.prayerNotifyAtTime,
      MESSAGES.prayerAlexandria,
      MESSAGES.prayerCustomLocation,
      MESSAGES.prayerUnavailable,
      MESSAGES.prayerLocating,
      MESSAGES.prayerCurrentLocation,
      MESSAGES.renameTab,
      MESSAGES.tabRenameHint,
      MESSAGES.tabMenuRename,
      MESSAGES.tabMenuReload,
      MESSAGES.tabMenuClose,
      MESSAGES.tabMenuPlans,
      MESSAGES.planPanelToggle,
      MESSAGES.agentSwitchLabel,
      MESSAGES.agentChatTab,
      MESSAGES.agentTermTab,
      MESSAGES.agentChatFeedLabel,
      MESSAGES.agentChatEmpty,
      MESSAGES.agentChatWorking,
      MESSAGES.agentChatQuestionLabel,
      MESSAGES.agentChatComposer,
      MESSAGES.agentChatSend,
      MESSAGES.agentChatModeDefault,
      MESSAGES.agentChatModeAuto,
      MESSAGES.agentChatModePlan,
      MESSAGES.agentChatModeAcceptEdits,
      MESSAGES.agentChatSendPrompt,
      MESSAGES.agentChatSendGone,
      MESSAGES.agentChatSendInvalid,
      MESSAGES.agentChatSendFailed,
      MESSAGES.agentChatAnswerGone,
      MESSAGES.agentChatAnswerChanged,
      MESSAGES.agentChatNeedsTerm,
      MESSAGES.agentChatNeedsTermButton,
      MESSAGES.officeLounge,
      MESSAGES.officeAnAgent,
      MESSAGES.officePreviewUnavailable,
      MESSAGES.officePreviewAsleep,
      MESSAGES.officePreviewScreen,
      MESSAGES.unknownAgent,
      MESSAGES.cannotEditLiveSessionState,
      MESSAGES.trackerUnavailable,
    ];
    for (const message of unary) expect(message("ar")).not.toBe(message("en"));
    expect(MESSAGES.officeHandTitle("x", "ar")).not.toBe(MESSAGES.officeHandTitle("x", "en"));
    expect(MESSAGES.prayerDenied("Alexandria", "ar")).not.toBe(
      MESSAGES.prayerDenied("Alexandria", "en"),
    );
    expect(MESSAGES.prayerNext("Fajr", "2h", "ar")).not.toBe(
      MESSAGES.prayerNext("Fajr", "2h", "en"),
    );
    expect(MESSAGES.prayerNow("Fajr", "ar")).not.toBe(MESSAGES.prayerNow("Fajr", "en"));
    expect(MESSAGES.prayerTitle("Alexandria", "Fajr", "ar")).not.toBe(
      MESSAGES.prayerTitle("Alexandria", "Fajr", "en"),
    );
    expect(MESSAGES.prayerName("Fajr", "ar")).not.toBe(MESSAGES.prayerName("Fajr", "en"));
    expect(MESSAGES.prayerDuration(1, 2, "ar")).not.toBe(MESSAGES.prayerDuration(1, 2, "en"));
  });
  it("renders the hotkey collision message in English", () => {
    expect(MESSAGES.hotkeyCollision("Alt+Space", "en")).toContain("Alt+Space");
    expect(MESSAGES.hotkeyCollision("Alt+Space", "en")).toContain("shortcut");
  });

  it("renders the hotkey collision message in Arabic", () => {
    const text = MESSAGES.hotkeyCollision("Alt+Space", "ar");
    expect(text).toContain("Alt+Space");
    expect(text).toContain("اختصار");
  });

  it("renders the recording-failed message in both languages", () => {
    expect(MESSAGES.recordingFailed("spawn ffmpeg ENOENT", "en")).toContain("spawn ffmpeg ENOENT");
    expect(MESSAGES.recordingFailed("spawn ffmpeg ENOENT", "ar")).toContain("spawn ffmpeg ENOENT");
    expect(MESSAGES.recordingFailed("x", "ar")).toContain("تسجيل");
  });

  // M12 Task 7 (ruling 10, "voice leak"): no detail argument any more — a
  // desktop-origin transcription failure's own detail never reaches
  // turn:new, which every subscribed client (remote-paired phones
  // included) can see.
  it("renders the transcription-failed message in both languages, non-empty, distinct and detail-free", () => {
    const en = MESSAGES.transcriptionFailed("en");
    const ar = MESSAGES.transcriptionFailed("ar");
    expect(en).not.toBe("");
    expect(ar).not.toBe("");
    expect(en).not.toBe(ar);
    expect(ar).toContain("تحويل الصوت");
  });

  it("renders the nothing-heard notice in both languages, non-empty and distinct", () => {
    const en = MESSAGES.nothingHeard("en");
    const ar = MESSAGES.nothingHeard("ar");
    expect(en).not.toBe("");
    expect(ar).not.toBe("");
    expect(en).not.toBe(ar);
  });

  // Ruling 17: generic on purpose — never contains the laptop-side detail.
  it("renders the voice-turn-failed message in both languages, with no detail argument", () => {
    const en = MESSAGES.voiceTurnFailed("en");
    const ar = MESSAGES.voiceTurnFailed("ar");
    expect(en).not.toBe("");
    expect(ar).not.toBe("");
    expect(en).not.toBe(ar);
  });

  // The personal browser's three strings: the name in the project
  // selector, the reason its project-directory tools are dead, and the
  // Picture-in-Picture button's tooltip. Bilingual like everything else —
  // the selector label especially, since it sits beside project names the
  // user chose themselves.
  describe("the personal browser", () => {
    it("names itself in both languages", () => {
      expect(MESSAGES.personalProject("en")).toBe("Personal");
      expect(MESSAGES.personalProject("ar")).toBe("شخصي");
    });

    it("says why the project tools are unavailable, in both languages", () => {
      expect(MESSAGES.personalHasNoDirectory("en")).toMatch(/folder|directory/i);
      expect(MESSAGES.personalHasNoDirectory("ar")).toContain("مجلد");
    });

    it("labels the picture-in-picture button in both languages", () => {
      expect(MESSAGES.pictureInPicture("en")).toMatch(/float|picture/i);
      expect(MESSAGES.pictureInPicture("ar")).toContain("فيديو");
    });
  });

  // Cheap fix: app.ts's history-count badge previously read
  // `${sessions.length} sessions` unconditionally, printing "1 sessions".
  describe("sessionsCount", () => {
    it("uses the singular English noun for exactly one session", () => {
      expect(MESSAGES.sessionsCount(1, "en")).toBe("1 session");
    });

    it("uses the plural English noun for zero or more than one session", () => {
      expect(MESSAGES.sessionsCount(0, "en")).toBe("0 sessions");
      expect(MESSAGES.sessionsCount(2, "en")).toBe("2 sessions");
      expect(MESSAGES.sessionsCount(11, "en")).toBe("11 sessions");
    });

    // MSA counted nouns: 0 uses the plural noun with "no", 1 and 2 have
    // dedicated singular/dual forms, 3-10 take the plural noun, and 11+
    // reverts to the singular noun — none of which is English's simple
    // one/many split.
    it("follows Arabic's singular/dual/plural counted-noun forms", () => {
      expect(MESSAGES.sessionsCount(0, "ar")).toBe("لا جلسات");
      expect(MESSAGES.sessionsCount(1, "ar")).toBe("جلسة واحدة");
      expect(MESSAGES.sessionsCount(2, "ar")).toBe("جلستان");
      expect(MESSAGES.sessionsCount(5, "ar")).toBe("5 جلسات");
      expect(MESSAGES.sessionsCount(11, "ar")).toBe("11 جلسة");
    });
  });
});

// arabicFilesCount sits in a *governed* position (mudaf ilayhi of the verbal
// noun "حفظ", an iḍāfa) rather than arabicSessionsCount's standalone-label
// position, so it must not share arabicSessionsCount's table: the dual is
// genitive (ملفين), not nominative (ملفان). Every count is asserted here so
// a future re-merge of the two tables gets caught.
describe("commitButtonLabel", () => {
  it("uses the singular/plural English noun, including at zero", () => {
    expect(MESSAGES.commitButtonLabel(0, "en")).toBe("Commit 0 files");
    expect(MESSAGES.commitButtonLabel(1, "en")).toBe("Commit 1 file");
    expect(MESSAGES.commitButtonLabel(2, "en")).toBe("Commit 2 files");
  });

  it("says just the bare verb at zero, since there is no noun for it to govern", () => {
    expect(MESSAGES.commitButtonLabel(0, "ar")).toBe("حفظ");
  });

  it("uses the genitive dual (ملفين), not the nominative dual (ملفان)", () => {
    expect(MESSAGES.commitButtonLabel(2, "ar")).toBe("حفظ ملفين");
  });

  it("follows Arabic's singular/3-10-plural/11+ counted-noun forms for the rest", () => {
    expect(MESSAGES.commitButtonLabel(1, "ar")).toBe("حفظ ملف واحد");
    expect(MESSAGES.commitButtonLabel(3, "ar")).toBe("حفظ 3 ملفات");
    expect(MESSAGES.commitButtonLabel(11, "ar")).toBe("حفظ 11 ملفًا");
  });
});

describe("pathBranchSeparator", () => {
  it("renders in both languages", () => {
    expect(MESSAGES.pathBranchSeparator("en")).toBe("on");
    expect(MESSAGES.pathBranchSeparator("ar")).toBe("على");
  });
});

describe("unknownSession", () => {
  it("names the session id at the tail in both languages", () => {
    expect(MESSAGES.unknownSession("s1", "ar").endsWith("s1")).toBe(true);
    expect(MESSAGES.unknownSession("s1", "en").endsWith("s1")).toBe(true);
  });

  // MINOR finding on Task 10's review: sessionId is renderer-supplied and
  // was echoed back unbounded.
  it("caps an unbounded sessionId instead of echoing it in full", () => {
    const huge = "x".repeat(10_000);
    const text = MESSAGES.unknownSession(huge, "en");
    expect(text.length).toBeLessThan(200);
    expect(text).not.toContain(huge);
  });
});

describe("remoteErrorText", () => {
  it("is non-empty and distinct between languages for every wire error code", () => {
    // Iterates @jarvis/remote's own REMOTE_ERROR_CODES rather than a hand
    // list, so a code added to the wire protocol without a translation here
    // fails this test rather than shipping an English-only (or silently
    // missing) sentence.
    for (const code of REMOTE_ERROR_CODES) {
      const en = MESSAGES.remoteErrorText(code, "en");
      const ar = MESSAGES.remoteErrorText(code, "ar");
      expect(en.length).toBeGreaterThan(0);
      expect(ar.length).toBeGreaterThan(0);
      expect(en).not.toBe(ar);
    }
  });
});

describe("remoteAuthErrorText (D9)", () => {
  it("words each auth refusal for what happened, in both languages", () => {
    const en = (channel: AuthChannel, code: RemoteErrorCode) =>
      MESSAGES.remoteAuthErrorText(channel, code, "en");
    expect(en("auth:login", "forbidden")).toBe("Wrong password.");
    expect(en("auth:passkeyRegisterBegin", "forbidden")).toBe("Wrong password.");
    expect(en("auth:refresh", "forbidden")).toBe("You were signed out. Log in again.");
    expect(en("auth:resume", "forbidden")).toBe("Your session expired. Log in again.");
    expect(en("auth:passkeyFinish", "forbidden")).toContain("passkey");
    expect(en("auth:login", "rate-limited")).toContain("Try again later");
    for (const channel of AUTH_CHANNELS) {
      for (const code of ["forbidden", "rate-limited"] as const) {
        const english = MESSAGES.remoteAuthErrorText(channel, code, "en");
        const arabic = MESSAGES.remoteAuthErrorText(channel, code, "ar");
        expect(english).toBeDefined();
        expect(arabic).toBeDefined();
        expect(english).not.toBe(arabic);
        expect(english).not.toBe(MESSAGES.remoteErrorText(code, "en"));
      }
    }
  });

  it("leaves the codes whose plain text already fits to remoteErrorText", () => {
    for (const code of ["locked", "bad-request", "internal", "unsupported"] as const) {
      expect(MESSAGES.remoteAuthErrorText("auth:login", code, "en")).toBeUndefined();
    }
  });
});

describe("remote:pair result strings", () => {
  it("are bilingual", () => {
    expect(MESSAGES.remotePairingDisabled("en").length).toBeGreaterThan(0);
    expect(MESSAGES.remotePairingDisabled("ar").length).toBeGreaterThan(0);
    expect(MESSAGES.remotePairingUnavailable("en").length).toBeGreaterThan(0);
    expect(MESSAGES.remotePairingUnavailable("ar").length).toBeGreaterThan(0);
    expect(MESSAGES.remoteRevokeFailed("en").length).toBeGreaterThan(0);
    expect(MESSAGES.remoteRevokeFailed("ar").length).toBeGreaterThan(0);
  });
});

describe("invalidArgument", () => {
  it("renders in both languages without echoing anything back", () => {
    expect(MESSAGES.invalidArgument("en").length).toBeGreaterThan(0);
    expect(MESSAGES.invalidArgument("ar").length).toBeGreaterThan(0);
  });
});

describe("changesShowCurrentState", () => {
  it("names the agent and states the caveat in both languages", () => {
    expect(MESSAGES.changesShowCurrentState("claude-acme", "en")).toBe(
      "This session has ended — what's shown below is the repository's current state, not necessarily claude-acme's work.",
    );
    expect(MESSAGES.changesShowCurrentState("claude-acme", "ar")).toBe(
      "انتهت هذه الجلسة — ما يظهر أدناه هو الحالة الحالية للمستودع، وليس بالضرورة ما كتبه claude-acme.",
    );
  });
});

// Ruling P25: these three notices and core's gitDiffOpenedText
// (packages/core/src/git/messages.ts) describe the same GitFileDiff
// conditions for the same file at the same moment, so diffBinaryFile and
// diffTooLarge reuse gitDiffOpenedText's own wording rather than a second
// vocabulary — asserted here by pinning the exact strings.
describe("diffBinaryFile", () => {
  it("renders in both languages, matching core's gitDiffOpenedText wording", () => {
    expect(MESSAGES.diffBinaryFile("en")).toBe("Binary file — no diff to show.");
    expect(MESSAGES.diffBinaryFile("ar")).toBe("هذا ملف ثنائي ولا يمكن عرض فروقه.");
  });
});

describe("diffTooLarge", () => {
  it("renders in both languages, matching core's gitDiffOpenedText wording", () => {
    expect(MESSAGES.diffTooLarge("en")).toBe("Too large to show a diff for.");
    expect(MESSAGES.diffTooLarge("ar")).toBe("الملف كبير جدًا لعرض الفروق.");
  });

  // Ruling P8: tooLarge and binary describe different facts (never read at
  // all, vs. confirmed not text) and must not share wording.
  it("is worded distinctly from diffBinaryFile in both languages", () => {
    expect(MESSAGES.diffTooLarge("en")).not.toBe(MESSAGES.diffBinaryFile("en"));
    expect(MESSAGES.diffTooLarge("ar")).not.toBe(MESSAGES.diffBinaryFile("ar"));
  });
});

describe("diffNoChanges", () => {
  it("renders in both languages", () => {
    expect(MESSAGES.diffNoChanges("en")).toBe("No changes to show.");
    expect(MESSAGES.diffNoChanges("ar")).toBe("لا توجد تغييرات لعرضها.");
  });
});

describe("errorMessage", () => {
  it("extracts the message from an Error", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
  });

  it("stringifies a non-Error value", () => {
    expect(errorMessage("boom")).toBe("boom");
    expect(errorMessage(42)).toBe("42");
  });
});

describe("provider panel strings", () => {
  it("has an Arabic and an English form for every provider label", () => {
    for (const key of [
      "providersEmpty",
      "capacityLeftLabel",
      "capacityUnsupported",
      "capacityUnavailable",
      "capacityNeverRead",
      "refreshProviders",
    ] as const) {
      expect(MESSAGES[key]("ar")).not.toBe(MESSAGES[key]("en"));
      expect(MESSAGES[key]("ar")).not.toBe("");
    }
  });

  it("states a reset time as a label and a clock value, never as a counted duration", () => {
    const ar = MESSAGES.capacityResetsAt("14:30", "ar");
    expect(ar).toContain("14:30");
    // Ruling P30: no composed counted duration in either language.
    expect(ar).not.toMatch(/ساعات|ساعتين|يومين/);
    expect(MESSAGES.capacityResetsAt("14:30", "en")).toContain("14:30");
  });
});

describe("dashboard core-stage strings", () => {
  it("has an Arabic and an English form for every simple label", () => {
    for (const key of [
      "dashboardProjectsLabel",
      "dashboardFilterPlaceholder",
      "dashboardFilterLabel",
      "dashboardAllSessions",
      "dashboardNodeWaiting",
      "dashboardIdle",
      "dashboardNoProjects",
      "dashboardNoMatches",
      "dashboardNoSessions",
      "dashboardActionTerminal",
      "dashboardActionEditor",
      "dashboardActionBrowser",
      "dashboardActionDocker",
    ] as const) {
      expect(MESSAGES[key]("ar")).not.toBe(MESSAGES[key]("en"));
      expect(MESSAGES[key]("ar")).not.toBe("");
      expect(MESSAGES[key]("en")).not.toBe("");
    }
  });

  it("states running and waiting counts distinctly in both languages", () => {
    expect(MESSAGES.dashboardRunningWaiting(2, 1, "en")).toBe("2 running · 1 waiting");
    expect(MESSAGES.dashboardRunningWaiting(2, 1, "ar")).not.toBe(
      MESSAGES.dashboardRunningWaiting(2, 1, "en"),
    );
  });

  it("counts a node's own running badge distinctly in both languages", () => {
    expect(MESSAGES.dashboardNodeRunning(1, "en")).toBe("1 running");
    expect(MESSAGES.dashboardNodeRunning(1, "ar")).not.toBe(MESSAGES.dashboardNodeRunning(1, "en"));
  });

  it("names an idle node's dirty-file count distinctly in both languages", () => {
    expect(MESSAGES.dashboardIdleDirty(6, "en")).toBe("6 changed");
    expect(MESSAGES.dashboardIdleDirty(6, "ar")).not.toBe(MESSAGES.dashboardIdleDirty(6, "en"));
  });
});

// A hosted app's start is a real wait (measured: 1.9-2.3s warm, up to 21.6s
// for a cold DbGate), so it gets said out loud — in both languages, like
// every other string a person can see.
describe("hosted-app starting strings", () => {
  it("has an Arabic and an English form for each", () => {
    for (const key of ["editorStarting", "databaseStarting"] as const) {
      expect(MESSAGES[key]("ar")).not.toBe(MESSAGES[key]("en"));
      expect(MESSAGES[key]("ar")).not.toBe("");
      expect(MESSAGES[key]("en")).not.toBe("");
    }
    expect(MESSAGES.editorStarting("en")).toBe("Starting the editor…");
    expect(MESSAGES.databaseStarting("en")).toBe("Starting the database browser…");
  });
});

describe("cluster strings", () => {
  it("has both lanes for the cluster messages", () => {
    expect(MESSAGES.clusterUnavailable("en")).toBe("Could not open the cluster browser.");
    expect(MESSAGES.clusterUnavailable("ar")).toContain("عنقود");
    expect(MESSAGES.clusterStarting("en")).toBe("Starting the cluster browser…");
    expect(MESSAGES.clusterStarting("ar")).toContain("عنقود");
    expect(MESSAGES.noClustersConfigured("en")).toBe("No clusters configured for this project.");
    expect(MESSAGES.noClustersConfigured("ar")).toContain("عناقيد");
  });

  it("names AWS login timing out, in both languages", () => {
    expect(MESSAGES.clusterLoginTimedOut("en")).toContain("did not finish in time");
    expect(MESSAGES.clusterLoginTimedOut("ar")).toContain("لم تكتمل");
  });
});

describe("docker messages", () => {
  it("says both why Docker is unavailable, in both languages", () => {
    expect(MESSAGES.dockerNotInstalled("en")).toBe(
      "Docker is not installed, or is not on the shell PATH.",
    );
    expect(MESSAGES.dockerDaemonDown("en")).toBe("The Docker daemon is not running.");
    expect(MESSAGES.dockerNotInstalled("ar")).not.toBe(MESSAGES.dockerNotInstalled("en"));
    expect(MESSAGES.dockerDaemonDown("ar")).not.toBe(MESSAGES.dockerDaemonDown("en"));
  });

  it("names the container in every confirmation", () => {
    expect(MESSAGES.dockerConfirmStop("app", "en")).toContain("app");
    expect(MESSAGES.dockerConfirmRestart("app", "en")).toContain("app");
    expect(MESSAGES.dockerConfirmStop("app", "ar")).toContain("app");
    expect(MESSAGES.dockerConfirmRestart("app", "ar")).toContain("app");
  });

  it("warns that compose down removes containers", () => {
    expect(MESSAGES.dockerConfirmComposeDown("acme", "en")).toBe(
      "Take down the acme stack? This removes its containers.",
    );
    expect(MESSAGES.dockerConfirmComposeDown("acme", "ar")).toContain("acme");
  });

  it("distinguishes nothing configured from nothing composable", () => {
    expect(MESSAGES.dockerNoContainers("en")).toBe("No containers configured for this project");
    expect(MESSAGES.dockerNoComposeProject("en")).toBe(
      "These containers do not belong to a single compose project.",
    );
  });

  it("has an Arabic form for every docker message", () => {
    const both = [
      MESSAGES.dockerNoContainers,
      MESSAGES.dockerUnknownContainer,
      MESSAGES.dockerNoComposeProject,
    ];
    for (const message of both) {
      expect(message("ar")).not.toBe(message("en"));
      expect(message("ar")).not.toBe("");
    }
  });

  // docker:follow's per-device cap (docker-followers.ts,
  // MAX_REMOTE_FOLLOWERS_PER_DEVICE).
  it("dockerFollowLimit is non-empty in both languages and they differ", () => {
    expect(MESSAGES.dockerFollowLimit("en")).not.toBe("");
    expect(MESSAGES.dockerFollowLimit("ar")).not.toBe("");
    expect(MESSAGES.dockerFollowLimit("ar")).not.toBe(MESSAGES.dockerFollowLimit("en"));
  });
});

// The bookmarks sidebar's own strings. The two controls the spec asks for
// (design :240 — a pin on every list row, an unpin on every grid tile) are
// named for a screen reader as well as a pointer, and the renderer never
// builds either string itself.
describe("the bookmarks sidebar", () => {
  it("names the pin and unpin controls in English", () => {
    expect(MESSAGES.pinBookmark("en")).toMatch(/pin/i);
    expect(MESSAGES.unpinBookmark("en")).toMatch(/unpin/i);
  });

  it("says the sidebar toggle shows or hides a sidebar, not a bar", () => {
    expect(MESSAGES.toggleBookmarksSidebar("en")).toMatch(/sidebar/i);
    expect(MESSAGES.toggleBookmarksSidebar("en")).not.toMatch(/bookmarks bar/i);
  });

  it("has an Arabic form for every sidebar message", () => {
    const both = [
      MESSAGES.pinBookmark,
      MESSAGES.unpinBookmark,
      MESSAGES.noEssentials,
      MESSAGES.toggleBookmarksSidebar,
    ];
    for (const message of both) {
      expect(message("ar")).not.toBe(message("en"));
      expect(message("ar")).not.toBe("");
    }
  });
});

describe("isWayland", () => {
  it("recognises a Wayland session by either marker", () => {
    // Neither is universal: XDG_SESSION_TYPE comes from the login manager and
    // some do not set it; WAYLAND_DISPLAY comes from the compositor.
    expect(isWayland({ XDG_SESSION_TYPE: "wayland" })).toBe(true);
    expect(isWayland({ WAYLAND_DISPLAY: "wayland-0" })).toBe(true);
  });

  it("does not mistake X11 for it", () => {
    // Including XWayland, where an X11 app's global shortcut does work — so
    // saying it does not would be wrong in the other direction.
    expect(isWayland({ XDG_SESSION_TYPE: "x11", DISPLAY: ":0" })).toBe(false);
  });

  it("does not mistake macOS, where neither variable exists", () => {
    expect(isWayland({})).toBe(false);
  });

  it("treats an empty WAYLAND_DISPLAY as unset", () => {
    expect(isWayland({ WAYLAND_DISPLAY: "" })).toBe(false);
  });
});

describe("MESSAGES.hotkeyUnavailableWayland", () => {
  it("names the combo in both languages", () => {
    expect(MESSAGES.hotkeyUnavailableWayland("Alt+Space", "en")).toContain("Alt+Space");
    expect(MESSAGES.hotkeyUnavailableWayland("Alt+Space", "ar")).toContain("Alt+Space");
  });

  it("is written in Arabic for an Arabic reader", () => {
    expect(MESSAGES.hotkeyUnavailableWayland("Alt+Space", "ar")).toMatch(/[\u0600-\u06FF]/);
  });

  it("points at what still works rather than at a conflict that does not exist", () => {
    // The collision message's advice — look for the app holding the combo —
    // is a wild goose chase here: Wayland lets no application hold one.
    const text = MESSAGES.hotkeyUnavailableWayland("Alt+Space", "en");
    expect(text).toMatch(/microphone/i);
    expect(text).not.toMatch(/another app/i);
  });
});

describe("prerequisite wording", () => {
  it("names every catalogue entry in both languages", () => {
    // Derived from the catalogue rather than a hand-written list, so a tool
    // cannot be added without its wording — which is how an English-only
    // string lane grows back.
    for (const prerequisite of PREREQUISITES) {
      for (const language of ["en", "ar"] as const) {
        expect(MESSAGES.prerequisiteName(prerequisite.id, language)).not.toBe("");
        expect(MESSAGES.prerequisiteUnlocks(prerequisite.id, language)).not.toBe("");
      }
    }
  });

  it("writes the Arabic line in Arabic", () => {
    // A table with both columns filled from English is the failure this rule
    // exists to prevent, and it looks complete until someone reads it.
    for (const prerequisite of PREREQUISITES) {
      expect(MESSAGES.prerequisiteUnlocks(prerequisite.id, "ar")).toMatch(/[؀-ۿ]/);
    }
  });

  it("counts tools the way Arabic counts them", () => {
    // Singular, dual, then the small-number plural — the same split
    // arabicFilesCount and arabicSessionsCount already make.
    expect(MESSAGES.setupInstallCount(1, "ar")).toContain("واحدة");
    expect(MESSAGES.setupInstallCount(2, "ar")).toContain("أداتين");
    expect(MESSAGES.setupInstallCount(3, "ar")).toContain("أدوات");
    expect(MESSAGES.setupInstallCount(3, "en")).toBe("Install 3 selected");
  });
});

describe("the remote access panel", () => {
  const plain = [
    "remoteTitle",
    "remoteEnabledLabel",
    "remoteReachableOn",
    "remoteTailscaleLabel",
    "remoteWifiLabel",
    "remoteTailscaleMissing",
    "remoteAdvancedLabel",
    "remoteOtherAddress",
    "remoteOtherPlaceholder",
    "remoteAllInterfaces",
    "remotePortLabel",
    "remotePortNote",
    "remoteProxyLabel",
    "remoteProxyNote",
    "remotePushLabel",
    "remotePushNote",
    "remoteIdleLabel",
    "remoteIdleNote",
    "remotePushProjectsLabel",
    "remotePushProjectsNote",
    "remotePairTitle",
    "remoteNewCode",
    "remotePairSaveFirst",
    "remotePairInstructions",
    "remotePairCancel",
    "remoteDevicesTitle",
    "remoteNoDevices",
    "remoteDeviceConnected",
    "remoteDeviceNeverSeen",
    "remoteRevoke",
    "remoteConfirmTitle",
    "remoteConfirmSubtitle",
    "remoteConfirmDeviceLabel",
    "remoteConfirmFromLabel",
    "remoteConfirmApprove",
    "remoteConfirmDeny",
    "remoteWarning",
    "remoteNoCredential",
  ] as const;

  it.each(plain)("%s says something in both languages, and the Arabic is Arabic", (key) => {
    const en = MESSAGES[key]("en");
    const ar = MESSAGES[key]("ar");
    expect(en.trim()).not.toBe("");
    expect(ar).toMatch(/[؀-ۿ]/);
    expect(ar).not.toBe(en);
  });

  // The spec's sentence, verbatim: it is the honest framing of the feature.
  it("carries the spec's warning", () => {
    expect(MESSAGES.remoteWarning("en")).toContain(
      "While this is on, a paired device can run commands on this machine as you.",
    );
    expect(MESSAGES.remoteWarning("ar")).toContain("باسمك");
  });

  it("says no Tailscale credential is ever involved", () => {
    expect(MESSAGES.remoteNoCredential("en")).toContain("No Tailscale credential is ever involved");
    expect(MESSAGES.remoteNoCredential("ar")).toContain("بيانات اعتماد خاصة بـ Tailscale");
  });

  it("names the switch's state", () => {
    expect(MESSAGES.remoteState(true, "en")).toBe("On");
    expect(MESSAGES.remoteState(false, "en")).toBe("Off");
    expect(MESSAGES.remoteState(true, "ar")).toBe("مفعّل");
    expect(MESSAGES.remoteState(false, "ar")).toBe("متوقف");
  });

  it("is gone: remotePairUnavailable was replaced by remotePairSaveFirst/remotePairInstructions", () => {
    expect((MESSAGES as Record<string, unknown>)["remotePairUnavailable"]).toBeUndefined();
  });

  it("formats the pairing expiry as minutes:seconds", () => {
    expect(MESSAGES.remotePairExpires(107, "en")).toContain("1:47");
    expect(MESSAGES.remotePairExpires(120, "en")).toContain("2:00");
    expect(MESSAGES.remotePairExpires(107, "ar")).not.toBe(MESSAGES.remotePairExpires(107, "en"));
  });

  it("names the requesting device while waiting for confirmation", () => {
    expect(MESSAGES.remotePairWaiting("Ali's iPhone", "en")).toContain("Ali's iPhone");
    expect(MESSAGES.remotePairWaiting("Ali's iPhone", "ar")).toContain("Ali's iPhone");
    expect(MESSAGES.remotePairWaiting("x", "ar")).not.toBe(MESSAGES.remotePairWaiting("x", "en"));
  });

  it("remotePairWaitingParts splits on the template's own placeholder, not the name", () => {
    const parts = MESSAGES.remotePairWaitingParts("ar");
    expect(`${parts.before}الجهاز${parts.after}`).toBe(MESSAGES.remotePairWaiting("الجهاز", "ar"));
    expect(parts.before + parts.after).not.toContain("{name}");
  });

  it("remoteSecurityNotice has a bilingual, distinct title and body for each notice kind", () => {
    for (const kind of ["locked-out-global", "locked-out-device", "refresh-reuse"] as const) {
      const en = MESSAGES.remoteSecurityNotice(kind, "en");
      const ar = MESSAGES.remoteSecurityNotice(kind, "ar");
      expect(en.title.trim()).not.toBe("");
      expect(en.body.trim()).not.toBe("");
      expect(ar.title).toMatch(/[؀-ۿ]/);
      expect(ar.body).toMatch(/[؀-ۿ]/);
    }
    expect(MESSAGES.remoteSecurityNotice("locked-out-global", "en")).not.toEqual(
      MESSAGES.remoteSecurityNotice("refresh-reuse", "en"),
    );
  });

  it("remoteSecurityNotice names the locked-out device, or falls back to a generic one", () => {
    for (const language of ["en", "ar"] as const) {
      const named = MESSAGES.remoteSecurityNotice("locked-out-device", language, "Pixel 8");
      expect(named.body).toContain("Pixel 8");
      const unnamed = MESSAGES.remoteSecurityNotice("locked-out-device", language);
      expect(unnamed.body).not.toContain("{name}");
      expect(unnamed.body).not.toContain("undefined");
    }
    expect(MESSAGES.remoteSecurityNotice("locked-out-device", "en").title).not.toEqual(
      MESSAGES.remoteSecurityNotice("locked-out-global", "en").title,
    );
  });

  it("covers all eight RemoteProblem values, bilingually and distinctly", () => {
    const problems = [
      "bad-address",
      "listen-failed",
      "certificate-failed",
      "devices-unreadable",
      "devices-write-failed",
      "no-owner-password",
      "owner-unreadable",
      "sessions-unreadable",
    ] as const;
    for (const problem of problems) {
      const en = MESSAGES.remoteProblem(problem, "en");
      const ar = MESSAGES.remoteProblem(problem, "ar");
      expect(en.trim()).not.toBe("");
      expect(ar).toMatch(/[؀-ۿ]/);
      expect(ar).not.toBe(en);
    }
  });

  it("builds the indicator text from host, port and whether pairing is open", () => {
    expect(MESSAGES.remoteIndicator("127.0.0.1", 7717, false, "en")).toContain("127.0.0.1:7717");
    expect(MESSAGES.remoteIndicator("127.0.0.1", 7717, true, "en")).toBe(
      MESSAGES.remoteIndicator("127.0.0.1", 7717, true, "en"),
    );
    expect(MESSAGES.remoteIndicator("127.0.0.1", 7717, true, "en")).toContain("127.0.0.1:7717");
    // Pairing-open reads differently from plain listening (same language,
    // same address) — not just a different translation of the same fact.
    expect(MESSAGES.remoteIndicator("127.0.0.1", 7717, true, "en")).not.toBe(
      MESSAGES.remoteIndicator("127.0.0.1", 7717, false, "en"),
    );
    expect(MESSAGES.remoteIndicator("127.0.0.1", 7717, true, "ar")).not.toBe(
      MESSAGES.remoteIndicator("127.0.0.1", 7717, true, "en"),
    );
    // ...and so does plain listening: it carries a state word too, not a
    // bare host:port that would be identical in both languages.
    expect(MESSAGES.remoteIndicator("127.0.0.1", 7717, false, "ar")).not.toBe(
      MESSAGES.remoteIndicator("127.0.0.1", 7717, false, "en"),
    );
    expect(MESSAGES.remoteIndicatorTitle(2, "ar")).not.toBe(MESSAGES.remoteIndicatorTitle(2, "en"));
  });

  it("names the requester in the confirmation body", () => {
    expect(MESSAGES.remoteConfirmBody("Probe laptop", "en")).toContain("Probe laptop");
    expect(MESSAGES.remoteConfirmBody("Probe laptop", "ar")).toContain("Probe laptop");
    expect(MESSAGES.remoteConfirmBody("x", "ar")).not.toBe(MESSAGES.remoteConfirmBody("x", "en"));
  });

  it("remoteConfirmBodyParts splits on the template's own placeholder, not the name — a name equal to the template's own word still lands at the real interpolation point", () => {
    const parts = MESSAGES.remoteConfirmBodyParts("ar");
    expect(`${parts.before}الجهاز${parts.after}`).toBe(MESSAGES.remoteConfirmBody("الجهاز", "ar"));
    expect(parts.before + parts.after).not.toContain("{name}");
  });

  it("formats a device's last-seen instant, localised per language", () => {
    const at = Date.UTC(2026, 0, 1, 12, 0, 0);
    expect(MESSAGES.remoteDeviceLastSeen(at, "en")).toContain("2026");
    expect(MESSAGES.remoteDeviceLastSeen(at, "ar")).toContain("2026");
    expect(MESSAGES.remoteDeviceLastSeen(at, "ar")).not.toBe(
      MESSAGES.remoteDeviceLastSeen(at, "en"),
    );
  });

  it("formats the idle-armed state with the disable time (M12 Task 4)", () => {
    const disableAt = Date.UTC(2026, 0, 1, 12, 0, 0);
    expect(MESSAGES.remoteIdleArmed(disableAt, "en")).toContain("2026");
    expect(MESSAGES.remoteIdleArmed(disableAt, "ar")).toContain("2026");
    expect(MESSAGES.remoteIdleArmed(disableAt, "ar")).not.toBe(
      MESSAGES.remoteIdleArmed(disableAt, "en"),
    );
  });

  it("embeds the minute count in the idle-disabled state, in both languages (M12 Task 4)", () => {
    const at = Date.UTC(2026, 0, 1, 12, 0, 0);
    expect(MESSAGES.remoteIdleDisabled(at, 30, "en")).toContain("2026");
    expect(MESSAGES.remoteIdleDisabled(at, 30, "en")).toContain("30");
    expect(MESSAGES.remoteIdleDisabled(at, 30, "ar")).toContain("30");
    expect(MESSAGES.remoteIdleDisabled(at, 30, "ar")).not.toBe(
      MESSAGES.remoteIdleDisabled(at, 30, "en"),
    );
  });

  it.each([
    [1, "دقيقة واحدة"],
    [2, "دقيقتين"],
    [3, "3 دقائق"],
    [10, "10 دقائق"],
    [11, "11 دقيقة"],
  ])("uses the Arabic minute grammar for %s", (minutes, phrase) => {
    expect(MESSAGES.remoteIdleDisabled(Date.UTC(2026, 0, 1, 12), minutes, "ar")).toContain(phrase);
  });

  it("has a bilingual line for every browser-access state, and the rest of remoteWeb*", () => {
    const states = [
      "off",
      "port-conflict",
      "listen-failed",
      "needs-certificate",
      "needs-owner-password",
      "not-built",
      "on",
    ] as const;
    const english = new Set<string>();
    for (const state of states) {
      const en = MESSAGES.remoteWebState(state, "en");
      expect(MESSAGES.remoteWebState(state, "ar")).not.toBe(en);
      english.add(en);
    }
    expect(english.size).toBe(states.length);
    for (const message of [
      MESSAGES.remoteWebLabel,
      MESSAGES.remoteWebNote,
      MESSAGES.remoteWebOpen,
    ]) {
      expect(message("ar")).not.toBe(message("en"));
    }
    for (const pairing of [true, false]) {
      expect(MESSAGES.remoteWebQrNote(pairing, "ar")).not.toBe(
        MESSAGES.remoteWebQrNote(pairing, "en"),
      );
    }
    expect(MESSAGES.remoteWebDeviceClient("web", "en")).toBe("Browser");
    expect(MESSAGES.remoteWebDeviceClient("app", "en")).toBe("App");
    expect(MESSAGES.remoteWebDeviceClient("web", "ar")).not.toBe(
      MESSAGES.remoteWebDeviceClient("app", "ar"),
    );
  });

  it("names the platform in remoteDevicePush, bilingually (ruling h)", () => {
    expect(MESSAGES.remoteDevicePush("ios", "en")).toBe("Notifications on (iPhone)");
    expect(MESSAGES.remoteDevicePush("android", "en")).toContain("Android");
    expect(MESSAGES.remoteDevicePush("ios", "ar")).not.toBe(MESSAGES.remoteDevicePush("ios", "en"));
    expect(MESSAGES.remoteDevicePush("android", "ar")).not.toBe(
      MESSAGES.remoteDevicePush("android", "en"),
    );
    expect(MESSAGES.remoteDevicePush("ios", "ar")).not.toBe(
      MESSAGES.remoteDevicePush("android", "ar"),
    );
  });

  it.each([
    ["loopback", "lo0", "en", "This machine only"],
    ["lan", "en0", "en", "Local network — en0"],
    ["mesh", "utun4", "en", "Tailscale — utun4"],
    ["other", "eth0", "en", "Other network — eth0"],
    ["lan", "", "en", "Local network"],
    ["loopback", "lo0", "ar", "هذا الحاسوب فقط"],
    ["lan", "en0", "ar", "الشبكة المحلية — en0"],
    ["mesh", "utun4", "ar", "شبكة Tailscale — utun4"],
    ["other", "eth0", "ar", "شبكة أخرى — eth0"],
  ] as const)("labels a %s address on %j in %s", (kind, iface, language, expected) => {
    expect(MESSAGES.remoteBindChoiceLabel(kind, iface, language)).toBe(expected);
  });
});

// M10 Task 3: the push catalogue — the only bilingual text a notification's
// title/body ever carry. pushBody's `project` argument must never leak
// anything but the project name itself, and command-finished's `detail`
// must never carry the command.
describe("push notification catalogue", () => {
  it("names the app in both languages for pushTitle", () => {
    expect(MESSAGES.pushTitle("en")).toBe("Jarvis");
    expect(MESSAGES.pushTitle("ar")).toBe("جارفيس");
  });

  it("is non-empty and distinct between languages for every PushKind", () => {
    for (const kind of PUSH_KINDS) {
      const en = MESSAGES.pushBody(kind, undefined, "en", { ok: true, seconds: 60 });
      const ar = MESSAGES.pushBody(kind, undefined, "ar", { ok: true, seconds: 60 });
      expect(en.length).toBeGreaterThan(0);
      expect(ar.length).toBeGreaterThan(0);
      expect(en).not.toBe(ar);
    }
  });

  it("includes the project name for a session-* kind only when given", () => {
    expect(MESSAGES.pushBody("session-done", "acme", "en", undefined)).toContain("acme");
    expect(MESSAGES.pushBody("session-done", undefined, "en", undefined)).not.toContain(
      "undefined",
    );
  });

  it("rounds command-finished's seconds to minutes and never echoes the raw seconds", () => {
    const text = MESSAGES.pushBody("command-finished", undefined, "en", {
      ok: false,
      seconds: 150,
    });
    expect(text).toContain("3");
    expect(text).not.toContain("150");
    expect(text).toMatch(/fail/i);
  });

  // Deferred minor: command-finished with no detail must never fabricate a
  // duration or a success/failure it was never told.
  it("gives a neutral command-finished body when detail is undefined", () => {
    const en = MESSAGES.pushBody("command-finished", undefined, "en", undefined);
    const ar = MESSAGES.pushBody("command-finished", undefined, "ar", undefined);
    expect(en).not.toMatch(/succeed|fail/i);
    expect(en).not.toMatch(/\d/);
    expect(ar).not.toMatch(/نجح|فشل/);
    expect(ar).not.toMatch(/\d/);
  });

  it("starts the Arabic command-finished body with انتهى تنفيذ أمر, with and without detail", () => {
    expect(
      MESSAGES.pushBody("command-finished", undefined, "ar", { ok: true, seconds: 60 }),
    ).toMatch(/^انتهى تنفيذ أمر/);
    expect(MESSAGES.pushBody("command-finished", undefined, "ar", undefined)).toMatch(
      /^انتهى تنفيذ أمر/,
    );
  });

  it("never leaks a project name for a kind that carries none", () => {
    expect(
      MESSAGES.pushBody("command-finished", "acme", "en", { ok: true, seconds: 60 }),
    ).not.toContain("acme");
    expect(MESSAGES.pushBody("reply", "acme", "en", undefined)).not.toContain("acme");
  });

  // Reviews: a review push names the PR number, and never the comment's
  // own text — pushBody is never even handed it.
  it.each(["review-comment", "review-queued", "review-requested"] as const)(
    "names #18 for %s in both languages and never carries comment text",
    (kind) => {
      const sample = "please rename this variable";
      for (const language of ["ar", "en"] as const) {
        const withRepo = MESSAGES.pushBody(kind, undefined, language, undefined, {
          number: 18,
          repo: "acme/web",
        });
        const bare = MESSAGES.pushBody(kind, undefined, language, undefined, { number: 18 });
        for (const text of [withRepo, bare]) {
          expect(text).toContain("#18");
          expect(text).not.toContain(sample);
          expect(text).not.toContain("undefined");
        }
        expect(withRepo).toContain("acme/web#18");
        expect(bare).not.toContain("acme");
      }
      expect(MESSAGES.pushBody(kind, undefined, "ar", undefined, { number: 18 })).not.toBe(
        MESSAGES.pushBody(kind, undefined, "en", undefined, { number: 18 }),
      );
    },
  );

  it("says why registration failed, in both languages, and this is the laptop's only registered:false text", () => {
    expect(MESSAGES.pushRegisterInvalid("en")).toBe(
      "This device could not be registered for notifications",
    );
    expect(MESSAGES.pushRegisterInvalid("ar").length).toBeGreaterThan(0);
    expect(MESSAGES.pushRegisterInvalid("ar")).not.toBe(MESSAGES.pushRegisterInvalid("en"));
  });

  it("declares exactly these push* builders", () => {
    const pushKeys = Object.keys(MESSAGES).filter((key) => key.startsWith("push"));
    expect(pushKeys.sort()).toEqual([
      "pushBody",
      "pushOffBody",
      "pushOffTitle",
      "pushRegisterInvalid",
      "pushTestBody",
      "pushTestTitle",
      "pushTitle",
    ]);
  });

  it("words the Firebase control notes and the call labels in both languages", () => {
    for (const f of [
      MESSAGES.pushTestTitle,
      MESSAGES.pushTestBody,
      MESSAGES.pushOffTitle,
      MESSAGES.pushOffBody,
      MESSAGES.callAccept,
      MESSAGES.callDecline,
    ]) {
      expect(f("ar")).not.toBe(f("en"));
    }
    expect(MESSAGES.firebaseReason("remove-failed", "ar")).not.toBe(
      MESSAGES.firebaseReason("remove-failed", "en"),
    );
  });
});

// Task 23: the background-service strings, in both languages.
describe("MESSAGES: daemon", () => {
  it("localises every daemon string", () => {
    const unary = [
      MESSAGES.daemonTitle,
      MESSAGES.daemonGeneral,
      MESSAGES.daemonDescription,
      MESSAGES.daemonConfirmEnableTitle,
      MESSAGES.daemonConfirmEnable,
      MESSAGES.daemonConfirmDisableTitle,
      MESSAGES.daemonConfirmDisable,
      MESSAGES.daemonContinue,
      MESSAGES.daemonCancel,
      MESSAGES.daemonStateOff,
      MESSAGES.daemonStateOffSession,
      MESSAGES.daemonStateStarting,
      MESSAGES.daemonRestart,
      MESSAGES.daemonStopNow,
      MESSAGES.daemonBusy,
      MESSAGES.daemonFallbackTitle,
      MESSAGES.daemonRunInApp,
      MESSAGES.daemonQuit,
      MESSAGES.daemonStuckTitle,
      MESSAGES.daemonStuck,
      MESSAGES.daemonNotAttached,
    ];
    for (const message of unary) expect(message("ar")).not.toBe(message("en"));
    expect(MESSAGES.daemonStateRunning(12, "3m", "ar")).not.toBe(
      MESSAGES.daemonStateRunning(12, "3m", "en"),
    );
    expect(MESSAGES.daemonStateFailed("x", "ar")).not.toBe(MESSAGES.daemonStateFailed("x", "en"));
    expect(MESSAGES.daemonLastLogLine("x", "ar")).not.toBe(MESSAGES.daemonLastLogLine("x", "en"));
    expect(MESSAGES.daemonChangeFailed("x", "ar")).not.toBe(MESSAGES.daemonChangeFailed("x", "en"));
    expect(MESSAGES.daemonFallback("x", "y", "ar")).not.toBe(
      MESSAGES.daemonFallback("x", "y", "en"),
    );
  });

  it("says what the confirm promised: open terminals in this window close", () => {
    expect(MESSAGES.daemonConfirmEnable("en")).toContain(
      "Open terminals in this window will close",
    );
    expect(MESSAGES.daemonRunInApp("en")).toBe("Run inside the app this time");
  });

  it("formats uptime by its largest units", () => {
    expect(MESSAGES.daemonUptime(42_000, "en")).toBe("42s");
    expect(MESSAGES.daemonUptime(5 * 60_000 + 3_000, "en")).toBe("5m");
    expect(MESSAGES.daemonUptime(2 * 3_600_000 + 5 * 60_000, "en")).toBe("2h 5m");
    expect(MESSAGES.daemonUptime(3 * 86_400_000 + 4 * 3_600_000, "en")).toBe("3d 4h");
    expect(MESSAGES.daemonUptime(-5, "en")).toBe("0s");
    expect(MESSAGES.daemonUptime(2 * 3_600_000, "ar")).toBe("2 س 0 د");
  });

  it("puts the log line under the fallback's reason only when there is one", () => {
    expect(MESSAGES.daemonFallback("timed out", undefined, "en")).toBe(
      "The background service didn't answer (timed out).",
    );
    expect(MESSAGES.daemonFallback("timed out", "boom", "en")).toBe(
      "The background service didn't answer (timed out).\nLast log line: boom",
    );
  });
});

it("explains plan send refusals in both languages", () => {
  expect(MESSAGES.planSendErrorBusy("en")).toBe("Agent busy — try again when idle");
  expect(MESSAGES.planSendErrorApproval("en")).toBe(
    "The agent is waiting for an approval — answer it in the terminal first",
  );
  expect(MESSAGES.planSendErrorNoAgent("en")).toBe("No agent is running in this pane");
  for (const key of [
    "planSendErrorBusy",
    "planSendErrorApproval",
    "planSendErrorNoAgent",
  ] as const) {
    expect(MESSAGES[key]("ar")).toBeTruthy();
    expect(MESSAGES[key]("ar")).not.toBe(MESSAGES[key]("en"));
  }
});

describe("the unreadable-menu card text", () => {
  it("does not send the user to Term twice", () => {
    for (const language of ["en", "ar"] as const) {
      const note = MESSAGES.agentChatNeedsTerm(language);
      expect(note).not.toMatch(/Term|الطرفية/);
    }
    expect(MESSAGES.agentChatNeedsTerm("en")).toBe("The agent is asking something.");
  });
});

describe("welcomeText", () => {
  it("does not interpret `$` patterns in a name", () => {
    expect(MESSAGES.welcomeText("peopleSignedIn", "en", { name: "A $& B $' C" })).toBe(
      "Signed in as A $& B $' C",
    );
  });

  it("counts in Arabic with the singular, dual and plural forms", () => {
    const add = (n: number) => MESSAGES.welcomeText("addProjects", "ar", { n });
    expect(add(1)).toBe("أضف مشروعًا واحدًا");
    expect(add(2)).toBe("أضف مشروعين");
    expect(add(3)).toBe("أضف ٣ مشاريع");
    expect(add(11)).toBe("أضف ١١ مشروعًا");
    expect(MESSAGES.welcomeText("installTools", "ar", { n: 2 })).toBe("ثبِّت أداتين");
    expect(MESSAGES.welcomeText("ageDays", "ar", { n: 2 })).toBe("قبل يومين");
    expect(MESSAGES.welcomeText("ageDays", "ar", { n: 5 })).toBe("قبل ٥ أيام");
    expect(MESSAGES.welcomeText("ageWeeks", "ar", { n: 2 })).toBe("قبل أسبوعين");
    expect(MESSAGES.welcomeText("ageMonths", "ar", { n: 12 })).toBe("قبل ١٢ شهرًا");
    expect(MESSAGES.welcomeText("chipProjects", "ar", { n: 2 })).toBe("مشروعان");
  });

  it("writes Arabic step counts in Arabic-Indic digits and keeps English as is", () => {
    expect(MESSAGES.welcomeText("stepOf", "ar", { n: 2, m: 6 })).toBe("الخطوة ٢ من ٦");
    expect(MESSAGES.welcomeText("stepOf", "en", { n: 2, m: 6 })).toBe("Step 2 of 6");
  });
});

describe("shared task strings", () => {
  const KEYS = [
    "shared",
    "assigned",
    "unassigned",
    "status",
    "done",
    "title",
    "subAdded",
    "subDone",
    "subRemoved",
    "owner",
    "unshared",
    "dropped",
    "resync",
    "edited",
  ] as const;
  const vars = {
    who: "gaber",
    title: "Ship it",
    status: "doing",
    assignee: "omar",
    owner: "omar",
    old: "Old",
    sub: "Step",
  };

  it("has a readable line in both languages for every task line key", () => {
    for (const language of ["en", "ar"] as const) {
      for (const key of KEYS) {
        const line = MESSAGES.taskLine(key, vars, language);
        expect(line, `${language} ${key}`).not.toBe("");
        expect(line.startsWith("jarvis-")).toBe(false);
        expect(line).not.toContain("undefined");
      }
    }
    expect(MESSAGES.taskLine("assigned", vars, "en")).toBe('@gaber assigned "Ship it" to @omar');
    expect(MESSAGES.taskLine("done", { title: "T" }, "en")).toBe('Someone marked "T" done');
  });

  it("words the alerts and hides the title without previews", () => {
    expect(MESSAGES.taskAlert("assigned", "gaber", "Ship it", "en")).toBe(
      '@gaber assigned you "Ship it"',
    );
    expect(MESSAGES.taskAlert("owner", "gaber", "", "en")).toBe(
      "@gaber made you the owner of a task",
    );
    expect(MESSAGES.taskAlert("done", "gaber", "", "ar")).not.toContain("undefined");
    expect(MESSAGES.taskUi("fromLogin", "en", "gaber")).toBe("from @gaber");
    expect(MESSAGES.taskUi("waitingOnMe", "ar")).not.toBe("");
    expect(MESSAGES.taskShareRefusal("unreachable", "en")).toMatch(/reach/);
  });
});

// Settings → Tracker (renderer/settings-tracker.ts): every entry of the table, plain or filled
// in, has both lanes and they differ — except the few that are only names (`gh: <state>`) or a
// join of what the caller passes.
describe("trackerSettingsUi", () => {
  const SAMPLES: Record<string, unknown[]> = {
    partTitle: ["profiles"],
    loading: ["repositories"],
    loadFailed: ["environments"],
    reloadFailed: ["workspaces"],
    cardTitle: ["sync"],
    cardDescription: ["thresholds"],
    cardSaved: ["kinds"],
    fieldLabel: ["syncIntervalMinutes"],
    fieldHint: ["firstSyncWindowDays"],
    settingName: ["doneAfterDays"],
    changedSince: [["x"]],
    kindName: ["bug"],
    prefixesLegend: ["hotfix"],
    prefixesHint: ["feature"],
    tokenSourceName: ["keychain"],
    tokenSourceHint: ["gh"],
    removeProfileBody: ["work", "octo", ["backend"]],
    profileField: ["commitEmail"],
    repositoryField: ["remoteUrl"],
    checkPart: ["ssh"],
    renamedTo: ["acme/api", { members: 3, manualMembers: 1, unlinks: 2, dismissedSuggestions: 11 }],
    switchedOffBecause: ["profile"],
    removeEnvironmentBody: ["uat", [{ repository: "backend", branch: "staging" }]],
    cantDelete: ["Shop", { kind: "repositories", count: 2 }],
    projectRemoved: ["api"],
    cantDeleteReason: [{ kind: "repositories", count: 2 }],
    linked: ["api"],
    unlinked: ["api"],
    deleteWorkspaceBody: ["Shop", 2],
    movedTo: ["dev", 2, 3],
    approvalOption: ["self"],
    approvalMode: ["user"],
    count: [3],
    promotionNote: [2],
    syncProblems: [2],
    accountAccessOf: [1, 2],
    ghAt: ["/opt/gh"],
    overrideKindName: ["delete-branches"],
    overrideKindHint: ["rebase-stack-child"],
  };
  const SAME_IN_BOTH = new Set(["listItem", "ghState"]);
  const en = MESSAGES.trackerSettingsUi("en") as Record<string, unknown>;
  const ar = MESSAGES.trackerSettingsUi("ar") as Record<string, unknown>;

  it.each(Object.keys(en))("%s has a distinct Arabic and English form", (key) => {
    const read = (table: Record<string, unknown>): string => {
      const entry = table[key];
      const value =
        typeof entry === "function"
          ? (entry as (...args: unknown[]) => unknown)(...(SAMPLES[key] ?? ["x", "y", "z"]))
          : entry;
      if (Array.isArray(value)) return value.join(" ");
      return typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
    };
    expect(read(en)).not.toBe("");
    expect(read(ar)).not.toBe("");
    if (!SAME_IN_BOTH.has(key)) expect(read(ar)).not.toBe(read(en));
  });

  // The Tracker UI says "project" and "tracker", never "workspace". Core's own error wording
  // (`noEntityMatches`' entity table) is not one of these tables, so it keeps its word.
  it("no Tracker UI string says 'workspace' in English", () => {
    const flatten = (table: Record<string, unknown>, samples: Record<string, unknown[]>) =>
      Object.entries(table).map(([key, entry]): [string, string] => {
        const call = (args: unknown[]): unknown =>
          typeof entry === "function" ? (entry as (...a: unknown[]) => unknown)(...args) : entry;
        let value: unknown;
        try {
          value = call(samples[key] ?? ["x", "y", "z"]);
        } catch {
          // A helper that wants a list (not a string) as its first argument.
          value = call([["x"], ["x"], ["x"]]);
        }
        return [key, typeof value === "object" ? JSON.stringify(value) : String(value)];
      });
    const settings = flatten(MESSAGES.trackerSettingsUi("en") as Record<string, unknown>, {
      ...SAMPLES,
      reloadFailed: ["environments"],
    });
    const route = flatten(MESSAGES.trackerRouteUi("en") as Record<string, unknown>, {
      section: ["compare"],
      stepTitle: ["connection"],
      stepDescription: ["environments"],
      failedSummary: [3, 5],
      featureTitle: ["F-0042"],
    });
    const feature = flatten(MESSAGES.trackerFeatureScreenUi("en") as Record<string, unknown>, {});
    // Allow-listed: none. (`noEntityMatches("workspace")` is a core token in, not a table value.)
    const offenders = [...settings, ...route, ...feature]
      .filter(([, text]) => /workspace/i.test(text))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  it("writes positions and numbered names in Arabic digits, as the counted strings do", () => {
    const T = MESSAGES.trackerSettingsUi("ar");
    expect(T.movedTo("dev", 2, 3)).toContain("٢");
    expect(T.movedTo("dev", 2, 3)).toContain("٣");
    expect(T.movedTo("dev", 2, 3)).not.toMatch(/[0-9]/);
    expect(T.labelN(3)).toBe("الوسم ٣");
    expect(T.listItem("الأنماط", "نمط", 12)).toBe("الأنماط: نمط ١٢");
    const en = MESSAGES.trackerSettingsUi("en");
    expect(en.labelN(3)).toBe("Label 3");
    expect(en.listItem("Patterns", "pattern", 12)).toBe("Patterns: pattern 12");
  });

  it("gives a zero count in renamedTo its own Arabic form, not a bare ٠", () => {
    const T = MESSAGES.trackerSettingsUi("ar");
    const line = T.renamedTo("acme/api", {
      members: 3,
      manualMembers: 0,
      unlinks: 0,
      dismissedSuggestions: 0,
    });
    expect(line).toContain("٣ روابط ميزات");
    expect(line).toContain("لا فك ربط يدوي");
    expect(line).toContain("لا اقتراحات مرفوضة");
    expect(line).not.toMatch(/٠ (حالة|اقتراح)/);
  });

  it('says "Enter a token" in both languages', () => {
    expect(MESSAGES.trackerSettingsUi("en").enterToken).toBe("Enter a token");
    expect(MESSAGES.trackerSettingsUi("ar").enterToken).not.toBe("Enter a token");
  });

  it("counts Arabic nouns with their dual and plural forms", () => {
    const T = MESSAGES.trackerSettingsUi("ar");
    expect(T.deleteWorkspaceBody("Shop", 2)).toContain("ميزتين");
    expect(T.deleteWorkspaceBody("Shop", 5)).toContain("ميزات");
    expect(T.cantDelete("Shop", { kind: "repositories", count: 2 })).toContain("مستودعان");
    expect(T.cantDelete("Shop", { kind: "repositories", count: 1 })).toContain("مستودع واحد");
    const en = MESSAGES.trackerSettingsUi("en");
    expect(en.cantDelete("Shop", { kind: "repositories", count: 2 })).toBe(
      "Shop can't be deleted. It still has 2 repositories: remove them in Settings → Repositories first.",
    );
  });
});

// Fill with AI dialog (renderer/tracker-ai-fill.ts): every entry has both lanes and they differ.
describe("trackerAiFillUi", () => {
  const SAMPLES: Record<string, unknown[]> = {
    stepName: [2],
    confidence: ["guess"],
    suggestionKind: ["branch"],
    eventLine: ["repo-read", { project: "api", key: "k", count: 3, more: "", login: "me" }],
    reason: ["usual-branch", { branch: "develop", env: "DEV" }],
    fillError: ["fill:expired"],
    picked: [3],
    willDraft: [2],
    cellsToCheck: [4],
    applyN: [3],
    savedToast: [2],
    partialToast: [2, 1],
    repoCount: [2],
    envName: [2],
  };
  const en = MESSAGES.trackerAiFillUi("en") as Record<string, unknown>;
  const ar = MESSAGES.trackerAiFillUi("ar") as Record<string, unknown>;

  it.each(Object.keys(en))("%s has a distinct Arabic and English form", (key) => {
    const read = (table: Record<string, unknown>): string => {
      const entry = table[key];
      const value =
        typeof entry === "function"
          ? (entry as (...args: unknown[]) => unknown)(...(SAMPLES[key] ?? ["x", "y", "z"]))
          : entry;
      return String(value);
    };
    expect(read(en)).not.toBe("");
    expect(read(ar)).not.toBe("");
    expect(read(ar)).not.toBe(read(en));
  });

  it("writes the coded log lines, reasons and refused requests in both languages", () => {
    const en = MESSAGES.trackerAiFillUi("en");
    const ar = MESSAGES.trackerAiFillUi("ar");
    expect(en.eventLine("reading", { count: 1 })).toBe("Reading 1 project");
    expect(ar.eventLine("reading", { count: 1 })).toBe("قراءة مشروع واحد");
    expect(ar.eventLine("reading", { count: 2 })).toBe("قراءة مشروعين");
    expect(ar.eventLine("reading", { count: 4 })).toBe("قراءة ٤ مشاريع");
    expect(ar.eventLine("reading", { count: 12 })).toBe("قراءة ١٢ مشروعًا");
    const read = { project: "api", key: "github.com/acme/api", count: 500, more: "+", login: "me" };
    expect(en.eventLine("repo-read", read)).toContain("500+ branches · profile me");
    expect(ar.eventLine("repo-read", read)).not.toMatch(/[0-9]/);
    expect(ar.eventLine("repo-read", read)).toContain("٥٠٠+ فرعًا");
    expect(en.eventLine("nope")).toBeUndefined();
    expect(ar.reason("no-like-branch", { env: "UAT" })).toBe("لا فرع يشبه UAT");
    expect(en.reason("not-found")).toBe("Not found in the repo");
    expect(ar.reason("unknown")).toBeUndefined();
    expect(ar.fillError("fill:expired")).toContain("انتهت");
    expect(en.fillError("fill:no-origin:notes")).toBe("notes has no GitHub origin to read");
    expect(ar.fillError("fill:no-origin:notes")).toContain("بلا مصدر");
    expect(ar.fillError("something else")).toBe("something else");
  });

  it("counts in Arabic digits", () => {
    expect(MESSAGES.trackerAiFillUi("ar").cellsToCheck(12)).not.toMatch(/[0-9]/);
    expect(MESSAGES.trackerAiFillUi("en").applyN(2)).toBe("Apply 2 trackers");
  });
});

// Settings → Projects Tracker button (renderer/settings-project-tracker.ts): same rule.
describe("projectTrackerUi", () => {
  const SAMPLES: Record<string, unknown[]> = {
    inOther: ["API"],
    notGithub: ["gitlab.com"],
    failed: ["x"],
    addProfileFirst: ["api"],
  };
  const en = MESSAGES.projectTrackerUi("en") as Record<string, unknown>;
  const ar = MESSAGES.projectTrackerUi("ar") as Record<string, unknown>;

  it.each(Object.keys(en))("%s has a distinct Arabic and English form", (key) => {
    const read = (table: Record<string, unknown>): string => {
      const entry = table[key];
      const value =
        typeof entry === "function"
          ? (entry as (...args: unknown[]) => unknown)(...(SAMPLES[key] ?? ["x"]))
          : entry;
      return String(value);
    };
    expect(read(en)).not.toBe("");
    expect(read(ar)).not.toBe("");
    expect(read(ar)).not.toBe(read(en));
  });

  it("isolates names and hosts in Arabic", () => {
    const T = MESSAGES.projectTrackerUi("ar");
    expect(T.inOther("API")).toContain("\u2068API\u2069");
    expect(T.notGithub("gitlab.com")).toContain("\u2068gitlab.com\u2069");
    expect(T.notGithub("github-work")).toContain("SSH");
    expect(MESSAGES.projectTrackerUi("en").notGithub("github-work")).toContain(
      "add a profile whose SSH host is github-work",
    );
    expect(T.addProfileFirst("api")).toContain("\u2068api\u2069");
  });
});

// The Tracker route (renderer/tracker-view.ts): same rule as trackerSettingsUi.
describe("trackerRouteUi", () => {
  const SAMPLES: Record<string, unknown[]> = {
    section: ["compare"],
    stepTitle: ["connection"],
    stepDescription: ["environments"],
    failedSummary: [3, 5],
    featureTitle: ["F-0042"],
  };
  const en = MESSAGES.trackerRouteUi("en") as Record<string, unknown>;
  const ar = MESSAGES.trackerRouteUi("ar") as Record<string, unknown>;

  it.each(Object.keys(en))("%s has a distinct Arabic and English form", (key) => {
    const read = (table: Record<string, unknown>): string => {
      const entry = table[key];
      const value =
        typeof entry === "function"
          ? (entry as (...args: unknown[]) => unknown)(...(SAMPLES[key] ?? ["x"]))
          : entry;
      return String(value);
    };
    expect(read(en)).not.toBe("");
    expect(read(ar)).not.toBe("");
    expect(read(ar)).not.toBe(read(en));
  });

  it("names the switcher by project and isolates a removed project's name", () => {
    expect(MESSAGES.trackerRouteUi("en").workspace).toBe("Project");
    expect(MESSAGES.trackerRouteUi("en").acrossWorkspaces).toBe("Across every project");
    expect(MESSAGES.trackerRouteUi("ar").projectRemoved("api")).toBe(
      "\u2068api\u2069 (أُزيل المشروع)",
    );
  });

  it("keeps PR Tracker's English wording", () => {
    const T = MESSAGES.trackerRouteUi("en");
    expect(T.failedSummary(1, 3)).toBe("1 of 3 repos failed to sync");
    expect(T.lastSync("Dec 2, 2026")).toBe("Last sync Dec 2, 2026");
    expect(T.rateLimited("noon")).toBe("rate limited by GitHub until noon");
    expect(T.switchFailed("taken")).toBe("Couldn't switch: taken");
    expect(T.refreshing).toBe("Refreshing…");
  });

  it("counts the repos in Arabic with their dual and plural forms", () => {
    const T = MESSAGES.trackerRouteUi("ar");
    expect(T.failedSummary(1, 2)).toContain("مستودعين");
    expect(T.failedSummary(3, 5)).toContain("٥ مستودعات");
    expect(T.failedSummary(3, 5)).not.toMatch(/[0-9]/);
    expect(T.failedSummary(1, 12)).toContain("١٢ مستودعًا");
  });

  it("names the nav tile in both languages", () => {
    expect(MESSAGES.navTracker("en")).toBe("Tracker");
    expect(MESSAGES.navTracker("ar")).toBe("المتتبّع");
  });

  it("names itself as Settings → Tracker does, in Arabic too", () => {
    for (const language of ["ar", "en"] as const) {
      const name = MESSAGES.trackerSettingsUi(language).title;
      const T = MESSAGES.trackerRouteUi(language);
      expect(MESSAGES.navTracker(language)).toBe(name);
      expect(T.title).toBe(name);
      const arrow = language === "ar" ? "←" : "→";
      expect(T.setupLead).toContain(`${MESSAGES.navSettings(language)} ${arrow} ${name}`);
    }
    const ar = MESSAGES.trackerRouteUi("ar");
    for (const text of [ar.railLabel, ar.settingsLink, ar.setupTitle, ar.openSettings]) {
      expect(text).toContain("المتتبّع");
      expect(text).not.toContain("المتابعة");
    }
  });
});

// The Tracker screens (renderer/tracker/**): every entry of each table has both lanes and they
// differ, filled in with a sample for each argument. Tables keyed by a core enum are walked whole
// by the lib tests beside them (status-display, attention-display, evidence-display).
describe("Tracker screen tables", () => {
  const SAMPLES: Record<string, unknown[]> = {
    statusLabel: ["partial"],
    statusDescription: ["missing"],
    flagLabel: ["conflict"],
    flagDescription: ["draft"],
    kindLabel: ["hotfix"],
    stateLabel: ["archived"],
    commits: [3],
    missing: [2],
    behind: ["uat-copy", 2, "feature/x"],
    count: [3],
    rankHeading: [4],
    mergeOrder: [["feature/a", "feature/b"]],
    asRole: ["into F-0001", "main"],
    suggestionAction: ["accept", "feature/x", "into F-0001 as main"],
    suggestionGone: [true],
    suggestionClosed: ["dismiss"],
    suggestionFailed: ["accept", "boom", true],
    evidenceKind: ["pr-base"],
    confidence: ["weak"],
    roleCopy: ["uat", "feature/x"],
    roleStack: ["feature/base"],
    errorTitle: ["service-closed"],
    refreshingAsOf: ["3 Nov 2026"],
    showingAsOf: ["3 Nov 2026"],
    expandRepos: ["F-0001", true],
    noPart: ["uat"],
    // The feature page (trackerFeatureUi's helpers and trackerFeatureScreenUi).
    sourceLabel: ["manual"],
    pullRequestState: ["merged"],
    memberPrFlag: ["checks-pending"],
    targetList: [["dev", "uat"]],
    correctionFailed: ["link", "boom", true],
    correctionGone: ["hold", true],
    correctionClosed: ["archive"],
    editField: ["targets"],
    linkRole: ["env-copy"],
    onMain: ["not-present"],
    collapse: ["incomplete"],
    depth: [2],
    mergedByPr: [4],
    rebaseSquashed: [9],
    problemCycle: [["feature/a", "feature/b"]],
    stackWarning: ["feature/login", 5, "open", "release/uat", "uat"],
    matchPr: [7],
    pullRequestNumber: [12],
    unknownCommitReason: ["empty-commit"],
    statusReadReason: ["no-boundary", 'No change set for branch "x": no-boundary.'],
    sectionCount: [3],
    changedMeanwhile: [["title", "notes"]],
    // Approvals, the plan dialog and the conflict panels (trackerApprovalsUi).
    actionStateLabel: ["conflict"],
    planStateLabel: ["confirmed"],
    stepLabel: ["cherry-pick"],
    refusalLabel: ["protected-branch"],
    waitingCount: [3],
    waitingLabel: [2],
    approvedBy: ["asked by you", true],
    teammateBranch: ["backend", "feature/shared", ["sam@example.com", "sam-dev"]],
    decisionFailed: ["override"],
    sendRoute: ["copy"],
    stackAction: ["retarget"],
    remainingPicks: [4],
    conflictedPick: ["c0ffee1", "feature/login--dev"],
    continueFailed: ["boom"],
    abortFailed: [undefined],
    account: ["backend", "jane-work", "Jane Doe", "jane@example.com"],
    refusedLine: ["backend", "uat", "it is an environment branch"],
    byAuthors: [["sam@example.com", "sam-dev"]],
    teammatePullRequest: [42, null],
    protectionUnknown: [["backend", "mobile"]],
    // The feature page's plans and Cleanup's delete and restore (P4 T6).
    stackPlanFailed: ["merge", "Nothing to merge next."],
    syncFailed: ["Nothing to sync."],
  };
  const tables = {
    trackerStatusUi: MESSAGES.trackerStatusUi,
    trackerAttentionUi: MESSAGES.trackerAttentionUi,
    trackerFeatureUi: MESSAGES.trackerFeatureUi,
    trackerScreenUi: MESSAGES.trackerScreenUi,
    trackerMatrixUi: MESSAGES.trackerMatrixUi,
    trackerFeatureScreenUi: MESSAGES.trackerFeatureScreenUi,
    trackerApprovalsUi: MESSAGES.trackerApprovalsUi,
  };
  const cases = Object.entries(tables).flatMap(([name, table]) =>
    Object.keys(table("en")).map((key) => [name, key] as const),
  );

  it.each(cases)("%s.%s has a distinct Arabic and English form", (name, key) => {
    const table = tables[name as keyof typeof tables];
    const read = (language: "ar" | "en"): string => {
      const entry = (table(language) as Record<string, unknown>)[key];
      return String(
        typeof entry === "function"
          ? (entry as (...args: unknown[]) => unknown)(...(SAMPLES[key] ?? ["x", "y"]))
          : entry,
      );
    };
    expect(read("en")).not.toBe("");
    expect(read("ar")).not.toBe("");
    expect(read("ar")).not.toBe(read("en"));
  });

  it("writes Arabic counts in Arabic digits", () => {
    const T = MESSAGES.trackerStatusUi("ar");
    expect(T.missing(5)).toContain("٥");
    expect(T.behind("c", 12, undefined)).toContain("١٢");
    expect(MESSAGES.trackerAttentionUi("ar").count(7)).not.toMatch(/[0-9]/);
  });

  // A branch name is LTR text in an RTL sentence: unisolated, "feature/a ← feature/b" reorders
  // around the arrow. Each name goes in between U+2068 and U+2069 so the arrow and the
  // punctuation take the Arabic direction; English stays PT's own, unwrapped.
  it("isolates each branch name in Arabic attention sentences", () => {
    const A = MESSAGES.trackerAttentionUi("ar");
    const iso = (text: string): string => `\u2068${text}\u2069`;
    expect(A.mergeOrder(["feature/a", "feature/b"])).toBe(
      `ترتيب الدمج: ${iso("feature/a")} ← ${iso("feature/b")}`,
    );
    expect(A.withBranch("feature/x")).toBe(`مع ${iso("feature/x")}`);
    expect(A.intoFeature("F-0001")).toBe(`إلى ${iso("F-0001")}`);
    expect(A.asRole("مع feature/x", "رئيسي")).toBe(`${iso("مع feature/x")} بدور رئيسي`);
    expect(A.suggestionAction("accept", "feature/x", "إلى F-0001")).toBe(
      `اقبل: ${iso("feature/x")} إلى F-0001`,
    );
    const F = MESSAGES.trackerFeatureUi("ar");
    expect(F.roleCopy("uat", "feature/x")).toBe(`نسخة لـ ${iso("uat")} من ${iso("feature/x")}`);
    expect(F.roleStack("feature/base")).toBe(`مكدّس على ${iso("feature/base")}`);

    const D = MESSAGES.trackerFeatureScreenUi("ar");
    expect(D.unlinkTitle("feature/x")).toBe(`فك ربط ${iso("feature/x")}؟`);
    expect(D.linked("feature/x", "F-0001")).toBe(`رُبط ${iso("feature/x")} بـ ${iso("F-0001")}.`);
    expect(F.problemCycle(["a", "b"])).toBe(`حلقة أصول: ${iso("a")} ← ${iso("b")} ← ${iso("a")}`);

    const E = MESSAGES.trackerAttentionUi("en");
    expect(E.mergeOrder(["feature/a", "feature/b"])).toBe("Merge order: feature/a → feature/b");
    expect(E.suggestionAction("accept", "feature/x", "into F-0001 as main")).toBe(
      "Accept: feature/x into F-0001 as main",
    );
    expect(E.asRole("into F-0001", "main")).toBe("into F-0001 as main");
  });

  it("names a missing thing by words, not core's token, in both languages", () => {
    const en = MESSAGES.trackerFeatureScreenUi("en");
    const ar = MESSAGES.trackerFeatureScreenUi("ar");
    expect(en.noEntityMatches("tracked branch")).toBe("No tracked branch matches this ref");
    expect(ar.noEntityMatches("tracked branch")).toBe("لا يطابق هذا المرجع أيُّ فرع متتبَّع");
    expect(ar.noEntityMatches("repository")).toBe("لا يطابق هذا المرجع أيُّ مستودع");
    for (const token of ["account profile", "workspace", "mirror", "action plan", "action kind"]) {
      expect(ar.noEntityMatches(token)).not.toMatch(/[a-z]/);
    }
    // A token core adds later still shows, isolated.
    expect(ar.noEntityMatches("widget")).toContain("⁨widget⁩");
  });

  // Approvals (trackerApprovalsUi): counts in Arabic digits, names isolated, English PT's own.
  it("writes approval counts in Arabic digits and isolates names in Arabic", () => {
    const iso = (text: string): string => `\u2068${text}\u2069`;
    const A = MESSAGES.trackerApprovalsUi("ar");
    expect(A.waitingCount(3)).toBe("٣ بالانتظار");
    expect(A.waitingLabel(12)).not.toMatch(/[0-9]/);
    expect(A.remainingPicks(5)).toContain("٥");
    expect(A.targetEnvironment("F-0001", "dev")).toBe(`${iso("F-0001")} ← ${iso("dev")}`);
    expect(A.conflictIn("backend")).toBe(`تعارض في ${iso("backend")}`);
    expect(A.teammatePullRequest(42, "sam-dev")).toBe(`طلب السحب #٤٢ من ${iso("sam-dev")}`);
    const E = MESSAGES.trackerApprovalsUi("en");
    expect(E.waitingCount(3)).toBe("3 waiting");
    expect(E.waitingLabel(1)).toBe("1 approval request waiting");
    expect(E.targetEnvironment("F-0001", "dev")).toBe("F-0001 → dev");
  });

  // P4 T6: the delete's counts in Arabic digits (one and two say the noun alone), names isolated.
  it("writes Cleanup's delete counts in Arabic digits and isolates names in Arabic", () => {
    const iso = (text: string): string => `\u2068${text}\u2069`;
    const C = MESSAGES.trackerCleanupUi("ar");
    expect(C.deleteSelected("backend", 12)).toBe(`احذف المحدّد في ${iso("backend")} (١٢)…`);
    expect(C.deleteConfirm(2)).toBe("احذف فرعان");
    expect(C.deleteTitle(14, "backend")).toContain("١٤ فرعًا");
    expect(C.countHint(5, "x")).toContain("٥");
    expect(C.overLimit(51, 50)).not.toMatch(/[0-9]/);
    expect(C.unmergedWarning(3)).toBe("٣ إيداعات خارج كل البيئات");
    expect(C.selectLabel("backend", "feature/old")).toBe(
      `حدّد ${iso("backend")} ${iso("feature/old")} للحذف`,
    );
    const E = MESSAGES.trackerCleanupUi("en");
    expect(E.deleteConfirm(1)).toBe("Delete 1 branch");
    expect(E.countHint(2, "x")).toBe("2 branches will be deleted; type 2 to confirm. Expires x.");
    const F = MESSAGES.trackerFeatureScreenUi("ar");
    expect(F.sendTo("dev")).toBe(`أرسل إلى ${iso("dev")}`);
    expect(MESSAGES.trackerFeatureScreenUi("en").sendTo("dev")).toBe("Send to dev");
  });

  it("writes PR numbers in Arabic digits in Arabic", () => {
    expect(MESSAGES.trackerStatusUi("en").pullRequestNumber(12)).toBe("#12");
    expect(MESSAGES.trackerStatusUi("ar").pullRequestNumber(12)).toBe("#١٢");
  });

  it("keeps PR Tracker's English for the status cell and the error states", () => {
    const S = MESSAGES.trackerStatusUi("en");
    expect(S.missing(2)).toBe("2 commits missing");
    expect(S.behind("feature/login-dev", 1, "feature/login")).toBe(
      "feature/login-dev is 1 commit behind feature/login",
    );
    expect(S.behind("c", 2, undefined)).toBe("c is 2 commits behind its source");
    expect(S.heldNote("Wait")).toBe("Held: Wait");
    const E = MESSAGES.trackerScreenUi("en");
    expect(E.errorTitle("not-found")).toBe("Not found");
    expect(E.errorTitle("validation")).toBe("Invalid request");
    expect(E.tryAgain).toBe("Try again");
  });
});

// The Compare and Cleanup screens (renderer/tracker/compare.ts, cleanup.ts; P3 T5): same rule as
// the Tracker screen tables above, every entry filled in with a sample of its own.
describe("Tracker compare and cleanup tables", () => {
  const SAMPLES: Record<string, unknown[]> = {
    gone: ["staging"],
    hint: ["uat", "master"],
    environmentGone: ["staging"],
    repoGone: ["acme/web"],
    sectionTitle: ["inANotB", "uat", "master"],
    sectionEmpty: ["heldOrNotTargeted", "uat", "master"],
    sectionCount: [3],
    bothSides: ["uat", "master"],
    noMatchTitle: ["Portal UI"],
    reasonLabel: ["inactive"],
    reasonDescription: ["merged-everywhere"],
    idleDays: [45],
    count: [12],
    pullRequestNumbers: [[12, 14]],
    fromIt: ["#12"],
    intoIt: ["#14"],
    // Deleting and restoring (P4 T6).
    unmergedWarning: [3],
    overLimit: [51, 50],
    deleteSelected: ["backend", 2],
    deleteTitle: [2, "backend"],
    countHint: [2, "3 Nov 2026, 10:00"],
    deleteConfirm: [2],
    branchOutcome: ["already-gone"],
    noResults: ["The store is locked."],
    deletedOn: ["3 Nov 2026", "you"],
  };
  const tables = {
    trackerCompareUi: MESSAGES.trackerCompareUi,
    trackerCleanupUi: MESSAGES.trackerCleanupUi,
  };
  const cases = Object.entries(tables).flatMap(([name, table]) =>
    Object.keys(table("en")).map((key) => [name, key] as const),
  );

  it.each(cases)("%s.%s has a distinct Arabic and English form", (name, key) => {
    const table = tables[name as keyof typeof tables];
    const read = (language: "ar" | "en"): string => {
      const entry = (table(language) as Record<string, unknown>)[key];
      return String(
        typeof entry === "function"
          ? (entry as (...args: unknown[]) => unknown)(...(SAMPLES[key] ?? ["x", "y"]))
          : entry,
      );
    };
    expect(read("en")).not.toBe("");
    expect(read("ar")).not.toBe("");
    expect(read("ar")).not.toBe(read("en"));
  });

  it("words every compare section apart in both languages", () => {
    for (const language of ["ar", "en"] as const) {
      const C = MESSAGES.trackerCompareUi(language);
      const titles = (["inANotB", "inBNotA", "heldOrNotTargeted", "unknown"] as const).map(
        (section) => C.sectionTitle(section, "uat", "master"),
      );
      expect(new Set(titles).size).toBe(4);
    }
  });

  it("isolates names in Arabic and keeps PR Tracker's English", () => {
    const iso = (text: string): string => `⁨${text}⁩`;
    const A = MESSAGES.trackerCompareUi("ar");
    expect(A.sectionTitle("inANotB", "uat", "master")).toBe(
      `في ${iso("uat")}، وليس في ${iso("master")}`,
    );
    expect(A.environmentGone("staging")).toContain(iso("staging"));
    expect(MESSAGES.trackerCleanupUi("ar").noMatchTitle("Portal UI")).toContain(iso("Portal UI"));
    const C = MESSAGES.trackerCompareUi("en");
    expect(C.hint("uat", "master")).toBe(
      "What reaches master if uat is promoted, and what master has that uat doesn’t.",
    );
    expect(C.environmentGone(undefined)).toBe("The environment no longer exists");
    expect(MESSAGES.trackerCleanupUi("en").noMatchTitle("Portal UI")).toBe(
      "No stale branches in Portal UI",
    );
  });

  it("writes Arabic counts in Arabic digits", () => {
    expect(MESSAGES.trackerCompareUi("ar").sectionCount(12)).toBe("(١٢)");
    const L = MESSAGES.trackerCleanupUi("ar");
    expect(L.idleDays(11)).toBe("١١ يومًا");
    expect(L.count(7)).toBe("٧");
    expect(L.pullRequestNumbers([3])).toBe("#٣");
  });
});

// Needs attention and Unassigned (renderer/tracker/attention.ts, unassigned.ts; P3 T4): every
// entry has both lanes and they differ; counts in Arabic digits; names isolated in Arabic.
describe("Tracker attention and unassigned tables", () => {
  const SAMPLES: Record<string, unknown[]> = {
    groupCount: [3],
    total: [3],
    selected: [3],
    joinHint: [3],
    linkedAll: [3, "F-0001"],
    linkedNone: [2, "F-0001"],
    linkedSome: [1, 3, 2, "F-0001"],
    outcome: ["backend", "feature/a", null],
    createFailed: ["boom", true],
    linkSubmit: [3],
  };
  const tables = {
    trackerAttentionScreenUi: MESSAGES.trackerAttentionScreenUi,
    trackerUnassignedUi: MESSAGES.trackerUnassignedUi,
  };
  const cases = Object.entries(tables).flatMap(([name, table]) =>
    Object.keys(table("en")).map((key) => [name, key] as const),
  );

  it.each(cases)("%s.%s has a distinct Arabic and English form", (name, key) => {
    const table = tables[name as keyof typeof tables];
    const read = (language: "ar" | "en"): string => {
      const entry = (table(language) as Record<string, unknown>)[key];
      return String(
        typeof entry === "function"
          ? (entry as (...args: unknown[]) => unknown)(...(SAMPLES[key] ?? ["x", "y"]))
          : entry,
      );
    };
    expect(read("en")).not.toBe("");
    expect(read("ar")).not.toBe("");
    expect(read("ar")).not.toBe(read("en"));
  });

  it("keeps PR Tracker's English", () => {
    const U = MESSAGES.trackerUnassignedUi("en");
    expect(U.joinHint(1)).toBe(
      "The branch joins as main branches; other roles are set on the feature's page.",
    );
    expect(U.joinHint(2)).toBe(
      "The 2 branches join as main branches; other roles are set on the feature's page.",
    );
    expect(U.linkSubmit(1)).toBe("Link 1 branch");
    expect(U.linkSubmit(4)).toBe("Link 4 branches");
    expect(MESSAGES.trackerAttentionScreenUi("en").showInUnassigned("feature/x")).toBe(
      "Show feature/x in Unassigned",
    );
  });

  it("writes Arabic counts in Arabic digits", () => {
    const U = MESSAGES.trackerUnassignedUi("ar");
    for (const text of [
      U.total(12),
      U.selected(12),
      U.linkSubmit(12),
      U.linkedSome(4, 12, 8, "F"),
      MESSAGES.trackerAttentionScreenUi("ar").groupCount(12),
    ]) {
      expect(text).not.toMatch(/[0-9]/);
    }
    expect(U.selected(12)).toContain("١٢");
  });

  it("counts the branches in Arabic with the singular, dual, plural and accusative forms", () => {
    const U = MESSAGES.trackerUnassignedUi("ar");
    const rest = "؛ تُضبط الأدوار الأخرى في صفحة الميزة.";
    expect(U.joinHint(1)).toBe(`ينضم الفرع فرعًا رئيسيًا${rest}`);
    expect(U.joinHint(2)).toBe(`ينضم الفرعان فرعين رئيسيين${rest}`);
    expect(U.joinHint(3)).toBe(`ينضم ٣ فروع فروعًا رئيسية${rest}`);
    expect(U.joinHint(11)).toBe(`ينضم ١١ فرعًا فروعًا رئيسية${rest}`);
    const iso = (text: string): string => `⁨${text}⁩`;
    expect(U.linkedAll(1, "F-1")).toBe(`رُبط فرع واحد بـ ${iso("F-1")}.`);
    expect(U.linkedAll(2, "F-1")).toBe(`رُبط فرعان بـ ${iso("F-1")}.`);
    expect(U.linkedAll(3, "F-1")).toBe(`رُبطت ٣ فروع بـ ${iso("F-1")}.`);
    expect(U.linkedAll(11, "F-1")).toBe(`رُبطت ١١ فرعًا بـ ${iso("F-1")}.`);
  });

  it("names Unassigned one way in Arabic: the rail, the title and the jump", () => {
    const term = "غير المُسندة";
    expect(MESSAGES.trackerRouteUi("ar").section("unassigned")).toBe(term);
    expect(MESSAGES.trackerUnassignedUi("ar").title).toBe(term);
    expect(MESSAGES.trackerAttentionScreenUi("ar").unassignedLink).toBe(term);
    expect(MESSAGES.trackerAttentionScreenUi("ar").showInUnassigned("x")).toContain(term);
  });

  it("isolates each branch, repo and feature id in Arabic sentences", () => {
    const iso = (text: string): string => `⁨${text}⁩`;
    const U = MESSAGES.trackerUnassignedUi("ar");
    expect(U.selectBranch("backend", "feature/x")).toBe(
      `حدّد ${iso("backend")} ${iso("feature/x")}`,
    );
    expect(U.waitForSuggestion("feature/x")).toContain(iso("feature/x"));
    expect(U.created("F-0042")).toContain(iso("F-0042"));
    expect(U.outcome("backend", "feature/x", null)).toBe(
      `${iso("backend")} ${iso("feature/x")}: رُبط`,
    );
    expect(MESSAGES.trackerAttentionScreenUi("ar").showInUnassigned("feature/x")).toContain(
      iso("feature/x"),
    );
  });
});

describe("reviewsKnownError", () => {
  const KNOWN = [
    "unknown PR",
    "Unknown pull request",
    "Unknown pull request: mm/jarvis#18",
    "no fix room",
    "the fix room is not open",
    "nothing to send",
    "findings too long to send",
    "Cannot review your own pull request",
    "Unknown thread",
  ];
  it("maps each known service refusal to Arabic and English, never the raw text", () => {
    for (const raw of KNOWN) {
      const en = MESSAGES.reviewsKnownError(raw, "en");
      const ar = MESSAGES.reviewsKnownError(raw, "ar");
      expect(en, raw).toBeDefined();
      expect(ar, raw).toMatch(/[\u0600-\u06ff]/);
      expect(en).not.toBe(raw);
    }
  });
  it("leaves an unknown message for the generic fallback", () => {
    expect(MESSAGES.reviewsKnownError("fatal: could not read Username", "en")).toBeUndefined();
    expect(MESSAGES.reviewsKnownError("", "en")).toBeUndefined();
  });
});
