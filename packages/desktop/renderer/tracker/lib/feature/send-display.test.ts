// PT lib/feature/send-display.test.ts, every case; plus Jarvis's sync and Arabic cases.
import { describe, expect, it } from "vitest";
import type { EnvironmentStatus } from "@jarvis/core/tracker";
import { environmentCell, repositoryStatus } from "../../__fixtures__/fake-tracker.js";
import {
  canSendTo,
  canSyncCopy,
  describeSendError,
  describeSyncError,
  isCopyConflicted,
  syncKey,
} from "./send-display.js";

/** A cell with one repo part per status, whatever the cell rolls up to. */
const cell = (environment: string, ...statuses: EnvironmentStatus[]) =>
  environmentCell(environment, statuses[0] ?? "missing", {
    repositories: statuses.map((status, i) =>
      repositoryStatus({ repositoryId: `repo-${i}`, environment, status }),
    ),
  });

const drift = (copyBranch: string, behind: number, unknown = false) => ({
  repositoryId: "repo-backend",
  environment: "uat",
  copyBranch,
  sourceBranch: "feature/login",
  behind: Array.from({ length: behind }, (_, i) => ({
    sha: `b${i}`,
    subject: "s",
    branchName: "feature/login",
  })),
  onlyOnCopy: [],
  unknownCommits: [],
  ...(unknown ? { unknown: { reason: "unreadable" as const, branchName: copyBranch } } : {}),
});

describe("send display", () => {
  it.each<EnvironmentStatus>(["missing", "partial", "unknown"])(
    "offers a send where a repo is %s",
    (status) => {
      expect(canSendTo(cell("dev", status), [])).toBe(true);
    },
  );

  it.each<EnvironmentStatus>(["in", "held", "pr-open", "blocked-by-stack", "not-targeted"])(
    "offers none where the only repo is %s",
    (status) => {
      expect(canSendTo(cell("dev", status), [])).toBe(false);
    },
  );

  it("judges each repo, not the rolled-up cell: one repo left to send is enough", () => {
    expect(canSendTo(cell("dev", "in", "pr-open", "missing"), [])).toBe(true);
    expect(canSendTo(cell("dev", "in", "pr-open", "not-targeted"), [])).toBe(false);
  });

  it("offers none where the feature's own hold is, whatever its repos read", () => {
    expect(canSendTo(cell("master", "missing"), [{ environment: "master" }])).toBe(false);
    expect(canSendTo(cell("dev", "missing"), [{ environment: "master" }])).toBe(true);
  });

  it("offers none where no repo of the feature has the environment", () => {
    expect(canSendTo(cell("sandbox"), [])).toBe(false);
  });

  it("words a planning error, naming the environment once: core's message already does", () => {
    expect(
      describeSendError(
        "dev",
        { kind: "conflict", message: "Nothing to send to dev: backend: already in dev." },
        "en",
      ),
    ).toBe("Couldn't plan the send: Nothing to send to dev: backend: already in dev.");
    expect(
      describeSendError("dev", { kind: "not-found", entity: "feature", message: "x" }, "en"),
    ).toBe("Couldn't plan the send to dev: this feature is gone.");
    expect(describeSendError("uat", { kind: "service-closed", message: "closed" }, "en")).toBe(
      "Couldn't plan the send to uat: the tracker is closed.",
    );
  });
});

// Jarvis only: PT tested these through the feature page; the words in both languages here.
describe("sync copy display", () => {
  it("offers a sync only where a readable copy is behind its source", () => {
    expect(canSyncCopy({ copyDrift: [drift("feature/login-uat", 1)] })).toBe(true);
    expect(canSyncCopy({ copyDrift: [drift("feature/login-uat", 0)] })).toBe(false);
    expect(canSyncCopy({ copyDrift: [drift("feature/login-uat", 2, true)] })).toBe(false);
    expect(canSyncCopy({ copyDrift: [] })).toBe(false);
  });

  it("holds a sync while a kept conflict sits on one of the part's copies", () => {
    const part = { repositoryId: "repo-backend", copyDrift: [drift("feature/login-uat", 1)] };
    expect(
      isCopyConflicted(part, [{ repositoryId: "repo-backend", copyBranch: "feature/login-uat" }]),
    ).toBe(true);
    expect(
      isCopyConflicted(part, [{ repositoryId: "repo-portal", copyBranch: "feature/login-uat" }]),
    ).toBe(false);
    expect(
      isCopyConflicted(part, [{ repositoryId: "repo-backend", copyBranch: "feature/login-dev" }]),
    ).toBe(false);
    expect(syncKey("uat", "repo-backend")).toBe("sync:uat:repo-backend");
  });

  it("words a sync plan error, the tracker closed included", () => {
    expect(describeSyncError({ kind: "conflict", message: "Nothing to sync in uat." }, "en")).toBe(
      "Couldn't plan the sync: Nothing to sync in uat.",
    );
    expect(describeSyncError({ kind: "service-closed", message: "closed" }, "en")).toBe(
      "Couldn't plan the sync: the tracker is closed.",
    );
  });

  it("words all of it in Arabic, the environment isolated", () => {
    const closed = describeSendError("dev", { kind: "service-closed", message: "c" }, "ar");
    expect(closed).toContain("⁨dev⁩");
    expect(closed).not.toContain("Couldn't");
    expect(describeSendError("dev", { kind: "conflict", message: "core says" }, "ar")).toContain(
      "core says",
    );
    expect(describeSyncError({ kind: "service-closed", message: "c" }, "ar")).not.toContain(
      "Couldn't",
    );
  });
});
