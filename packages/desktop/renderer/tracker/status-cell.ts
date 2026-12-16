// One environment cell of a feature, or one repo's part of it (PT components/matrix/cells/
// status-cell.vue, cell-badge.vue, status-icon.vue, status-appearance.ts; catalog §4.4). Used by
// the matrix and Compare. The cell is a link to the feature page; its reason tooltip says why,
// repo by repo. Branch names and PR titles come from git and GitHub: every string goes in
// through textContent.
import type {
  EnvironmentStatus,
  EnvironmentStatusPullRequest,
  FeatureEnvironmentStatus,
  FeatureHold,
  PrOpenFlag,
  RepositoryEnvironmentStatus,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import { el, ltr, setText } from "./dom.js";
import { icon, type TrackerIcon } from "./icons.js";
import {
  describeUnknown,
  driftLabel,
  flagLabel,
  statusLabel,
} from "./lib/matrix/status-display.js";

type Language = "ar" | "en";

export type StatusAppearance = {
  icon: TrackerIcon;
  /** The `tracker-tone--*` class: its colours are :root tokens, set in styles.css. */
  tone: string;
  /** `unknown` gets a dashed frame so it never passes for `in` or `missing`; not-targeted none. */
  frame: "solid" | "dashed" | "none";
};

// PT's status tokens (catalog §4.2) mapped onto Jarvis's :root tokens in styles.css:
// in → --good, partial → --warn, pr-open → --info (never the accent, which means live, unsaved,
// focused or selected), blocked-by-stack → --ooo,
// missing → --bad, held → --text-secondary on --selected, not-targeted → --text-muted with no
// frame, unknown → --text on a dashed --text-dim frame.
export const STATUS_APPEARANCE: Record<EnvironmentStatus, StatusAppearance> = {
  in: { icon: "circle-check", tone: "tracker-tone--in", frame: "solid" },
  partial: { icon: "contrast", tone: "tracker-tone--partial", frame: "solid" },
  "pr-open": { icon: "git-pull-request-arrow", tone: "tracker-tone--pr-open", frame: "solid" },
  "blocked-by-stack": { icon: "link", tone: "tracker-tone--blocked", frame: "solid" },
  missing: { icon: "circle-x", tone: "tracker-tone--missing", frame: "solid" },
  held: { icon: "circle-pause", tone: "tracker-tone--held", frame: "solid" },
  "not-targeted": { icon: "minus", tone: "tracker-tone--not-targeted", frame: "none" },
  unknown: { icon: "circle-question", tone: "tracker-tone--unknown", frame: "dashed" },
};

/** The status icon on its own (PT status-icon.vue), e.g. for the legend. */
export function statusIcon(status: EnvironmentStatus, size = 16): SVGSVGElement {
  const appearance = STATUS_APPEARANCE[status];
  const svg = icon(appearance.icon, size, `tracker-cell-icon ${appearance.tone}`);
  svg.setAttribute("data-icon", status);
  return svg;
}

// Problems that block a merge stand out; the rest stay quiet.
const LOUD_FLAGS: ReadonlySet<PrOpenFlag> = new Set(["conflict", "checks-failing"]);

/** A PR flag's or drift's badge (PT cell-badge.vue). */
export function cellBadge(badge: PrOpenFlag | "drift", language: Language): HTMLElement {
  if (badge === "drift") {
    return el("span", "tracker-cell-badge tracker-cell-badge--drift", driftLabel(language));
  }
  const tone = LOUD_FLAGS.has(badge) ? "tracker-cell-badge--bad" : "tracker-cell-badge--quiet";
  return el(
    "span",
    `tracker-cell-badge tracker-cell-badge--flag ${tone}`,
    flagLabel(badge, language),
  );
}

export type StatusCellOptions = {
  featureId: string;
  /** A feature cell with its repos, or one repo's part. */
  cell: FeatureEnvironmentStatus | RepositoryEnvironmentStatus;
  /** Display names by repo id, for the reason. */
  repositoryNames?: ReadonlyMap<string, string>;
  /** The feature's holds: a cell with no repo part reads its hold note from here. */
  holds?: readonly FeatureHold[];
  language: Language;
  /** Opens the feature page (the cell is a link to it). */
  onOpen(featureId: string): void;
};

type ReasonSection = {
  /** The repo's name; null for one repo's own cell. */
  heading: string | null;
  status: EnvironmentStatus;
  lines: string[];
  pullRequests: EnvironmentStatusPullRequest[];
};

const isFeatureCell = (
  cell: FeatureEnvironmentStatus | RepositoryEnvironmentStatus,
): cell is FeatureEnvironmentStatus => "repositories" in cell;

let reasonIds = 0;

/** The gap between the cell and its tooltip, as the CSS hover bridge spans it. */
const REASON_GAP = 6;

type Box = Pick<DOMRect, "top" | "bottom">;

/**
 * Below the cell when the tooltip fits under it inside the bounds (the pane, within the window),
 * else above when it fits there, else wherever there is more room.
 */
export function reasonPlacement(anchor: Box, tipHeight: number, bounds: Box): "above" | "below" {
  const below = bounds.bottom - anchor.bottom - REASON_GAP;
  const above = anchor.top - bounds.top - REASON_GAP;
  if (tipHeight <= below) return "below";
  if (tipHeight <= above) return "above";
  return above > below ? "above" : "below";
}

export type StatusCell = {
  readonly element: HTMLElement;
  /** Removes the document listeners the tooltip uses. */
  dispose(): void;
};

export function createStatusCell(options: StatusCellOptions): StatusCell {
  const { cell, language } = options;
  const T = MESSAGES.trackerStatusUi(language);
  const appearance = STATUS_APPEARANCE[cell.status];
  const label = (status: EnvironmentStatus): string => statusLabel(status, language);
  const flagWords = (flags: readonly PrOpenFlag[]): string[] =>
    flags.map((flag) => flagLabel(flag, language));

  const drifting = isFeatureCell(cell)
    ? cell.copyDrift
    : cell.copyDrift.some((drift) => drift.behind.length > 0);
  // A repo already `in` may have a PR left open; its flags say nothing about what's still to do.
  // Core already leaves those out of a feature cell's flags.
  const flags: readonly PrOpenFlag[] =
    !isFeatureCell(cell) && cell.status === "in" ? [] : cell.flags;

  const holdLine = (note: string): string => (note.trim() === "" ? T.held : T.heldNote(note));
  const repositoryLines = (part: RepositoryEnvironmentStatus): string[] => {
    const lines: string[] = [];
    if (part.missingCommits.length > 0) lines.push(T.missing(part.missingCommits.length));
    if (part.unknown !== undefined) lines.push(describeUnknown(part.unknown, language));
    if (part.hold !== undefined) lines.push(holdLine(part.hold.note));
    for (const drift of part.copyDrift) {
      if (drift.behind.length > 0) {
        lines.push(
          T.behind(drift.copyBranch, drift.behind.length, drift.sourceBranch ?? undefined),
        );
      }
    }
    return lines;
  };
  const sectionFor = (
    part: RepositoryEnvironmentStatus,
    heading: string | null,
  ): ReasonSection => ({
    heading,
    status: part.status,
    lines: repositoryLines(part),
    pullRequests: part.pullRequests,
  });
  const sections = (): ReasonSection[] => {
    if (!isFeatureCell(cell)) return [sectionFor(cell, null)];
    if (cell.repositories.length > 0) {
      return cell.repositories.map((part) =>
        sectionFor(part, options.repositoryNames?.get(part.repositoryId) ?? part.repositoryId),
      );
    }
    const hold = options.holds?.find((candidate) => candidate.environment === cell.environment);
    return [
      {
        heading: null,
        status: cell.status,
        lines: [
          T.noRepository,
          ...(cell.status === "held" && hold !== undefined ? [holdLine(hold.note)] : []),
        ],
        pullRequests: [],
      },
    ];
  };

  // --- the link -------------------------------------------------------------------------------
  const link = el("a", `tracker-cell ${appearance.tone}`);
  if (appearance.frame === "dashed") link.classList.add("tracker-cell--dashed");
  if (appearance.frame === "none") link.classList.add("tracker-cell--frameless");
  link.href = `#tracker/feature/${encodeURIComponent(options.featureId)}`;
  link.dataset.status = cell.status;
  link.setAttribute(
    "aria-label",
    [
      `${cell.environment}: ${label(cell.status)}`,
      ...flagWords(flags),
      ...(drifting ? [T.copyDrift] : []),
    ].join(T.listSeparator),
  );
  link.append(statusIcon(cell.status));
  for (const flag of flags) link.append(cellBadge(flag, language));
  if (drifting) link.append(cellBadge("drift", language));
  link.addEventListener("click", (event) => {
    event.preventDefault();
    options.onOpen(options.featureId);
  });

  // --- the reason tooltip ---------------------------------------------------------------------
  reasonIds += 1;
  const reason = el("div", "tracker-cell-reason");
  reason.id = `tracker-cell-reason-${reasonIds}`;
  reason.setAttribute("role", "tooltip");
  link.setAttribute("aria-describedby", reason.id);

  const head = el("p", "tracker-cell-reason-head");
  head.append(
    ltr("tracker-cell-reason-env", cell.environment),
    document.createTextNode(`: ${label(cell.status)}`),
  );
  reason.append(head);
  if (cell.status === "blocked-by-stack") reason.append(el("p", undefined, T.blockedReason));
  for (const section of sections()) {
    const box = el("div", "tracker-cell-reason-part");
    if (section.heading !== null) {
      const heading = el("p");
      heading.append(
        ltr("tracker-cell-reason-repo", section.heading),
        document.createTextNode(` — ${label(section.status)}`),
      );
      box.append(heading);
    }
    const list = el("ul", "tracker-cell-reason-lines");
    for (const line of section.lines) list.append(el("li", undefined, line));
    for (const pullRequest of section.pullRequests) {
      const item = el("li");
      const title = el("span");
      setText(title, pullRequest.title);
      item.append(document.createTextNode(`${T.pullRequestNumber(pullRequest.number)} `), title);
      if (section.status === "in") {
        item.append(document.createTextNode(" "), el("span", undefined, T.leftOpen));
      } else if (pullRequest.flags.length > 0) {
        item.append(
          document.createTextNode(" "),
          el("span", undefined, `(${flagWords(pullRequest.flags).join(T.listSeparator)})`),
        );
      }
      list.append(item);
    }
    box.append(list);
    reason.append(box);
  }

  const wrap = el("span", "tracker-cell-wrap");
  wrap.append(link, reason);

  // The tooltip is position: fixed from the cell's rect, so it never widens the pane's scroll
  // area, and it opens above the cell when the pane has no room below it.
  const place = (): void => {
    const anchor = link.getBoundingClientRect();
    const tip = reason.getBoundingClientRect();
    const pane = wrap.closest(".tracker-pane")?.getBoundingClientRect();
    const bounds = {
      top: Math.max(pane?.top ?? 0, 0),
      bottom: Math.min(pane?.bottom ?? window.innerHeight, window.innerHeight),
    };
    const where = reasonPlacement(anchor, tip.height, bounds);
    reason.classList.toggle("tracker-cell-reason--above", where === "above");
    reason.style.top = `${where === "above" ? anchor.top - REASON_GAP - tip.height : anchor.bottom + REASON_GAP}px`;
    // Its inline start lines up with the cell's, kept inside the window.
    const rtl = getComputedStyle(wrap).direction === "rtl";
    const start = rtl ? anchor.right - tip.width : anchor.left;
    const maxLeft = window.innerWidth - tip.width;
    reason.style.left = `${Math.max(0, maxLeft > 0 ? Math.min(start, maxLeft) : start)}px`;
  };
  wrap.addEventListener("pointerenter", place);
  wrap.addEventListener("focusin", place);

  // WCAG 1.4.13, as the Last sync tooltip: Escape hides it while it shows — by hover with focus
  // elsewhere too — until focus or the pointer leaves.
  const showing = (): boolean => wrap.matches(":hover") || wrap.contains(document.activeElement);
  const undismiss = (): void => wrap.classList.remove("tracker-cell-wrap--dismissed");
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && showing()) wrap.classList.add("tracker-cell-wrap--dismissed");
  };
  document.addEventListener("keydown", onKey);
  link.addEventListener("blur", undismiss);
  wrap.addEventListener("pointerleave", undismiss);
  return {
    element: wrap,
    dispose: () => document.removeEventListener("keydown", onKey),
  };
}
