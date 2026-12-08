import type { PrerequisiteId, PrerequisiteStatus } from "@jarvis/platform";
import { describe, expect, it } from "vitest";
import {
  agentRowState,
  bootScreen,
  doneChips,
  emphasisRuns,
  fieldLayout,
  foundHeader,
  hotkeyCaps,
  formatHotkey,
  initialToolSelection,
  InstallQueue,
  isSkippable,
  isSplit,
  micLevel,
  panelSize,
  motionPlan,
  nextStep,
  pairingHostIsLoopback,
  parsePercent,
  preselectProjects,
  previousStep,
  primaryLabel,
  projectRows,
  relativeAge,
  shouldShowWelcome,
  speechState,
  voiceEngineFailed,
  STEP_IDS,
  toolInstallIds,
  toolState,
  uniqueProjectName,
  voiceInstallIds,
  withProjects,
  type InstallState,
  type Outcomes,
  type StepId,
} from "./welcome-model.js";

function status(
  id: PrerequisiteId,
  installed: boolean,
  installable = !installed,
): PrerequisiteStatus {
  return { id, installed, installable };
}

describe("steps", () => {
  it("runs welcome, agents, voice, projects, tools, people, phone, done", () => {
    expect([...STEP_IDS]).toEqual([
      "welcome",
      "agents",
      "voice",
      "projects",
      "tools",
      "people",
      "phone",
      "done",
    ]);
    expect(nextStep("welcome")).toBe("agents");
    expect(nextStep("done")).toBeUndefined();
    expect(previousStep("agents")).toBe("welcome");
    expect(previousStep("welcome")).toBeUndefined();
  });

  it("splits agents, projects, tools and phone; centres the rest", () => {
    const split = STEP_IDS.filter((step) => isSplit(step));
    expect(split).toEqual(["agents", "projects", "tools", "phone"]);
  });

  it("lets only people and phone be skipped", () => {
    expect(STEP_IDS.filter((step) => isSkippable(step))).toEqual(["people", "phone"]);
  });
});

describe("primaryLabel", () => {
  const none = { projects: 0, tools: 0 };
  it("labels each step", () => {
    expect(primaryLabel("welcome", none)).toEqual({ kind: "getStarted" });
    expect(primaryLabel("agents", none)).toEqual({ kind: "continue" });
    expect(primaryLabel("voice", none)).toEqual({ kind: "continue" });
    expect(primaryLabel("people", none)).toEqual({ kind: "continue" });
    expect(primaryLabel("phone", none)).toEqual({ kind: "continue" });
    expect(primaryLabel("done", none)).toEqual({ kind: "openJarvis" });
  });

  it("counts projects and tools, and drops to Continue at zero", () => {
    expect(primaryLabel("projects", { projects: 2, tools: 9 })).toEqual({
      kind: "addProjects",
      count: 2,
    });
    expect(primaryLabel("projects", none)).toEqual({ kind: "continue" });
    expect(primaryLabel("tools", { projects: 9, tools: 3 })).toEqual({
      kind: "installTools",
      count: 3,
    });
    expect(primaryLabel("tools", none)).toEqual({ kind: "continue" });
  });
});

describe("boot", () => {
  it("shows the wizard on a first run not yet completed", () => {
    expect(shouldShowWelcome({ firstRun: true, completed: false })).toBe(true);
  });

  it("never shows it by itself once completed, or on a later launch", () => {
    expect(shouldShowWelcome({ firstRun: true, completed: true })).toBe(false);
    expect(shouldShowWelcome({ firstRun: false, completed: false })).toBe(false);
    expect(shouldShowWelcome({ firstRun: false, completed: true })).toBe(false);
  });

  it("opens the wizard on a first run, whatever is missing", () => {
    expect(bootScreen({ firstRun: true, completed: false, missingRequired: true })).toBe("welcome");
    expect(bootScreen({ firstRun: true, completed: false, missingRequired: false })).toBe(
      "welcome",
    );
  });

  it("keeps the old setup screen for a later launch missing a required tool", () => {
    expect(bootScreen({ firstRun: false, completed: false, missingRequired: true })).toBe("setup");
    expect(bootScreen({ firstRun: false, completed: true, missingRequired: true })).toBe("setup");
    // The core still says first run, but this window has been through the wizard.
    expect(bootScreen({ firstRun: true, completed: true, missingRequired: true })).toBe("setup");
  });

  it("opens nothing when nothing is needed", () => {
    expect(bootScreen({ firstRun: false, completed: true, missingRequired: false })).toBe("none");
  });
});

describe("motionPlan", () => {
  it("animates by default", () => {
    expect(motionPlan(false)).toEqual({
      particlesAnimate: true,
      continuousFrames: true,
      typeGreeting: true,
      slideSteps: true,
      spreadFinale: true,
    });
  });

  it("is static shapes and crossfades only under reduced motion", () => {
    const plan = motionPlan(true);
    expect(Object.values(plan).every((value) => value === false)).toBe(true);
  });
});

describe("fieldLayout", () => {
  const steps: StepId[] = [...STEP_IDS];

  it("matches the prototype at its own size", () => {
    const welcome = fieldLayout("welcome", 1120, 740);
    expect(welcome.scale).toBeCloseTo(1, 5);
    expect(welcome.cxFraction).toBe(0.5);
    // The prototype's coordinates are relative to its stage, which starts 40px
    // down the window: sphere at 220 and text at 400 in the stage are 260 and
    // 440 from the window's top.
    expect(welcome.cy).toBeCloseTo(260, 5);
    expect(welcome.contentTop).toBeCloseTo(440, 5);
    // The other centred steps: shape at 135 / text at 280 in the stage.
    const voice = fieldLayout("people", 1120, 740);
    expect(voice.cy).toBeCloseTo(175, 5);
    expect(voice.contentTop).toBeCloseTo(320, 5);
    const split = fieldLayout("agents", 1120, 740);
    expect(split.cxFraction).toBe(0.3);
    expect(split.scale).toBeCloseTo(0.9, 5);
  });

  it("lays out identically inside the panel on a small and a large screen", () => {
    expect(panelSize(1120, 740)).toEqual({ width: 1072, height: 692 });
    expect(panelSize(1728, 994)).toEqual({ width: 1120, height: 740 });
    expect(panelSize(2560, 1440)).toEqual({ width: 1120, height: 740 });
    expect(panelSize(800, 560)).toEqual({ width: 784, height: 544 });
    const a = panelSize(1728, 994);
    const b = panelSize(1920, 1200);
    for (const step of steps) {
      expect(fieldLayout(step, a.width, a.height)).toEqual(fieldLayout(step, b.width, b.height));
    }
    // At the prototype's own size the centred tops are 440 and 320.
    expect(fieldLayout("welcome", a.width, a.height).contentTop).toBeCloseTo(440, 0);
    expect(fieldLayout("voice", a.width, a.height).contentTop).toBeCloseTo(320, 0);
  });

  it("keeps every shape inside its area from the smallest window to a huge one", () => {
    for (const [width, height] of [
      [900, 600],
      [1120, 740],
      [1440, 900],
      [2560, 1440],
    ] as const) {
      for (const step of steps) {
        const layout = fieldLayout(step, width, height);
        expect(layout.scale).toBeGreaterThan(0.3);
        expect(layout.scale).toBeLessThanOrEqual(1.35);
        // The widest shape is the wave at ~560 units; the sphere is 240.
        if (isSplit(step)) {
          // The left 30% holds the biggest split shape (orbit, ~300 wide).
          expect(300 * layout.scale).toBeLessThanOrEqual(width * 0.3 * 1.01);
        } else {
          expect(560 * layout.scale).toBeLessThanOrEqual(width);
        }
        // Shape centre and centred content are above the footer.
        expect(layout.cy).toBeLessThan(height - 92);
        expect(layout.contentTop).toBeLessThan(height - 92);
      }
    }
  });

  it("leaves room for centred content in the smallest window", () => {
    const layout = fieldLayout("voice", 900, 600);
    expect(600 - 92 - layout.contentTop).toBeGreaterThan(250);
  });
});

describe("relativeAge", () => {
  const now = new Date(2026, 5, 15, 12, 0).getTime();
  const at = (days: number, hour = 9): number => new Date(2026, 5, 15 - days, hour).getTime();
  it("counts calendar days", () => {
    expect(relativeAge(at(0, 1), now)).toEqual({ unit: "today" });
    expect(relativeAge(at(1, 23), now)).toEqual({ unit: "yesterday" });
    expect(relativeAge(at(5), now)).toEqual({ unit: "days", n: 5 });
    expect(relativeAge(at(21), now)).toEqual({ unit: "weeks", n: 3 });
    expect(relativeAge(at(200), now)).toEqual({ unit: "months", n: 6 });
  });

  it("treats a future time as today", () => {
    expect(relativeAge(now + 86_400_000 * 3, now)).toEqual({ unit: "today" });
  });
});

describe("projects", () => {
  const scan = {
    roots: ["~/projects", "~/code"],
    projects: [
      { name: "a", path: "/h/projects/a", branch: "main", modifiedMs: 50 },
      { name: "b", path: "/h/projects/b", branch: "dev", modifiedMs: 40 },
      { name: "c", path: "/h/code/c", modifiedMs: 30 },
      { name: "d", path: "/h/code/d", modifiedMs: 20 },
    ],
  };

  it("marks the ones already configured, matching despite a trailing slash", () => {
    const rows = projectRows(scan, ["/h/projects/a/", "/elsewhere"]);
    expect(rows.map((row) => row.added)).toEqual([true, false, false, false]);
  });

  it("preselects the two most recent that are not already added", () => {
    const rows = projectRows(scan, ["/h/projects/a"]);
    expect(preselectProjects(rows)).toEqual(["/h/projects/b", "/h/code/c"]);
    expect(preselectProjects(projectRows(scan, []))).toEqual(["/h/projects/a", "/h/projects/b"]);
  });

  it("preselects fewer when there are fewer, and none when all are added", () => {
    const one = projectRows({ roots: [], projects: scan.projects.slice(0, 1) }, []);
    expect(preselectProjects(one)).toEqual(["/h/projects/a"]);
    expect(
      preselectProjects(
        projectRows(
          scan,
          scan.projects.map((p) => p.path),
        ),
      ),
    ).toEqual([]);
  });

  it("names the folders actually scanned", () => {
    expect(foundHeader(scan.roots)).toBe("~/projects, ~/code");
  });

  it("makes names unique and refuses reserved ones", () => {
    expect(uniqueProjectName("app", new Set(["app"]))).toBe("app-2");
    expect(uniqueProjectName("app", new Set(["app", "app-2"]))).toBe("app-3");
    expect(uniqueProjectName("__proto__", new Set())).toBe("__proto__-2");
    expect(uniqueProjectName("  ", new Set())).toBe("project");
  });

  it("adds picks without touching the input or duplicating a path", () => {
    const existing = { app: "/h/projects/app" };
    const result = withProjects(existing, [
      { name: "app", path: "/h/code/app" },
      { name: "x", path: "/h/projects/app/" },
      { name: "y", path: "/h/code/y" },
    ]);
    expect(result.projects).toEqual({
      app: "/h/projects/app",
      "app-2": "/h/code/app",
      y: "/h/code/y",
    });
    expect(result.added).toEqual(["app-2", "y"]);
    expect(existing).toEqual({ app: "/h/projects/app" });
  });
});

describe("agentRowState", () => {
  const claude = { command: "claude" };
  it("is ready for an installed Claude Code", () => {
    expect(agentRowState("claude", [status("agent", true)], [claude], undefined)).toBe("ready");
  });

  it("does not call an installed but unregistered Codex ready", () => {
    expect(agentRowState("codex", [status("codex", true)], [claude], undefined)).toBe(
      "unregistered",
    );
    expect(
      agentRowState(
        "codex",
        [status("codex", true)],
        [claude, { command: "/opt/bin/codex" }],
        undefined,
      ),
    ).toBe("ready");
  });

  it("offers an install for a missing one, and follows the queue", () => {
    const missing = [status("codex", false)];
    expect(agentRowState("codex", missing, [], undefined)).toBe("installable");
    expect(agentRowState("codex", missing, [], "running")).toBe("installing");
    expect(agentRowState("codex", missing, [], "queued")).toBe("installing");
    expect(agentRowState("codex", missing, [], "failed")).toBe("failed");
    expect(agentRowState("codex", missing, [claude], "done")).toBe("unregistered");
    expect(agentRowState("codex", [status("codex", false, false)], [], undefined)).toBe(
      "unavailable",
    );
  });
});

describe("voice", () => {
  const statuses = [
    status("whisper", false),
    status("piper", true),
    status("voice-en", false),
    status("voice-ar", false, false),
  ];
  it("queues only what is missing and installable, for the chosen voices", () => {
    expect(voiceInstallIds({ en: true, ar: true }, statuses)).toEqual(["whisper", "voice-en"]);
    // ffmpeg rides along wherever Jarvis can install it, since dictation needs it.
    expect(
      voiceInstallIds({ en: false, ar: false }, [
        status("whisper", false),
        status("ffmpeg", false),
      ]),
    ).toEqual(["whisper", "ffmpeg"]);
    expect(
      voiceInstallIds({ en: false, ar: false }, [
        status("whisper", false),
        status("ffmpeg", false, false),
      ]),
    ).toEqual(["whisper"]);
    expect(voiceInstallIds({ en: false, ar: false }, statuses)).toEqual(["whisper"]);
  });

  it("formats the hotkey for the platform", () => {
    expect(formatHotkey("Alt+Space", "darwin")).toBe("⌥ Space");
    expect(formatHotkey("Alt+Shift+Space", "darwin")).toBe("⌥⇧ Space");
    expect(formatHotkey("Alt+Space", "linux")).toBe("Alt+Space");
    expect(formatHotkey("Ctrl+Shift+Space", "win32")).toBe("Ctrl+Shift+Space");
  });

  it("names the hotkeys that are really registered, start and stop, or none", () => {
    expect(hotkeyCaps({ start: "Alt+Space", stop: "Alt+Shift+Space" }, "darwin")).toEqual({
      start: "⌥ Space",
      stop: "⌥⇧ Space",
    });
    expect(hotkeyCaps({ start: "Ctrl+Alt+Space", stop: "Ctrl+Alt+Shift+Space" }, "win32")).toEqual({
      start: "Ctrl+Alt+Space",
      stop: "Ctrl+Alt+Shift+Space",
    });
    expect(hotkeyCaps(undefined, "linux")).toBeUndefined();
  });

  describe("speechState", () => {
    const none = new Map<PrerequisiteId, InstallState>();
    it("is ready only when whisper and ffmpeg are both there", () => {
      expect(speechState([status("whisper", true), status("ffmpeg", true)], none)).toEqual({
        state: "ready",
      });
      expect(
        speechState(
          [status("whisper", false), status("ffmpeg", false)],
          new Map([
            ["whisper", "done"],
            ["ffmpeg", "done"],
          ]),
        ),
      ).toEqual({ state: "ready" });
    });
    it("lets a failure beat a manual step beat pending beat later", () => {
      const statuses = [status("whisper", false), status("ffmpeg", false)];
      expect(speechState(statuses, new Map([["whisper", "running"]]))).toEqual({
        state: "pending",
      });
      expect(
        speechState(
          statuses,
          new Map([
            ["whisper", "running"],
            ["ffmpeg", "failed"],
          ]),
        ),
      ).toEqual({
        state: "failed",
        id: "ffmpeg",
      });
      expect(speechState(statuses, none)).toMatchObject({ state: "later" });
    });
    it("says so when a piece is not Jarvis's to install, with the line Settings shows", () => {
      const statuses: PrerequisiteStatus[] = [
        { id: "whisper", installed: false, installable: false, manual: "sudo apt install whisper" },
        status("ffmpeg", false),
      ];
      expect(speechState(statuses, new Map([["ffmpeg", "running"]]))).toEqual({
        state: "manual",
        id: "whisper",
        manual: "sudo apt install whisper",
      });
    });
    it("does not let a piper failure pass for speech recognition working or failing", () => {
      const ok = [status("whisper", true), status("ffmpeg", true)];
      expect(speechState(ok, new Map([["piper", "failed"]]))).toEqual({ state: "ready" });
      expect(voiceEngineFailed(new Map([["piper", "failed"]]))).toBe("piper");
      expect(voiceEngineFailed(none)).toBeUndefined();
    });
  });

  it("measures a mic level between 0 and 1", () => {
    expect(micLevel(new Uint8Array(0))).toBe(0);
    expect(micLevel(new Uint8Array(64).fill(128))).toBe(0);
    const loud = new Uint8Array(64).map((_, i) => (i % 2 === 0 ? 0 : 255));
    expect(micLevel(loud)).toBe(1);
  });
});

describe("tools", () => {
  it("shows installed as on, installable as a toggle and the rest as a link", () => {
    const statuses = [
      status("code-server", true),
      status("dbgate", false),
      status("docker", false, false),
      status("headlamp", false),
      status("kubectl", false, false),
    ];
    expect(toolState("editor", statuses)).toBe("installed");
    expect(toolState("database", statuses)).toBe("installable");
    expect(toolState("docker", statuses)).toBe("link");
    expect(toolState("kubernetes", statuses)).toBe("installable");
  });

  it("preselects installed tools and the default-on installable ones", () => {
    const statuses = [
      status("code-server", true),
      status("dbgate", false),
      status("docker", true),
      status("headlamp", false),
    ];
    expect([...initialToolSelection(statuses)].sort()).toEqual(["database", "docker", "editor"]);
  });

  it("queues only switched-on, installable, missing tools", () => {
    const statuses = [
      status("code-server", true),
      status("dbgate", false),
      status("docker", false, false),
      status("headlamp", false),
    ];
    expect(
      toolInstallIds(new Set(["editor", "database", "docker", "kubernetes"]), statuses),
    ).toEqual(["dbgate", "headlamp"]);
  });
});

describe("parsePercent", () => {
  it("takes the last percentage in a chunk", () => {
    expect(parsePercent("downloading x\n 12%\n 47.9%")).toBe(47);
    expect(parsePercent("no number here")).toBeUndefined();
    expect(parsePercent("150% of nothing")).toBeUndefined();
  });
});

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("InstallQueue", () => {
  it("runs one install at a time, in the order asked", async () => {
    const calls: PrerequisiteId[] = [];
    const gates = new Map<PrerequisiteId, ReturnType<typeof deferred<{ ok: boolean }>>>();
    const queue = new InstallQueue((id) => {
      calls.push(id);
      const gate = deferred<{ ok: boolean }>();
      gates.set(id, gate);
      return gate.promise;
    });
    queue.enqueue(["whisper", "piper"]);
    queue.enqueue(["voice-en"]);
    await tick();
    expect(calls).toEqual(["whisper"]);
    gates.get("whisper")?.resolve({ ok: true });
    await tick();
    expect(calls).toEqual(["whisper", "piper"]);
    gates.get("piper")?.resolve({ ok: true });
    await tick();
    gates.get("voice-en")?.resolve({ ok: true });
    await tick();
    expect(calls).toEqual(["whisper", "piper", "voice-en"]);
    expect(queue.snapshot().active).toBe(false);
  });

  it("ignores what is queued, running or installed already", async () => {
    const calls: PrerequisiteId[] = [];
    const queue = new InstallQueue(async (id) => {
      calls.push(id);
      return { ok: true };
    });
    expect(queue.enqueue(["dbgate", "dbgate"])).toBe(true);
    expect(queue.enqueue(["dbgate"])).toBe(false);
    await tick();
    expect(queue.enqueue(["dbgate"])).toBe(false);
    expect(calls).toEqual(["dbgate"]);
  });

  it("keeps going after a failure and runs the failed one again on retry", async () => {
    let attempts = 0;
    const queue = new InstallQueue(async (id) => {
      if (id === "whisper") {
        attempts += 1;
        return attempts === 1 ? { ok: false, detail: "EACCES" } : { ok: true };
      }
      return { ok: true };
    });
    queue.enqueue(["whisper", "piper"]);
    await tick();
    const snap = queue.snapshot();
    expect(snap.items).toEqual([
      { id: "whisper", state: "failed", detail: "EACCES" },
      { id: "piper", state: "done" },
    ]);
    expect(queue.retry("piper")).toBe(false);
    expect(queue.retry("whisper")).toBe(true);
    await tick();
    expect(queue.stateOf("whisper")).toBe("done");
    expect(attempts).toBe(2);
  });

  it("turns a throwing installer into a failure", async () => {
    const queue = new InstallQueue(async () => {
      throw new Error("boom");
    });
    queue.enqueue(["ffmpeg"]);
    await tick();
    expect(queue.snapshot().items[0]).toEqual({ id: "ffmpeg", state: "failed", detail: "boom" });
  });

  it("counts n of m within a batch and starts again when idle", async () => {
    const gates: ReturnType<typeof deferred<{ ok: boolean }>>[] = [];
    const queue = new InstallQueue(() => {
      const gate = deferred<{ ok: boolean }>();
      gates.push(gate);
      return gate.promise;
    });
    const seen: [number, number][] = [];
    queue.subscribe((s) => seen.push([s.position, s.total]));
    queue.enqueue(["whisper", "piper"]);
    await tick();
    expect(queue.snapshot()).toMatchObject({ current: "whisper", position: 1, total: 2 });
    gates[0]?.resolve({ ok: true });
    await tick();
    expect(queue.snapshot()).toMatchObject({ current: "piper", position: 2, total: 2 });
    gates[1]?.resolve({ ok: true });
    await tick();
    expect(queue.snapshot()).toMatchObject({ active: false, total: 2 });
    queue.enqueue(["dbgate"]);
    await tick();
    expect(queue.snapshot()).toMatchObject({ current: "dbgate", position: 1, total: 1 });
    expect(seen.length).toBeGreaterThan(0);
  });

  it("attributes a parsed percentage to the running item only", async () => {
    const gate = deferred<{ ok: boolean }>();
    const queue = new InstallQueue(() => gate.promise);
    queue.noteOutput("10%");
    queue.enqueue(["whisper"]);
    await tick();
    expect(queue.snapshot().percent).toBeUndefined();
    queue.noteOutput("downloading… 42%");
    expect(queue.snapshot().percent).toBe(42);
    // Output main tags as another prerequisite's install is not this item's progress.
    queue.noteOutput("brew: 77%", "ffmpeg");
    expect(queue.snapshot().percent).toBe(42);
    queue.noteOutput("whisper: 60%", "whisper");
    expect(queue.snapshot().percent).toBe(60);
    gate.resolve({ ok: true });
    await tick();
    expect(queue.snapshot().percent).toBeUndefined();
  });
});

describe("doneChips", () => {
  const base: Outcomes = {
    statuses: [status("agent", true), status("whisper", false), status("dbgate", false)],
    queue: new Map<PrerequisiteId, InstallState>(),
    voice: { en: true, ar: false },
    voiceVisited: true,
    projectsAdded: 0,
    tools: new Set(),
    signedInAs: undefined,
    phoneReady: false,
  };
  const find = (chips: ReturnType<typeof doneChips>, key: string) =>
    chips.find((chip) => chip.key === key);

  it("marks done in green, skipped as later", () => {
    const chips = doneChips({ ...base, projectsAdded: 2, signedInAs: "octocat", phoneReady: true });
    expect(find(chips, "claude")).toEqual({ key: "claude", state: "done" });
    expect(find(chips, "projects")).toEqual({ key: "projects", state: "done", count: 2 });
    expect(find(chips, "people")).toEqual({ key: "people", state: "done", detail: "octocat" });
    expect(find(chips, "phone")?.state).toBe("done");
  });

  it("calls skipped steps later", () => {
    const chips = doneChips(base);
    expect(find(chips, "projects")?.state).toBe("later");
    expect(find(chips, "people")?.state).toBe("later");
    expect(find(chips, "phone")?.state).toBe("later");
  });

  it("shows failures with their retry, and installs still going as pending", () => {
    const queue = new Map<PrerequisiteId, InstallState>([
      ["whisper", "failed"],
      ["voice-en", "running"],
      ["dbgate", "done"],
    ]);
    const chips = doneChips({ ...base, queue, tools: new Set(["database"]) });
    expect(find(chips, "speech")).toEqual({ key: "speech", state: "failed", retry: "whisper" });
    expect(find(chips, "voiceEn")?.state).toBe("pending");
    expect(find(chips, "database")?.state).toBe("done");
  });

  it("shows a missing Claude Code in red with Install, not as a calm later", () => {
    const missing = doneChips({ ...base, statuses: [status("agent", false)] });
    expect(find(missing, "claude")).toEqual({ key: "claude", state: "failed", retry: "agent" });
    const manual = doneChips({
      ...base,
      statuses: [{ id: "agent", installed: false, installable: false, manual: "x" }],
    });
    expect(find(manual, "claude")).toEqual({ key: "claude", state: "failed", missing: true });
  });

  it("does not call an installed Codex done until it is registered", () => {
    const statuses = [...base.statuses, status("codex", true)];
    const unregistered = doneChips({ ...base, statuses, registered: [{ command: "claude" }] });
    expect(find(unregistered, "codex")).toEqual({
      key: "codex",
      state: "later",
      addInSettings: true,
    });
    const registered = doneChips({
      ...base,
      statuses,
      registered: [{ command: "/usr/local/bin/codex" }],
    });
    expect(find(registered, "codex")).toEqual({ key: "codex", state: "done" });
  });

  it("makes a voice whose engine failed to install a failure, not a tick", () => {
    const statuses = [...base.statuses, status("voice-en", true), status("piper", false)];
    const chips = doneChips({ ...base, statuses, queue: new Map([["piper", "failed"]]) });
    expect(find(chips, "voiceEn")).toEqual({ key: "voiceEn", state: "failed", retry: "piper" });
  });

  it("lists nothing the user never asked for and never had", () => {
    const chips = doneChips({ ...base, voiceVisited: false });
    expect(find(chips, "codex")).toBeUndefined();
    expect(find(chips, "speech")).toBeUndefined();
    expect(find(chips, "voiceAr")).toBeUndefined();
    expect(find(chips, "docker")).toBeUndefined();
  });
});

describe("emphasisRuns", () => {
  it("splits on asterisks", () => {
    expect(emphasisRuns("First, your *agents*.")).toEqual([
      { text: "First, your ", em: false },
      { text: "agents", em: true },
      { text: ".", em: false },
    ]);
    expect(emphasisRuns("plain")).toEqual([{ text: "plain", em: false }]);
  });
});

describe("pairingHostIsLoopback", () => {
  const link = (host: string): string =>
    `jarvis://pair?v=1&host=${encodeURIComponent(host)}&port=7777&secret=x&fp=y`;
  it("flags a link a phone could never reach", () => {
    expect(pairingHostIsLoopback(link("127.0.0.1"))).toBe(true);
    expect(pairingHostIsLoopback(link("::1"))).toBe(true);
    expect(pairingHostIsLoopback(link("localhost"))).toBe(true);
  });
  it("passes a network address and garbage alike without throwing", () => {
    expect(pairingHostIsLoopback(link("192.168.1.20"))).toBe(false);
    expect(pairingHostIsLoopback(link("100.101.102.103"))).toBe(false);
    expect(pairingHostIsLoopback("nonsense")).toBe(false);
  });
});
