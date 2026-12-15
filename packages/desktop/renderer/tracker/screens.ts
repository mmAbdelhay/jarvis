// The Tracker route's screens (P3; design.md §5): what tracker-view.ts mounts into its pane for
// each rail entry and for a feature's page. The view keeps the route (PT's router path and query)
// and the mounted screens, so leaving a screen or the route and coming back finds it as it was.
import { MESSAGES } from "../../src/messages.js";
import type { TrackerViewApi } from "../tracker-view.js";
import { el } from "./dom.js";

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

/** PT's routes: a rail screen, or `/feature/:ref`, which keeps Matrix lit. */
export type TrackerRoute = { screen: RailScreen } | { screen: "feature"; ref: string };

export type ScreenName = TrackerRoute["screen"];

export type ScreenContext = {
  api: TrackerViewApi;
  language: "ar" | "en";
  /** Opens a feature's page (a matrix row, a status cell, an attention item). */
  openFeature(ref: string): void;
  /** Moves to another rail screen. */
  navigate(screen: RailScreen): void;
};

export type TrackerScreen = {
  /** Mounted once into the pane and re-attached on return, so its state survives. */
  readonly element: HTMLElement;
  /**
   * After a sync, a write or a tracker:changed push: read again and redraw only what changed
   * (P1 Task 11), keeping focus where it is.
   */
  reload?(): void | Promise<void>;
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
      "h2",
      "tracker-pane-title",
      route.screen === "feature" ? T.featureTitle(route.ref) : T.section(route.screen),
    ),
    el("p", "tracker-pane-note", T.comingLater),
  );
  return { element };
};

/** Each screen's module; the later P3 tasks replace these placeholders one by one. */
export const DEFAULT_SCREENS: Record<ScreenName, ScreenFactory> = {
  matrix: placeholderScreen,
  attention: placeholderScreen,
  unassigned: placeholderScreen,
  compare: placeholderScreen,
  cleanup: placeholderScreen,
  approvals: placeholderScreen,
  feature: placeholderScreen,
};
