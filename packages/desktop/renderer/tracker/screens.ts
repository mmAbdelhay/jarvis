// The Tracker route's screens (P3; design.md §5): what tracker-view.ts mounts into its pane for
// each rail entry and for a feature's page. The view keeps the route (PT's router path and query)
// and the mounted screens, so leaving a screen or the route and coming back finds it as it was.
import type {
  AppSettings,
  Environment,
  Repository,
  TrackerError,
  Workspace,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import type { TrackerViewApi } from "../tracker-view.js";
import type { ActionHub } from "./action-hub.js";
import { createApprovalsScreen } from "./approvals.js";
import { createAttentionScreen } from "./attention.js";
import { createCleanupScreen } from "./cleanup.js";
import { createCompareScreen } from "./compare.js";
import { el } from "./dom.js";
import { createFeatureScreen } from "./feature.js";
import { createMatrixScreen } from "./matrix.js";
import type { CompareQuery } from "./lib/compare/compare-display.js";
import type { SortingState } from "./table.js";
import { createUnassignedScreen } from "./unassigned.js";

/** The rail's entries, in PT's order (catalog §4.1 Left navigation). */
export type RailScreen =
  | "matrix"
  | "attention"
  | "unassigned"
  | "compare"
  | "cleanup"
  | "approvals";

export const RAIL_SCREENS: readonly RailScreen[] = [
  "matrix",
  "attention",
  "unassigned",
  "compare",
  "cleanup",
  "approvals",
];

/**
 * PT `/unassigned?repo=<id>&branch=<name>`: the branch a Needs attention jump asks Unassigned to
 * highlight, scroll to and focus.
 */
export type BranchHighlight = { repositoryId: string; branchName: string };

/**
 * PT's routes: a rail screen, or `/feature/:ref`, which keeps Matrix lit. Unassigned's highlight
 * and Compare's query are PT's address query (`?repo=&branch=`, `?a&b&kind&repo&text`). Cleanup's
 * sort was PT's cleanup store, which a workspace switch left alone: the route carries it here so
 * the screen made after a switch starts from it.
 */
export type TrackerRoute =
  | { screen: Exclude<RailScreen, "unassigned" | "compare" | "cleanup" | "approvals"> }
  | { screen: "unassigned"; highlight?: BranchHighlight }
  // PT `/approvals?action=<id>`: the request a notification click (or the plan dialog's "Open it
  // in Approvals") asks the screen to highlight and scroll to.
  | { screen: "approvals"; highlight?: string }
  | { screen: "compare"; query?: Partial<CompareQuery> }
  | { screen: "cleanup"; sorting?: SortingState }
  | { screen: "feature"; ref: string };

/**
 * A move to a rail screen with its query: Unassigned's branch or Approvals' action id to
 * highlight, Compare's picks and filters. A highlight of the wrong shape for the screen is
 * dropped.
 */
export type NavigateQuery = {
  highlight?: BranchHighlight | string;
  query?: Partial<CompareQuery>;
};

/** The Settings → Tracker part a screen can open at (settings-tracker.ts's parts). */
export type TrackerSettingsSection = "environments";

export type ScreenName = TrackerRoute["screen"];

/**
 * The settings the view read (PT's app-settings store): one read pass, taken whole only when
 * every part of it worked.
 */
export type TrackerSettingsSnapshot = {
  readonly settings: AppSettings;
  readonly workspaces: readonly Workspace[];
  /** The open workspace: the saved one, else the first (the default); none with no workspaces. */
  readonly openWorkspaceId: string | undefined;
  /** Every workspace's repos. */
  readonly repositories: readonly Repository[];
  /** The open workspace's environments, in promotion order. */
  readonly environments: readonly Environment[];
};

export type ScreenContext = {
  api: TrackerViewApi;
  language: "ar" | "en";
  /** Opens a feature's page (a matrix row, a status cell, an attention item). */
  openFeature(ref: string): void;
  /**
   * Moves to another rail screen. `highlight` is Unassigned's query (PT `?repo=&branch=`, a Needs
   * attention jump); a move without one clears it, as PT's plain `/unassigned` did. `query` is
   * Compare's (PT `/compare?a=…`); a move without one finds Compare's last query again.
   */
  navigate(screen: RailScreen, query?: NavigateQuery): void;
  /**
   * PT router.replace: a screen's query changed (Compare's picks and filters, Cleanup's sort).
   * The view keeps it for that screen, so it survives a workspace switch, and route() reports it
   * while that screen shows; nothing is mounted or read again.
   */
  replaceRoute(route: TrackerRoute): void;
  /** Opens Jarvis Settings on its Tracker section, at `section` when given. */
  openSettings(section?: TrackerSettingsSection): void;
  /**
   * P4: the route's action state (the approval queue and its badge count, the activity log, the
   * kept conflicts, each tracker:actionChanged), one for the whole route.
   */
  actions: ActionHub;
  /**
   * The feature page's write moved its address from a branch or PR ref to the feature's id (PT
   * router.replace): the view keeps the same screen, now under that id.
   */
  replaceFeatureRef(ref: string): void;
  /**
   * The last settings read that worked; undefined until one has (PT then loads unscoped). The
   * same object until the next read that worked. The view reads the settings before it reloads
   * the screens, so a screen's reload() reads them here, synchronously, and never itself.
   */
  settings(): TrackerSettingsSnapshot | undefined;
  /** Why the view's last settings read failed; undefined once one worked. */
  settingsError(): TrackerError | undefined;
  /** A tracker's name as the switcher shows it (its project's name); the view's own, optional in tests. */
  trackerLabel?(workspace: { id: string; name: string }): string;
  /** A screen's "Try again" on the settings: the view reads again, then reloads every screen. */
  reloadSettings(): Promise<void>;
};

export type TrackerScreen = {
  /** Mounted once into the pane and re-attached on return, so its state survives. */
  readonly element: HTMLElement;
  /**
   * After a sync, a write or a tracker:changed push: read again and redraw only what changed
   * (P1 Task 11), keeping focus where it is. Also when the screen is shown again from the rail
   * (PT remounted it there): it keeps its filters, sort and open rows, and reads again.
   */
  reload?(): void | Promise<void>;
  /**
   * The route moved to this kept screen again (a rail click, a jump with a query): its route,
   * before any reload. A new screen gets its route from the factory instead.
   */
  show?(route: TrackerRoute): void;
  /** The route moved from this kept screen to another one (PT unmounted it there). */
  hide?(): void;
  /** The screen is dropped (a workspace switch, another feature ref): stop what it runs. */
  dispose?(): void;
};

export type ScreenFactory = (context: ScreenContext, route: TrackerRoute) => TrackerScreen;

/** A screen that has not landed yet: its name and "Coming in a later update". */
export const placeholderScreen: ScreenFactory = (context, route) => {
  const T = MESSAGES.trackerRouteUi(context.language);
  const element = el("div", "tracker-placeholder");
  element.append(
    el(
      "h1",
      "tracker-pane-title",
      route.screen === "feature" ? T.featureTitle(route.ref) : T.section(route.screen),
    ),
    el("p", "tracker-pane-note", T.comingLater),
  );
  return { element };
};

/** Each screen's module; the later P3 tasks replace these placeholders one by one. */
export const DEFAULT_SCREENS: Record<ScreenName, ScreenFactory> = {
  matrix: createMatrixScreen,
  attention: createAttentionScreen,
  unassigned: createUnassignedScreen,
  compare: createCompareScreen,
  cleanup: createCleanupScreen,
  approvals: createApprovalsScreen,
  feature: createFeatureScreen,
};
