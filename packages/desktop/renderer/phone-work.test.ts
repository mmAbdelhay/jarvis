// @vitest-environment jsdom
// Settings → Work from your phone.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import { openPhoneWork } from "./phone-work.js";

const ui = MESSAGES.phoneWorkUi("en");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const host = () => document.getElementById("settings-phone-work")!;
const sha = "a".repeat(40);

const item = (patch: object = {}) => ({
  from: "Pixel",
  branch: "main",
  sha,
  ref: "refs/jarvis/Pixel/main",
  merged: false,
  ahead: 1,
  commits: [{ sha, subject: "fix greeting", author: "Me", at: 0 }],
  files: [{ path: "greet.ts", status: "M", insertions: 2, deletions: 1 }],
  conflicts: false,
  conflictFiles: [],
  ...patch,
});
const arrived = (items: object[], patch: object = {}) => ({
  ok: true,
  project: "app",
  currentBranch: "master",
  clean: true,
  items,
  ...patch,
});

const copyArrived = vi.fn();
const copyTake = vi.fn();
const copyDiscard = vi.fn();
const copyFileDiff = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = `<div id="settings-work-title"></div><div id="settings-phone-work"></div>`;
  copyArrived.mockResolvedValue(arrived([item()]));
  copyTake.mockResolvedValue({ ok: true, branch: "master", sha, result: "merged" });
  copyDiscard.mockResolvedValue({ ok: true, removed: 1 });
  (window as unknown as { jarvis: object }).jarvis = {
    listProjectAccess: vi.fn().mockResolvedValue([{ project: "app" }]),
    copyArrived,
    copyTake,
    copyDiscard,
    copyFileDiff,
  };
});

const button = (name: string) =>
  [...host().querySelectorAll("button")].find((b) => b.textContent === name)!;

describe("work from the phone", () => {
  it("lists what arrived, and merges exactly what was shown", async () => {
    await openPhoneWork();
    expect(host().textContent).toContain("fix greeting");
    expect(host().textContent).toContain("greet.ts");
    button(ui.merge("master")).click();
    await flush();
    expect(copyTake).toHaveBeenCalledWith("app", {
      from: "Pixel",
      branch: "main",
      sha,
      mode: "merge",
    });
  });

  it("says when nothing is waiting", async () => {
    copyArrived.mockResolvedValue(arrived([]));
    await openPhoneWork();
    expect(host().textContent).toContain(ui.none);
  });

  it("shows conflicts and will not merge them, but can keep them on a branch", async () => {
    copyArrived.mockResolvedValue(
      arrived([item({ conflicts: true, conflictFiles: ["greet.ts"] })]),
    );
    await openPhoneWork();
    expect(host().textContent).toContain(ui.conflicts);
    expect(button(ui.merge("master")).disabled).toBe(true);
    button(ui.newBranch).click();
    await flush();
    expect(copyTake).toHaveBeenCalledWith("app", {
      from: "Pixel",
      branch: "main",
      sha,
      mode: "branch",
      name: "phone/main",
    });
  });

  it("will not merge into uncommitted work", async () => {
    copyArrived.mockResolvedValue(arrived([item()], { clean: false }));
    await openPhoneWork();
    expect(button(ui.merge("master")).disabled).toBe(true);
    expect(host().textContent).toContain(ui.dirty);
  });

  it("asks twice before discarding", async () => {
    await openPhoneWork();
    button(ui.discard).click();
    expect(copyDiscard).not.toHaveBeenCalled();
    button(ui.discardSure).click();
    await flush();
    expect(copyDiscard).toHaveBeenCalledWith("app", "Pixel", "main");
  });

  it("shows a refusal in its own words", async () => {
    copyTake.mockResolvedValue({ ok: false, reason: "moved", text: "It moved." });
    await openPhoneWork();
    button(ui.merge("master")).click();
    await flush();
    expect(host().textContent).toContain("It moved.");
  });

  it("shows a file's diff on demand", async () => {
    copyFileDiff.mockResolvedValue({
      ok: true,
      diff: {
        hunks: [{ header: "@@", lines: [{ kind: "added", text: "hello", newNumber: 1 }] }],
      },
    });
    await openPhoneWork();
    host().querySelector<HTMLButtonElement>(".phone-work-file")!.click();
    await flush();
    expect(copyFileDiff).toHaveBeenCalledWith("app", "Pixel", "main", "greet.ts");
    expect(host().textContent).toContain("hello");
  });
});
