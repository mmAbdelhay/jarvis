// @vitest-environment jsdom
import { ENV_NAME_PATTERN as CORE_ENV_NAME_PATTERN } from "@jarvis/core/tracker";
import type * as Tracker from "@jarvis/core/tracker";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import type { AiFillDraftResult, AiFillEvent, AiFillProject } from "../src/tracker-ai-fill.js";
import { ENV_NAME_PATTERN, openTrackerAiFill, type TrackerAiFillApi } from "./tracker-ai-fill.js";

type Result<T> = Tracker.TrackerResult<T>;
const ok = <T>(value: T): Result<T> => ({ ok: true, value });

const PROJECTS: AiFillProject[] = [
  { name: "web", key: "github.com/acme/web", owner: "acme", repo: "web", inTracker: null },
  { name: "api", key: "github.com/acme/api", owner: "acme", repo: "api", inTracker: null },
  { name: "notes", key: null, owner: null, repo: null, inTracker: null },
];

function repo(
  name: string,
  cells: Record<string, Tracker.DraftCell>,
  extra: Partial<Tracker.TrackerDraft["repos"][number]> = {},
): Tracker.TrackerDraft["repos"][number] {
  return {
    projectName: name,
    owner: "acme",
    name,
    profileId: "p1",
    existing: false,
    cells,
    truncated: false,
    ...extra,
  };
}

function draft(over: Partial<Tracker.TrackerDraft> = {}): Tracker.TrackerDraft {
  return {
    group: "A",
    name: "Shop",
    linkProject: "web",
    workspaceId: null,
    environments: ["dev", "prod"],
    existingEnvironments: [],
    repos: [
      repo("web", {
        dev: { branch: "develop", confidence: "sure", reason: "Branch named develop" },
        prod: { branch: null, confidence: "none", reason: "No PROD-like branch found" },
      }),
    ],
    suggestions: [],
    drafted: "ai",
    ...over,
  };
}

const PROFILE: Tracker.AccountProfile = {
  id: "p1",
  label: "work",
  githubLogin: "octo",
  tokenSource: "gh",
  sshHost: "github.com",
  commitName: "",
  commitEmail: "",
  myIdentities: [],
};

const FACTS: AiFillDraftResult["facts"] = {
  "acme/web": { branches: ["develop", "main", "release"], truncated: false },
  "acme/api": { branches: ["main", "qa"], truncated: false },
};

interface Harness {
  api: TrackerAiFillApi;
  draftFn: ReturnType<typeof vi.fn>;
  reviseFn: ReturnType<typeof vi.fn>;
  cancelFn: ReturnType<typeof vi.fn>;
  applyFn: ReturnType<typeof vi.fn>;
  emit: (event: AiFillEvent) => void;
  unsubscribe: ReturnType<typeof vi.fn>;
}

function harness(
  drafts: Tracker.TrackerDraft[] = [draft()],
  drafted: "ai" | "heuristic" = "ai",
): Harness {
  let listener: ((event: AiFillEvent) => void) | undefined;
  const unsubscribe = vi.fn();
  const draftFn = vi.fn(
    async (input: { flowId: string }): Promise<Result<AiFillDraftResult>> =>
      ok({ flowId: input.flowId, drafts, drafted, facts: FACTS }),
  );
  const reviseFn = vi.fn(
    async (): Promise<Result<AiFillDraftResult>> =>
      ok({ flowId: "f1", drafts, drafted, facts: FACTS }),
  );
  const cancelFn = vi.fn(async (): Promise<Result<void>> => ok(undefined));
  const applyFn = vi.fn(
    async (inputs: Tracker.ApplyDraftInput[]): Promise<Result<Tracker.ApplyDraftResult[]>> =>
      ok(inputs.map((_, i) => ({ ok: true as const, workspaceId: `w${i}`, repositoryIds: [] }))),
  );
  const api = {
    trackerAiFillProjects: vi.fn(async () => ok(PROJECTS)),
    trackerAiFillDraft: draftFn,
    trackerAiFillRevise: reviseFn,
    trackerAiFillCancel: cancelFn,
    trackerApplyTrackerDrafts: applyFn,
    onTrackerAiFillEvent: vi.fn((cb: (event: AiFillEvent) => void) => {
      listener = cb;
      return unsubscribe;
    }),
    trackerListAccountProfiles: vi.fn(async () => ok([PROFILE])),
  } as unknown as TrackerAiFillApi;
  return { api, draftFn, reviseFn, cancelFn, applyFn, unsubscribe, emit: (e) => listener?.(e) };
}

const sent = (h: Harness, call = 0): Tracker.ApplyDraftInput[] =>
  (h.applyFn.mock.calls[call]?.[0] ?? []) as Tracker.ApplyDraftInput[];
const sentFlowId = (h: Harness, call: number): string =>
  (h.draftFn.mock.calls[call]?.[0] as { flowId: string } | undefined)?.flowId ?? "";
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};
const q = <T extends Element = HTMLElement>(sel: string): T => {
  const node = document.querySelector<T>(sel);
  if (!node) throw new Error(`missing ${sel}`);
  return node;
};
const click = (sel: string): void => q(sel).click();
function tick(sel: string, on = true): void {
  const box = q<HTMLInputElement>(sel);
  box.checked = on;
  box.dispatchEvent(new Event("change", { bubbles: true }));
}
function choose(sel: string, value: string): void {
  const select = q<HTMLSelectElement>(sel);
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

async function toReview(
  h: Harness,
  picks = ["web"],
  opts: { language?: "ar" | "en" } = {},
): Promise<{ close(): void; applied: ReturnType<typeof vi.fn> }> {
  const applied = vi.fn();
  const handle = openTrackerAiFill(h.api, {
    language: opts.language ?? "en",
    onApplied: applied,
  });
  await flush();
  for (const name of picks) tick(`input[data-project="${name}"]`);
  click('[data-act="draft"]');
  await flush();
  return { ...handle, applied };
}

beforeEach(() => {
  document.body.replaceChildren();
});
afterEach(() => {
  document.body.replaceChildren();
});

describe("Fill with AI dialog", () => {
  it("mix with two groups drafts two trackers", async () => {
    const h = harness([draft(), draft({ group: "B", name: "Api" })]);
    openTrackerAiFill(h.api, { language: "en", onApplied: vi.fn() });
    await flush();
    tick('input[data-project="web"]');
    tick('input[data-project="api"]');
    click('button[data-mode="mix"]');
    choose('select[data-group="api"]', "B");
    expect(q(".tai-footer").textContent).toContain("Will draft 2 trackers");
    const note = q<HTMLTextAreaElement>("[data-note]");
    note.value = "qa is UAT";
    note.dispatchEvent(new Event("input", { bubbles: true }));
    click('[data-act="draft"]');
    await flush();
    expect(h.draftFn).toHaveBeenCalledWith({
      flowId: expect.any(String),
      projects: ["web", "api"],
      grouping: { mode: "mix", groups: { web: "A", api: "B" } },
      note: "qa is UAT",
    });
    expect(document.querySelectorAll(".tai-dtab")).toHaveLength(2);
  });

  it("no-origin project can't be ticked", async () => {
    const h = harness();
    openTrackerAiFill(h.api, { language: "en", onApplied: vi.fn() });
    await flush();
    const box = q<HTMLInputElement>('input[data-project="notes"]');
    expect(box.disabled).toBe(true);
    expect(q('[data-row="notes"]').textContent).toContain("No GitHub origin: can't be tracked");
  });

  it('heuristic result shows "Drafted without AI"', async () => {
    const h = harness([draft({ drafted: "heuristic" })], "heuristic");
    await toReview(h);
    expect(q(".tai-heuristic").textContent).toContain("Drafted without AI");
  });

  it("editing a cell sends that branch in apply and marks it sure", async () => {
    const h = harness();
    await toReview(h);
    choose('select[data-cell="acme/web:prod"]', "main");
    expect(q('[data-dot="acme/web:prod"]').className).toContain("tai-conf--sure");
    click('[data-act="apply"]');
    await flush();
    const inputs = sent(h);
    expect(inputs[0]?.repos[0]?.mapping).toEqual([
      { environment: "dev", branch: "develop" },
      { environment: "prod", branch: "main" },
    ]);
    expect(inputs[0]?.workspaceId).toBeNull();
    expect(inputs[0]?.linkProjectKey).toBe("github.com/acme/web");
  });

  it("unticked suggestion is not applied, ticked one is", async () => {
    const suggestions: Tracker.DraftSuggestion[] = [
      {
        kind: "branch",
        target: "acme/web:prod",
        from: "none",
        to: "release",
        reason: "release looks like prod",
        accepted: false,
      },
    ];
    const h = harness([draft({ suggestions })]);
    await toReview(h);
    expect(q<HTMLInputElement>('input[data-suggestion="0"]').checked).toBe(false);
    click('[data-act="apply"]');
    await flush();
    const first = sent(h);
    expect(first[0]?.repos[0]?.mapping).toEqual([{ environment: "dev", branch: "develop" }]);

    const h2 = harness([draft({ suggestions })]);
    document.body.replaceChildren();
    await toReview(h2);
    tick('input[data-suggestion="0"]');
    click('[data-act="apply"]');
    await flush();
    const second = sent(h2);
    expect(second[0]?.repos[0]?.mapping).toEqual([
      { environment: "dev", branch: "develop" },
      { environment: "prod", branch: "release" },
    ]);
  });

  it("accepted environment-name suggestion becomes a rename", async () => {
    const suggestions: Tracker.DraftSuggestion[] = [
      {
        kind: "environment-name",
        target: "dev",
        from: "dev",
        to: "development",
        reason: "",
        accepted: false,
      },
    ];
    const h = harness([draft({ suggestions, existingEnvironments: ["dev"], workspaceId: "w9" })]);
    await toReview(h);
    tick('input[data-suggestion="0"]');
    click('[data-act="apply"]');
    await flush();
    const input = sent(h)[0];
    expect(input?.renames).toEqual([{ from: "dev", to: "development" }]);
    expect(input?.environments).toEqual(["development", "prod"]);
  });

  it("apply twice quickly calls trackerApplyTrackerDrafts once", async () => {
    const h = harness();
    await toReview(h);
    click('[data-act="apply"]');
    click('[data-act="apply"]');
    await flush();
    expect(h.applyFn).toHaveBeenCalledTimes(1);
  });

  it("partial apply keeps only the failed tab", async () => {
    const h = harness([draft(), draft({ group: "B", name: "Api", linkProject: "api" })]);
    h.applyFn.mockResolvedValueOnce(
      ok([
        { ok: true as const, workspaceId: "w1", repositoryIds: [] },
        { ok: false as const, error: "Name taken" },
      ]),
    );
    const { applied } = await toReview(h, ["web", "api"]);
    click('[data-act="apply"]');
    await flush();
    const tabs = document.querySelectorAll(".tai-dtab");
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.textContent).toContain("Api");
    expect(q(".tai-draft-error").textContent).toContain("Name taken");
    expect(q(".tai-toast").textContent).toBe("1 saved, 1 need attention");
    expect(applied).toHaveBeenCalledWith(["w1"]);
    expect(q<HTMLButtonElement>('[data-act="apply"]').disabled).toBe(false);
  });

  it("all applied closes the dialog and toasts", async () => {
    const h = harness();
    const { applied } = await toReview(h);
    click('[data-act="apply"]');
    await flush();
    expect(document.querySelector(".tai-dialog")).toBeNull();
    expect(q(".tai-toast").textContent).toBe("✅ 1 tracker saved · first sync started");
    expect(applied).toHaveBeenCalledWith(["w0"]);
  });

  it("Stop cancels the flow id that was passed to draft, before any event", async () => {
    const h = harness();
    let release: (value: Result<AiFillDraftResult>) => void = () => undefined;
    h.draftFn.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    openTrackerAiFill(h.api, { language: "en", onApplied: vi.fn() });
    await flush();
    tick('input[data-project="web"]');
    click('[data-act="draft"]');
    await flush();
    const id = sentFlowId(h, 0);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    h.emit({ flowId: id, icon: "repo", text: "web: acme/web · 3 branches" });
    h.emit({ flowId: "someone-else", icon: "repo", text: "not mine" });
    expect(q(".tai-log").textContent).toContain("web: acme/web · 3 branches");
    expect(q(".tai-log").textContent).not.toContain("not mine");
    click('[data-act="stop"]');
    expect(h.cancelFn).toHaveBeenCalledWith(id);
    release(ok({ flowId: id, drafts: [draft()], drafted: "ai", facts: FACTS }));
    await flush();
    // The stopped draft does not open Review: back on step 1.
    expect(document.querySelector('[data-act="apply"]')).toBeNull();
    expect(document.querySelector('[data-act="draft"]')).not.toBeNull();
  });

  it("branch name with <img onerror> renders as text", async () => {
    const evil = "<img src=x onerror=alert(1)>";
    const d = draft();
    d.repos[0] = repo("web", {
      dev: { branch: evil, confidence: "guess", reason: `<b>${evil}</b>` },
      prod: { branch: null, confidence: "none", reason: "" },
    });
    const h = harness([d]);
    await toReview(h);
    expect(document.querySelector(".tai-dialog img")).toBeNull();
    expect(document.querySelector(".tai-dialog b")).toBeNull();
    expect(q('select[data-cell="acme/web:dev"]').textContent).toContain(evil);
  });

  it("a repo without access is shown as No access and left out of apply", async () => {
    const d = draft();
    d.repos.push(
      repo(
        "api",
        {
          dev: { branch: null, confidence: "none", reason: "" },
          prod: { branch: null, confidence: "none", reason: "" },
        },
        { profileId: null },
      ),
    );
    const h = harness([d]);
    await toReview(h);
    expect(q('[data-repo="acme/api"]').textContent).toContain("No access");
    click('[data-act="apply"]');
    await flush();
    const input = sent(h)[0];
    expect(input?.repos.map((r) => r.name)).toEqual(["web"]);
  });

  it("refuses an invalid environment name inline", async () => {
    const h = harness();
    await toReview(h);
    const name = q<HTMLInputElement>('input[data-env="1"]');
    name.value = "bad name!";
    name.dispatchEvent(new Event("change", { bubbles: true }));
    expect(q(".tai-env-error").textContent).toContain("Not a valid name");
    expect(q<HTMLInputElement>('input[data-env="1"]').value).toBe("prod");
  });

  it("Ask sends the working drafts and lists the changed cells", async () => {
    const h = harness();
    const changed = draft();
    changed.repos[0] = repo("web", {
      dev: { branch: "develop", confidence: "sure", reason: "" },
      prod: { branch: "main", confidence: "sure", reason: "You said so" },
    });
    h.reviseFn.mockResolvedValueOnce(
      ok({ flowId: "f1", drafts: [changed], drafted: "ai", facts: FACTS }),
    );
    await toReview(h);
    q<HTMLInputElement>("[data-ask]").value = "prod is main";
    click('[data-act="ask"]');
    await flush();
    expect(h.reviseFn).toHaveBeenCalledWith(
      expect.objectContaining({ flowId: sentFlowId(h, 0), request: "prod is main" }),
    );
    expect(q(".tai-ask-result").textContent).toContain("web prod → main");
  });

  it("Esc closes the dialog", async () => {
    const h = harness();
    openTrackerAiFill(h.api, { language: "en", onApplied: vi.fn() });
    await flush();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector(".tai-dialog")).toBeNull();
  });

  it('Arabic: dir=rtl and strings from MESSAGES.trackerAiFillUi("ar")', async () => {
    const h = harness();
    openTrackerAiFill(h.api, { language: "ar", onApplied: vi.fn() });
    await flush();
    const T = MESSAGES.trackerAiFillUi("ar");
    expect(q(".tai-dialog").getAttribute("dir")).toBe("rtl");
    expect(q(".tai-title").textContent).toBe(T.title);
    expect(q('[data-row="notes"]').textContent).toContain(T.noOrigin);
    expect(q('button[data-mode="mix"]').textContent).toBe(T.modeMix);
  });
});

const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const optionTexts = (sel: string): string[] =>
  [...q<HTMLSelectElement>(sel).options].map((o) => o.textContent ?? "");
const pressEsc = (): void => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
};

describe("Fill with AI dialog: fix round 1", () => {
  it("the cell menu lists the repo's real branches and not mapped", async () => {
    const h = harness();
    await toReview(h);
    expect(optionTexts('select[data-cell="acme/web:prod"]')).toEqual([
      "— not mapped —",
      "develop",
      "main",
      "release",
    ]);
  });

  it("quick Stop + restart cancels only the old id and shows the new run's events", async () => {
    const h = harness();
    h.draftFn.mockReturnValue(new Promise(() => undefined));
    openTrackerAiFill(h.api, { language: "en", onApplied: vi.fn() });
    await flush();
    tick('input[data-project="web"]');
    click('[data-act="draft"]');
    await flush();
    const oldId = sentFlowId(h, 0);
    click('[data-act="stop"]');
    click('[data-act="draft"]');
    await flush();
    const newId = sentFlowId(h, 1);
    expect(newId).not.toBe(oldId);
    h.emit({ flowId: oldId, icon: "info", text: "stale line" });
    h.emit({ flowId: newId, icon: "info", text: "fresh line" });
    const log = q(".tai-log").textContent ?? "";
    expect(log).toContain("fresh line");
    expect(log).not.toContain("stale line");
    expect(h.cancelFn).toHaveBeenCalledTimes(1);
    expect(h.cancelFn).toHaveBeenCalledWith(oldId);
  });

  it("closing while Reading, before any event, cancels the id passed to draft and stops listening", async () => {
    const h = harness();
    h.draftFn.mockReturnValueOnce(new Promise(() => undefined));
    openTrackerAiFill(h.api, { language: "en", onApplied: vi.fn() });
    await flush();
    tick('input[data-project="web"]');
    click('[data-act="draft"]');
    await flush();
    const id = sentFlowId(h, 0);
    pressEsc();
    expect(document.querySelector(".tai-dialog")).toBeNull();
    expect(h.cancelFn).toHaveBeenCalledWith(id);
    expect(h.unsubscribe).toHaveBeenCalled();
  });

  it("Back from Review and drafting again cancels the previous id", async () => {
    const h = harness();
    await toReview(h);
    const first = sentFlowId(h, 0);
    click('[data-act="back"]');
    click('[data-act="draft"]');
    await flush();
    expect(h.cancelFn).toHaveBeenCalledWith(first);
    expect(sentFlowId(h, 1)).not.toBe(first);
  });

  it("while an Apply is pending Esc, Discard and Back do nothing; the late result still reports", async () => {
    const h = harness();
    const pending = deferred<Result<Tracker.ApplyDraftResult[]>>();
    h.applyFn.mockReturnValueOnce(pending.promise);
    const { applied } = await toReview(h);
    click('[data-act="apply"]');
    await flush();
    pressEsc();
    expect(document.querySelector(".tai-dialog")).not.toBeNull();
    expect(q<HTMLButtonElement>('[data-act="discard"]').disabled).toBe(true);
    expect(q<HTMLButtonElement>('[data-act="back"]').disabled).toBe(true);
    pending.resolve(ok([{ ok: true as const, workspaceId: "w9", repositoryIds: [] }]));
    await flush();
    expect(applied).toHaveBeenCalledWith(["w9"]);
    expect(q(".tai-toast").textContent).toContain("saved");
  });

  it("while asking, Esc and Back are blocked and the review inputs are disabled", async () => {
    const h = harness();
    const pending = deferred<Result<AiFillDraftResult>>();
    h.reviseFn.mockReturnValueOnce(pending.promise);
    await toReview(h);
    q<HTMLInputElement>("[data-ask]").value = "x";
    click('[data-act="ask"]');
    await flush();
    pressEsc();
    expect(document.querySelector(".tai-dialog")).not.toBeNull();
    expect(q<HTMLButtonElement>('[data-act="back"]').disabled).toBe(true);
    expect(q<HTMLSelectElement>('select[data-cell="acme/web:prod"]').disabled).toBe(true);
    expect(q<HTMLInputElement>("[data-name]").disabled).toBe(true);
    pending.resolve(ok({ flowId: "f1", drafts: [draft()], drafted: "ai", facts: FACTS }));
    await flush();
    expect(q<HTMLSelectElement>('select[data-cell="acme/web:prod"]').disabled).toBe(false);
  });

  describe("existing trackers and suggestions", () => {
    const existingDraft = (suggestions: Tracker.DraftSuggestion[]): Tracker.TrackerDraft =>
      draft({
        workspaceId: "w1",
        existingEnvironments: ["dev", "prod"],
        suggestions,
        repos: [
          repo(
            "web",
            {
              dev: { branch: "dev-old", confidence: "sure", reason: "Already set", locked: true },
              prod: { branch: null, confidence: "none", reason: "Not set" },
            },
            { existing: true },
          ),
        ],
      });
    const branchSuggestion: Tracker.DraftSuggestion = {
      kind: "branch",
      target: "acme/web:dev",
      from: "dev-old",
      to: "develop",
      reason: "develop is dev",
      accepted: false,
    };

    it("a cell already set on an existing repo is read-only", async () => {
      const h = harness([existingDraft([branchSuggestion])]);
      await toReview(h);
      expect(document.querySelector('select[data-cell="acme/web:dev"]')).toBeNull();
      expect(q('[data-locked="acme/web:dev"]').textContent).toContain("dev-old");
      expect(document.querySelector('select[data-cell="acme/web:prod"]')).not.toBeNull();
    });

    it("a gap whose reason says 'Already set' is not locked: editable and applied", async () => {
      const d = existingDraft([]);
      d.repos[0]!.cells.prod = { branch: "main", confidence: "guess", reason: "Already set" };
      const h = harness([d]);
      await toReview(h);
      expect(document.querySelector('select[data-cell="acme/web:prod"]')).not.toBeNull();
      choose('select[data-cell="acme/web:prod"]', "release");
      click('[data-act="apply"]');
      await flush();
      expect(sent(h)[0]?.repos[0]?.mapping).toEqual([{ environment: "prod", branch: "release" }]);
    });

    it("a ticked branch suggestion on a set cell goes into overrides, not mapping", async () => {
      const h = harness([existingDraft([branchSuggestion])]);
      await toReview(h);
      tick('input[data-suggestion="0"]');
      choose('select[data-cell="acme/web:prod"]', "main");
      click('[data-act="apply"]');
      await flush();
      const entry = sent(h)[0]?.repos[0];
      expect(entry?.overrides).toEqual([{ environment: "dev", branch: "develop" }]);
      expect(entry?.mapping).toEqual([{ environment: "prod", branch: "main" }]);
      expect(entry?.profileOverride).toBe(false);
    });

    it("unticked: no override at all", async () => {
      const h = harness([existingDraft([branchSuggestion])]);
      await toReview(h);
      click('[data-act="apply"]');
      await flush();
      expect(sent(h)[0]?.repos[0]?.overrides).toEqual([]);
    });

    it("a ticked profile suggestion sets profileOverride and the new profile", async () => {
      const h = harness([
        existingDraft([
          {
            kind: "profile",
            target: "acme/web",
            from: "p1",
            to: "p2",
            reason: "",
            accepted: false,
          },
        ]),
      ]);
      await toReview(h);
      tick('input[data-suggestion="0"]');
      click('[data-act="apply"]');
      await flush();
      const entry = sent(h)[0]?.repos[0];
      expect(entry?.profileOverride).toBe(true);
      expect(entry?.profileId).toBe("p2");
    });
  });

  it("Mixed account across repos, and each new repo picks its own", async () => {
    const d = draft();
    d.repos.push(
      repo("api", {
        dev: { branch: null, confidence: "none", reason: "" },
        prod: { branch: null, confidence: "none", reason: "" },
      }),
    );
    const h = harness([d]);
    (h.api.trackerListAccountProfiles as ReturnType<typeof vi.fn>).mockResolvedValue(
      ok([PROFILE, { ...PROFILE, id: "p2", label: "other", githubLogin: "o2" }]),
    );
    await toReview(h, ["web"]);
    choose('select[data-repo-account="acme/api"]', "p2");
    expect(q('select[data-account=""]').textContent).toContain("Mixed");
    click('[data-act="apply"]');
    await flush();
    expect(sent(h)[0]?.repos.map((r) => r.profileId)).toEqual(["p1", "p2"]);
  });

  it("Drafted without AI is per draft", async () => {
    const h = harness([
      draft({ drafted: "ai" }),
      draft({ group: "B", name: "Api", drafted: "heuristic" }),
    ]);
    await toReview(h, ["web", "api"]);
    expect(document.querySelector(".tai-heuristic")).toBeNull();
    click(".tai-dtab:nth-child(2)");
    expect(q(".tai-heuristic").textContent).toContain("Drafted without AI");
  });

  it("a new environment can't take an accepted rename target", async () => {
    const h = harness([
      draft({
        suggestions: [
          {
            kind: "environment-name",
            target: "dev",
            from: "dev",
            to: "development",
            reason: "",
            accepted: true,
          },
        ],
      }),
    ]);
    await toReview(h);
    click('[data-act="add-env"]');
    const input = q<HTMLInputElement>("[data-add-env]");
    input.value = "Development";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(q(".tai-env-error").textContent).toContain("already exists");
  });

  it("the renderer's env-name pattern is core's", () => {
    expect(ENV_NAME_PATTERN.source).toBe(CORE_ENV_NAME_PATTERN.source);
  });
});

describe("Fill with AI dialog: no access (manual-check fixes)", () => {
  const noAccess = (name: string) =>
    repo(name, { dev: { branch: null, confidence: "none", reason: "" } }, { profileId: null });
  const noAccessDraft = (over: Partial<Tracker.TrackerDraft> = {}) =>
    draft({ environments: ["dev"], repos: [noAccess("web")], ...over });

  it("a no-access row offers 'Add a GitHub account', which closes the dialog and calls back", async () => {
    const h = harness([noAccessDraft()]);
    const onAddAccount = vi.fn();
    openTrackerAiFill(h.api, { language: "en", onApplied: vi.fn(), onAddAccount });
    await flush();
    tick('input[data-project="web"]');
    click('[data-act="draft"]');
    await flush();
    const add = [...document.querySelectorAll<HTMLButtonElement>(".tai-matrix button")].find(
      (b) => b.textContent === "Add a GitHub account",
    );
    expect(add).toBeDefined();
    add?.click();
    expect(onAddAccount).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".tai-dialog")).toBeNull();
  });

  it("a new tracker with nothing applicable can't be applied and says why", async () => {
    const h = harness([noAccessDraft()]);
    await toReview(h);
    expect(q<HTMLButtonElement>('[data-act="apply"]').disabled).toBe(true);
    expect(document.body.textContent).toContain(
      "Add a GitHub account so the AI can read this repo.",
    );
    click('[data-act="apply"]');
    await flush();
    expect(h.applyFn).not.toHaveBeenCalled();
  });

  it("applies only the drafts that can be saved and says so in the button", async () => {
    const h = harness([
      noAccessDraft({ group: "A", name: "Web" }),
      draft({ group: "B", name: "Api" }),
    ]);
    await toReview(h, ["web", "api"]);
    expect(q('[data-act="apply"]').textContent).toBe("Apply 1 of 2 trackers");
    click('[data-act="apply"]');
    await flush();
    expect(sent(h)).toHaveLength(1);
    expect(sent(h)[0]?.name).toBe("Api");
  });

  it("the pill counts repos that need an account instead of 'All mapped'", async () => {
    const h = harness([noAccessDraft()]);
    await toReview(h);
    const foot = q('.tai-foot, .tai-footer, [data-act="apply"]').parentElement as HTMLElement;
    expect(foot.textContent).toContain("1 repo needs an account");
    expect(foot.textContent).not.toContain("All mapped");
  });

  it("the pill pluralises in English and Arabic", async () => {
    const h = harness([noAccessDraft({ repos: [noAccess("web"), noAccess("api")] })]);
    await toReview(h, ["web"], { language: "ar" });
    expect(document.body.textContent).toContain("مستودعان يحتاجان إلى حساب");
    const T = MESSAGES.trackerAiFillUi("en");
    expect(T.reposNeedAccount(3)).toBe("3 repos need an account");
    expect(MESSAGES.trackerAiFillUi("ar").reposNeedAccount(1)).toBe("مستودع واحد يحتاج إلى حساب");
  });

  it("the toast doesn't claim a sync when no repository was added", async () => {
    const h = harness([draft({ workspaceId: "w9", repos: [] })]);
    await toReview(h);
    click('[data-act="apply"]');
    await flush();
    expect(q(".tai-toast").textContent).toBe("✅ 1 tracker saved");
  });
});

describe("final review fixes in the dialog", () => {
  const suggestion = (over: Partial<Tracker.DraftSuggestion> = {}): Tracker.DraftSuggestion => ({
    kind: "branch",
    target: "acme/web:prod",
    from: "main",
    to: "release",
    reason: "release looks like prod",
    accepted: false,
    ...over,
  });

  it("I3 and M4: a suggestion names the repo and environment, and isolates only the data", async () => {
    for (const language of ["en", "ar"] as const) {
      document.body.replaceChildren();
      const h = harness([draft({ suggestions: [suggestion()] })]);
      await toReview(h, ["web"], { language });
      const row = q(".tai-suggestion-line");
      expect(q('[data-where="0"]').textContent).toBe("acme/web · prod");
      for (const part of ["where", "from", "to"]) {
        expect(q(`[data-${part}="0"]`).dir).toBe("ltr");
      }
      expect(q('[data-from="0"]').textContent).toBe("main");
      expect(q('[data-to="0"]').textContent).toBe("release");
      // The sentence itself follows the dialog's direction (no dir on the line or its row).
      expect(row.dir).toBe("");
      expect(row.textContent).toContain(language === "ar" ? "←" : "→");
      expect(row.textContent).toContain(language === "ar" ? "فرع" : "Branch");
    }
  });
  it("I3: an account suggestion names its repo; a rename needs no place", async () => {
    const h = harness([
      draft({
        suggestions: [
          suggestion({ kind: "profile", target: "acme/web", from: "p1", to: "p1" }),
          suggestion({ kind: "environment-name", target: "dev", from: "dev", to: "development" }),
        ],
        existingEnvironments: ["dev"],
        workspaceId: "w9",
      }),
    ]);
    await toReview(h);
    expect(q('[data-where="0"]').textContent).toBe("acme/web");
    expect(document.querySelector('[data-where="1"]')).toBeNull();
  });

  it("I7: log lines, cell reasons and refused requests are written in Arabic", async () => {
    const h = harness([
      draft({
        repos: [
          repo("web", {
            dev: {
              branch: "develop",
              confidence: "guess",
              reason: "develop is a usual DEV branch",
              reasonCode: { code: "usual-branch", params: { branch: "develop", env: "DEV" } },
            },
            prod: {
              branch: null,
              confidence: "none",
              reason: "AI wrote this",
            },
          }),
        ],
      }),
    ]);
    h.draftFn.mockImplementationOnce(async (input: { flowId: string }) => {
      h.emit({
        flowId: input.flowId,
        icon: "info",
        text: "Reading 2 projects",
        code: "reading",
        params: { count: 2 },
      });
      return ok({ flowId: input.flowId, drafts: [draft()], drafted: "ai" as const, facts: FACTS });
    });
    const handle = openTrackerAiFill(h.api, { language: "ar", onApplied: vi.fn() });
    await flush();
    tick('input[data-project="web"]');
    click('[data-act="draft"]');
    h.emit({
      flowId: sentFlowId(h, 0),
      icon: "info",
      text: "Reading 2 projects",
      code: "reading",
      params: { count: 2 },
    });
    expect(q(".tai-log").textContent).toContain("قراءة مشروعين");
    expect(q(".tai-log").textContent).not.toContain("Reading");
    handle.close();
    document.body.replaceChildren();

    const h2 = harness([
      draft({
        repos: [
          repo("web", {
            dev: {
              branch: "develop",
              confidence: "guess",
              reason: "develop is a usual DEV branch",
              reasonCode: { code: "usual-branch", params: { branch: "develop", env: "DEV" } },
            },
            prod: { branch: null, confidence: "none", reason: "AI wrote this" },
          }),
        ],
      }),
    ]);
    await toReview(h2, ["web"], { language: "ar" });
    const why = [...document.querySelectorAll(".tai-why")].map((n) => n.textContent ?? "");
    expect(why.some((t) => t.includes("اسم معتاد لفرع DEV"))).toBe(true);
    expect(why).toContain("AI wrote this");
    expect(why.some((t) => t.includes("usual"))).toBe(false);
  });
  it("I7: a refused request shows its Arabic wording", async () => {
    const h = harness();
    h.draftFn.mockResolvedValueOnce({
      ok: false,
      error: { kind: "other", message: "fill:no-origin:notes" },
    });
    await toReview(h, ["web"], { language: "ar" });
    expect(q(".tai-error").textContent).toContain("بلا مصدر على GitHub");
    expect(q(".tai-error").textContent).not.toContain("fill:");
  });

  it("I6: the label is the repo name and the tracker name is cut to 50", async () => {
    const long = "x".repeat(80);
    const h = harness([
      draft({
        name: long,
        repos: [repo("web", {}, { projectName: long })],
      }),
    ]);
    await toReview(h);
    expect(q<HTMLInputElement>("[data-name]").maxLength).toBe(50);
    click('[data-act="apply"]');
    await flush();
    const input = sent(h)[0];
    expect(input?.repos[0]?.label).toBe("web");
    expect(input?.name).toHaveLength(50);
  });
});
