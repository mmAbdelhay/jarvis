// @vitest-environment jsdom
import type * as Tracker from "@jarvis/core/tracker";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import type { AiFillDraftResult, AiFillEvent, AiFillProject } from "../src/tracker-ai-fill.js";
import { openTrackerAiFill, type TrackerAiFillApi } from "./tracker-ai-fill.js";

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

interface Harness {
  api: TrackerAiFillApi;
  draftFn: ReturnType<typeof vi.fn>;
  reviseFn: ReturnType<typeof vi.fn>;
  cancelFn: ReturnType<typeof vi.fn>;
  applyFn: ReturnType<typeof vi.fn>;
  emit: (event: AiFillEvent) => void;
}

function harness(
  drafts: Tracker.TrackerDraft[] = [draft()],
  drafted: "ai" | "heuristic" = "ai",
): Harness {
  let listener: ((event: AiFillEvent) => void) | undefined;
  const draftFn = vi.fn(
    async (): Promise<Result<AiFillDraftResult>> => ok({ flowId: "f1", drafts, drafted }),
  );
  const reviseFn = vi.fn(
    async (): Promise<Result<AiFillDraftResult>> => ok({ flowId: "f1", drafts, drafted }),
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
    }),
    trackerListAccountProfiles: vi.fn(async () => ok([PROFILE])),
  } as unknown as TrackerAiFillApi;
  return { api, draftFn, reviseFn, cancelFn, applyFn, emit: (e) => listener?.(e) };
}

const sent = (h: Harness, call = 0): Tracker.ApplyDraftInput[] =>
  (h.applyFn.mock.calls[call]?.[0] ?? []) as Tracker.ApplyDraftInput[];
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
    const select = q<HTMLSelectElement>('select[data-cell="acme/web:prod"]');
    // The branch is offered because a suggestion or cell names it; add via the option list.
    const option = document.createElement("option");
    option.value = "main";
    option.textContent = "main";
    select.append(option);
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

  it("Stop calls trackerAiFillCancel with the flow id that arrived first by event", async () => {
    const h = harness();
    let release: (value: Result<AiFillDraftResult>) => void = () => undefined;
    h.draftFn.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    openTrackerAiFill(h.api, { language: "en", onApplied: vi.fn() });
    await flush();
    tick('input[data-project="web"]');
    click('[data-act="draft"]');
    await flush();
    h.emit({ flowId: "flow-7", icon: "repo", text: "web: acme/web · 3 branches" });
    expect(q(".tai-log").textContent).toContain("web: acme/web · 3 branches");
    click('[data-act="stop"]');
    expect(h.cancelFn).toHaveBeenCalledWith("flow-7");
    release(ok({ flowId: "flow-7", drafts: [draft()], drafted: "ai" }));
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
    h.reviseFn.mockResolvedValueOnce(ok({ flowId: "f1", drafts: [changed], drafted: "ai" }));
    await toReview(h);
    q<HTMLInputElement>("[data-ask]").value = "prod is main";
    click('[data-act="ask"]');
    await flush();
    expect(h.reviseFn).toHaveBeenCalledWith(
      expect.objectContaining({ flowId: "f1", request: "prod is main" }),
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
