// @vitest-environment jsdom
//
// PT components/matrix/cells/status-cell.test.ts, every case, against the createElement cell. The
// reason tooltip is always in the DOM here (CSS shows it on hover and focus), so the cases read
// its text straight away instead of focusing first.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  EnvironmentStatus,
  FeatureEnvironmentStatus,
  FeatureHold,
  RepositoryEnvironmentStatus,
} from "@jarvis/core/tracker";
import { environmentCell, repositoryStatus } from "./__fixtures__/fake-tracker.js";
import { statusLabel } from "./lib/matrix/status-display.js";
import { createStatusCell, STATUS_APPEARANCE } from "./status-cell.js";

const EVERY_STATUS: EnvironmentStatus[] = [
  "in",
  "partial",
  "pr-open",
  "blocked-by-stack",
  "missing",
  "held",
  "not-targeted",
  "unknown",
];

const NAMES = new Map([
  ["repo-backend", "acme/backend"],
  ["repo-portal", "acme/portal"],
]);

function mountCell(
  cell: FeatureEnvironmentStatus | RepositoryEnvironmentStatus,
  holds: FeatureHold[] = [],
  language: "ar" | "en" = "en",
) {
  const onOpen = vi.fn();
  const { element: node, dispose } = createStatusCell({
    featureId: "F-0042",
    cell,
    repositoryNames: NAMES,
    holds,
    language,
    onOpen,
  });
  document.body.append(node);
  const link = node.querySelector<HTMLAnchorElement>(".tracker-cell");
  if (link === null) throw new Error("no cell link");
  const reason = (): string => node.querySelector(".tracker-cell-reason")?.textContent ?? "";
  return { node, link, reason, onOpen, dispose };
}

const badges = (link: HTMLElement, kind: "flag" | "drift"): string[] =>
  [...link.querySelectorAll(`.tracker-cell-badge--${kind}`)].map(
    (badge) => badge.textContent ?? "",
  );

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("the status cell", () => {
  it.each(EVERY_STATUS)("shows %s with its own icon and an aria-label in words", (status) => {
    const { link } = mountCell(environmentCell("uat", status));

    expect(link.dataset.status).toBe(status);
    expect(link.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe(status);
    expect(link.getAttribute("aria-label")).toBe(`uat: ${statusLabel(status, "en")}`);
  });

  it("gives every status its own icon and tone", () => {
    const icons = new Set(EVERY_STATUS.map((status) => STATUS_APPEARANCE[status].icon));
    const tones = new Set(EVERY_STATUS.map((status) => STATUS_APPEARANCE[status].tone));
    expect(icons.size).toBe(EVERY_STATUS.length);
    expect(tones.size).toBe(EVERY_STATUS.length);
  });

  it("draws unknown unlike in and missing: another icon, tone and a dashed frame", () => {
    const looks = (status: EnvironmentStatus) => {
      const { link } = mountCell(environmentCell("dev", status));
      return {
        icon: link.querySelector("[data-icon]")?.outerHTML.replace(/data-icon="[^"]*"/, ""),
        classes: link.className,
      };
    };

    const unknown = looks("unknown");
    const inside = looks("in");
    const missing = looks("missing");

    expect(unknown.icon).not.toBe(inside.icon);
    expect(unknown.icon).not.toBe(missing.icon);
    expect(unknown.classes).toContain("tracker-tone--unknown");
    expect(unknown.classes).toContain("tracker-cell--dashed");
    expect(inside.classes).not.toContain("tracker-cell--dashed");
    expect(missing.classes).not.toContain("tracker-cell--dashed");
  });

  it("draws not-targeted without a frame", () => {
    const { link } = mountCell(environmentCell("dev", "not-targeted"));
    expect(link.className).toContain("tracker-cell--frameless");
    expect(mountCell(environmentCell("dev", "in")).link.className).not.toContain(
      "tracker-cell--frameless",
    );
  });

  it("shows PR flag badges and a drift badge, and words them in the aria-label", () => {
    const { link } = mountCell(
      environmentCell("uat", "pr-open", {
        flags: ["conflict", "checks-failing", "review-pending", "draft"],
        copyDrift: true,
      }),
    );

    expect(badges(link, "flag")).toEqual(["conflict", "checks failing", "review pending", "draft"]);
    expect(badges(link, "drift")).toEqual(["drift"]);
    // Problems that block a merge stand out; the rest stay quiet.
    const flagged = [...link.querySelectorAll<HTMLElement>(".tracker-cell-badge--flag")];
    expect(flagged.map((badge) => badge.classList.contains("tracker-cell-badge--bad"))).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(link.getAttribute("aria-label")).toBe(
      "uat: PR open, conflict, checks failing, review pending, draft, copy drift",
    );
  });

  it("shows no badges for a plain cell", () => {
    const { link } = mountCell(environmentCell("dev", "in"));

    expect(badges(link, "flag")).toEqual([]);
    expect(badges(link, "drift")).toEqual([]);
  });

  it("links to the feature and opens it on click", () => {
    const { link, onOpen } = mountCell(environmentCell("dev", "missing"));

    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toContain("F-0042");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(onOpen).toHaveBeenCalledWith("F-0042");
  });

  it("is focusable from the keyboard", () => {
    const { link } = mountCell(environmentCell("dev", "in"));

    expect(link.getAttribute("tabindex")).not.toBe("-1");
    expect(link.getAttribute("href")).toBeTruthy();
    link.focus();
    expect(document.activeElement).toBe(link);
  });

  it("describes itself by its reason tooltip", () => {
    const { node, link } = mountCell(environmentCell("dev", "in"));
    const tip = node.querySelector(".tracker-cell-reason") as HTMLElement;

    expect(tip.getAttribute("role")).toBe("tooltip");
    expect(tip.id).not.toBe("");
    expect(link.getAttribute("aria-describedby")).toBe(tip.id);
    expect(
      mountCell(environmentCell("dev", "in")).node.querySelector(".tracker-cell-reason")?.id,
    ).not.toBe(tip.id);
  });

  it("explains the reason: status, PRs with flags, missing count, per repo", () => {
    const { reason } = mountCell(
      environmentCell("uat", "partial", {
        flags: ["conflict"],
        repositories: [
          repositoryStatus({
            environment: "uat",
            status: "partial",
            missingCommits: [
              { sha: "a1", subject: "one", branchName: "feature/login" },
              { sha: "a2", subject: "two", branchName: "feature/login" },
            ],
            pullRequests: [
              {
                number: 17,
                title: "Login page to uat",
                url: "https://github.invalid/17",
                headRef: "feature/login",
                flags: ["conflict"],
              },
            ],
          }),
          repositoryStatus({ repositoryId: "repo-portal", environment: "uat", status: "in" }),
        ],
      }),
    );

    const text = reason();
    expect(text).toContain("uat: Partly in");
    expect(text).toContain("acme/backend");
    expect(text).toContain("2 commits missing");
    expect(text).toContain("#17 Login page to uat");
    expect(text).toContain("conflict");
    expect(text).toContain("acme/portal");
    expect(text).toContain("In");
  });

  it("writes a PR number in Arabic digits in Arabic", () => {
    const { reason } = mountCell(
      environmentCell("uat", "partial", {
        repositories: [
          repositoryStatus({
            environment: "uat",
            status: "partial",
            pullRequests: [
              {
                number: 17,
                title: "Login page to uat",
                url: "https://github.invalid/17",
                headRef: "feature/login",
                flags: [],
              },
            ],
          }),
        ],
      }),
      [],
      "ar",
    );

    expect(reason()).toContain("#١٧ Login page to uat");
    expect(reason()).not.toContain("17");
  });

  it("explains why a cell is unknown", () => {
    const { reason } = mountCell(
      environmentCell("dev", "unknown", {
        repositories: [
          repositoryStatus({
            status: "unknown",
            unknown: { reason: "unreadable", branchName: "feature/login", detail: "no-boundary" },
          }),
        ],
      }),
    );

    expect(reason()).toContain("Couldn't read feature/login (no-boundary)");
  });

  it("shows the hold note, from the repo or from the feature when no repo has the environment", () => {
    const hold = { environment: "master", note: "Wait for the audit", createdAt: "2026-11-01" };
    const fromRepo = mountCell(
      environmentCell("master", "held", {
        repositories: [repositoryStatus({ environment: "master", status: "held", hold })],
      }),
    );
    expect(fromRepo.reason()).toContain("Held: Wait for the audit");

    const fromFeature = mountCell(environmentCell("master", "held", { repositories: [] }), [hold]);
    expect(fromFeature.reason()).toContain("Held: Wait for the audit");
    expect(fromFeature.reason()).toContain("No repo of this feature has this environment");
  });

  it("summarises copy drift", () => {
    const { reason } = mountCell(
      environmentCell("dev", "in", {
        copyDrift: true,
        repositories: [
          repositoryStatus({
            copyDrift: [
              {
                repositoryId: "repo-backend",
                environment: "dev",
                copyBranch: "feature/login-dev",
                sourceBranch: "feature/login",
                behind: [{ sha: "b1", subject: "fix", branchName: "feature/login" }],
                onlyOnCopy: [],
                unknownCommits: [],
              },
            ],
          }),
        ],
      }),
    );

    expect(reason()).toContain("feature/login-dev is 1 commit behind feature/login");
  });

  it("marks a repo part as drifting when any copy is behind", () => {
    const part = repositoryStatus({
      environment: "dev",
      status: "in",
      copyDrift: [
        {
          repositoryId: "repo-backend",
          environment: "dev",
          copyBranch: "c",
          sourceBranch: null,
          behind: [{ sha: "b1", subject: "fix", branchName: "feature/login" }],
          onlyOnCopy: [],
          unknownCommits: [],
        },
      ],
    } as Partial<RepositoryEnvironmentStatus>);
    const { link, reason } = mountCell(part);

    expect(badges(link, "drift")).toEqual(["drift"]);
    expect(reason()).toContain("c is 1 commit behind its source");
  });

  it("shows one repo part on its own, without repo headings", () => {
    const { link, reason } = mountCell(repositoryStatus({ environment: "uat", status: "missing" }));

    expect(link.getAttribute("aria-label")).toBe("uat: Missing");
    expect(reason()).toContain("uat: Missing");
    expect(reason()).not.toContain("acme/backend");
  });

  it("renders hostile PR titles and branch names as text", () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const { reason } = mountCell(
      environmentCell("uat", "pr-open", {
        repositories: [
          repositoryStatus({
            environment: "uat",
            status: "unknown",
            unknown: { reason: "no-commits", branchName: hostile },
            pullRequests: [
              {
                number: 1,
                title: hostile,
                url: "https://github.invalid/1",
                headRef: hostile,
                flags: [],
              },
            ],
          }),
        ],
      }),
    );

    expect(reason()).toContain(hostile);
    expect(document.body.querySelector("img")).toBeNull();
  });

  it("lists an in repo’s PRs as left open, without their flags", () => {
    const { link, reason } = mountCell(
      environmentCell("uat", "partial", {
        // As core rolls it up: only parts not yet in give flags.
        flags: ["draft"],
        repositories: [
          repositoryStatus({
            environment: "uat",
            status: "in",
            flags: ["conflict"],
            pullRequests: [
              {
                number: 5,
                title: "Stale copy PR",
                url: "https://github.invalid/5",
                headRef: "feature/login",
                flags: ["conflict"],
              },
            ],
          }),
          repositoryStatus({
            repositoryId: "repo-portal",
            environment: "uat",
            status: "pr-open",
            flags: ["draft"],
            pullRequests: [
              {
                number: 9,
                title: "Portal to uat",
                url: "https://github.invalid/9",
                headRef: "feature/login",
                flags: ["draft"],
              },
            ],
          }),
        ],
      }),
    );

    expect(badges(link, "flag")).toEqual(["draft"]);
    expect(link.getAttribute("aria-label")).toBe("uat: Partly in, draft");
    const text = reason();
    expect(text).toContain("#5 Stale copy PR (left open)");
    expect(text).not.toContain("conflict");
    expect(text).toMatch(/#9 Portal to uat\s+\(draft\)/);
  });

  it("shows no flags on a repo part that is in", () => {
    const { link } = mountCell(
      repositoryStatus({ environment: "uat", status: "in", flags: ["checks-failing"] }),
    );

    expect(badges(link, "flag")).toEqual([]);
    expect(link.getAttribute("aria-label")).toBe("uat: In");
  });

  it("says why a cell is blocked by its stack", () => {
    const { reason } = mountCell(environmentCell("uat", "blocked-by-stack"));

    expect(reason()).toContain("Its stack isn't merged together yet; see the feature");
  });

  it("reads an empty hold note as Held", () => {
    const hold = { environment: "master", note: "", createdAt: "2026-11-01" };
    const fromRepo = mountCell(
      environmentCell("master", "held", {
        repositories: [repositoryStatus({ environment: "master", status: "held", hold })],
      }),
    );
    expect(fromRepo.reason()).toContain("Held");
    expect(fromRepo.reason()).not.toContain("Held:");

    const fromFeature = mountCell(environmentCell("master", "held", { repositories: [] }), [hold]);
    expect(fromFeature.reason()).toContain("Held");
    expect(fromFeature.reason()).not.toContain("Held:");
  });

  it("words the cell in Arabic, keeping the environment and branch names left to right", () => {
    const { link, node } = mountCell(
      environmentCell("uat", "pr-open", { flags: ["conflict"], copyDrift: true }),
      [],
      "ar",
    );

    expect(link.getAttribute("aria-label")).toBe(
      `uat: ${statusLabel("pr-open", "ar")}، تعارض، انحراف نسخة`,
    );
    expect(badges(link, "flag")).toEqual(["تعارض"]);
    const env = node.querySelector<HTMLElement>(".tracker-cell-reason-env");
    expect(env?.dir).toBe("ltr");
    expect(env?.textContent).toBe("uat");
  });
});

describe("the status cell's tone", () => {
  const css = readFileSync("packages/desktop/renderer/styles.css", "utf8");
  const rule = (selector: string): string => {
    const start = css.indexOf(`${selector} {`);
    if (start === -1) throw new Error(`styles.css has no ${selector}`);
    return css.slice(start, css.indexOf("}", start));
  };

  // The accent means live, unsaved, focused or selected (styles.css :root): never a status.
  it("paints pr-open with the info tokens, not the accent", () => {
    const prOpen = rule(".tracker-tone--pr-open");
    expect(prOpen).not.toMatch(/--accent/);
    expect(prOpen).toContain("var(--info-text)");
    expect(prOpen).toContain("var(--info)");
    expect(prOpen).toContain("var(--info-quiet)");
    const root = css.slice(0, css.indexOf("}") + 1);
    for (const token of ["--info:", "--info-quiet:", "--info-text:"]) expect(root).toContain(token);
  });

  // The feature page's status badge sets its own solid border after .tracker-cell--dashed, so
  // unknown needs a rule of its own to keep the dashed frame there.
  it("keeps the feature page's unknown status badge dashed", () => {
    expect(rule(".tracker-status-badge")).toContain("solid");
    expect(rule(".tracker-status-badge.tracker-cell--dashed")).toContain("border-style: dashed");
  });
});

describe("the reason tooltip's place", () => {
  const rect = (top: number, bottom: number, left = 40, right = 100): DOMRect =>
    ({
      top,
      bottom,
      left,
      right,
      width: right - left,
      height: bottom - top,
      x: left,
      y: top,
    }) as DOMRect;

  function mountInPane(anchor: DOMRect) {
    const pane = document.createElement("section");
    pane.className = "tracker-pane";
    document.body.append(pane);
    const { node, link } = mountCell(environmentCell("uat", "partial"));
    pane.append(node);
    const tip = node.querySelector(".tracker-cell-reason") as HTMLElement;
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(rect(0, 300, 0, 800));
    vi.spyOn(link, "getBoundingClientRect").mockReturnValue(anchor);
    vi.spyOn(tip, "getBoundingClientRect").mockReturnValue(rect(0, 120, 0, 200));
    return { node, link, tip };
  }

  it("opens below the cell when there is room under it in the pane", () => {
    const { node, tip } = mountInPane(rect(20, 48));
    node.dispatchEvent(new Event("pointerenter"));

    expect(tip.classList.contains("tracker-cell-reason--above")).toBe(false);
    expect(tip.style.top).toBe("54px");
    expect(tip.style.left).toBe("40px");
  });

  it("flips above the cell when the pane has no room below, on focus too", () => {
    const { link, tip } = mountInPane(rect(270, 298));
    link.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));

    expect(tip.classList.contains("tracker-cell-reason--above")).toBe(true);
    // Fixed from the cell's rect, so it never widens the pane's scroll area.
    expect(tip.style.top).toBe(`${270 - 6 - 120}px`);
  });
});

describe("dismissing the reason tooltip", () => {
  const pressEscape = (): void => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  };
  const dismissed = (node: HTMLElement): boolean =>
    node.classList.contains("tracker-cell-wrap--dismissed");

  it("hides on Escape while focused, until focus leaves", () => {
    const { node, link } = mountCell(environmentCell("dev", "in"));
    link.focus();
    pressEscape();
    expect(dismissed(node)).toBe(true);
    link.blur();
    expect(dismissed(node)).toBe(false);
  });

  it("hides on Escape while hovered with focus elsewhere, until the pointer leaves", () => {
    const { node } = mountCell(environmentCell("dev", "in"));
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    elsewhere.focus();
    const matches = node.matches.bind(node);
    vi.spyOn(node, "matches").mockImplementation((selector) =>
      selector === ":hover" ? true : matches(selector),
    );

    pressEscape();
    expect(dismissed(node)).toBe(true);
    expect(document.activeElement).toBe(elsewhere);
    node.dispatchEvent(new Event("pointerleave"));
    expect(dismissed(node)).toBe(false);
  });

  it("ignores Escape while it is not showing, and after dispose", () => {
    const { node, link, dispose } = mountCell(environmentCell("dev", "in"));
    pressEscape();
    expect(dismissed(node)).toBe(false);

    link.focus();
    dispose();
    pressEscape();
    expect(dismissed(node)).toBe(false);
  });
});
