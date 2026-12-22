// The Tracker screens' icons: the lucide shapes PR Tracker draws (@lucide/vue), built with
// createElementNS (never innerHTML). Stroke is currentColor, so an icon takes its tone's colour.
type Shape = readonly [tag: "path" | "circle" | "rect" | "polyline", attrs: Record<string, string>];

const p = (d: string): Shape => ["path", { d }];
const circle: Shape = ["circle", { cx: "12", cy: "12", r: "10" }];
const SHIELD =
  "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z";

const ICONS = {
  // Statuses (PT status-appearance.ts): each its own shape, so colour is never the only signal.
  "circle-check": [circle, p("m9 12 2 2 4-4")],
  contrast: [circle, p("M12 18a6 6 0 0 0 0-12v12z")],
  "git-pull-request-arrow": [
    ["circle", { cx: "5", cy: "6", r: "3" }],
    p("M5 9v12"),
    ["circle", { cx: "19", cy: "18", r: "3" }],
    p("m15 9-3-3 3-3"),
    p("M12 6h5a2 2 0 0 1 2 2v7"),
  ],
  link: [p("M9 17H7A5 5 0 0 1 7 7h2"), p("M15 7h2a5 5 0 1 1 0 10h-2"), p("M8 12h8")],
  "circle-x": [circle, p("m15 9-6 6"), p("m9 9 6 6")],
  "circle-pause": [circle, p("M10 15V9"), p("M14 15V9")],
  minus: [p("M5 12h14")],
  "circle-question": [circle, p("M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"), p("M12 17h.01")],
  // Tables and feedback.
  "arrow-up": [p("m5 12 7-7 7 7"), p("M12 19V5")],
  "arrow-down": [p("M12 5v14"), p("m19 12-7 7-7-7")],
  "arrow-up-down": [p("m21 16-4 4-4-4"), p("M17 20V4"), p("m3 8 4-4 4 4"), p("M7 4v16")],
  "chevron-right": [p("m9 18 6-6-6-6")],
  "chevron-down": [p("m6 9 6 6 6-6")],
  inbox: [
    ["polyline", { points: "22 12 16 12 14 15 10 15 8 12 2 12" }],
    p(
      "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
    ),
  ],
  "circle-alert": [circle, p("M12 8v4"), p("M12 16h.01")],
  // The matrix filter bar.
  search: [["circle", { cx: "11", cy: "11", r: "8" }], p("m21 21-4.3-4.3")],
  "filter-x": [p("M13.013 3H2l8 9.46V19l4 2v-8.54l.9-1.055"), p("m22 3-5 5"), p("m17 3 5 5")],
  // Compare's swap button (PT ArrowLeftRight).
  "arrow-left-right": [p("M8 3 4 7l4 4"), p("M4 7h16"), p("m16 21 4-4-4-4"), p("M20 17H4")],
  // The feature page (PT feature-view.vue, components/feature/**).
  "arrow-left": [p("m12 19-7-7 7-7"), p("M19 12H5")],
  pencil: [
    p(
      "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z",
    ),
    p("m15 5 4 4"),
  ],
  archive: [
    ["rect", { width: "20", height: "5", x: "2", y: "3", rx: "1" }],
    p("M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"),
    p("M10 12h4"),
  ],
  unlink: [
    p("m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71"),
    p("m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71"),
    p("M8 2v3"),
    p("M2 8h3"),
    p("M16 19v3"),
    p("M19 16h3"),
  ],
  check: [p("M20 6 9 17l-5-5")],
  x: [p("M18 6 6 18"), p("m6 6 12 12")],
  pause: [
    ["rect", { x: "14", y: "4", width: "4", height: "16", rx: "1" }],
    ["rect", { x: "6", y: "4", width: "4", height: "16", rx: "1" }],
  ],
  play: [p("M6 3 20 12 6 21 6 3z")],
  "triangle-alert": [
    p("m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"),
    p("M12 9v4"),
    p("M12 17h.01"),
  ],
  // Needs attention and Unassigned (PT components/attention/**, components/unassigned/**).
  "arrow-right": [p("M5 12h14"), p("m12 5 7 7-7 7")],
  "folder-plus": [
    p("M12 10v6"),
    p("M9 13h6"),
    p(
      "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
    ),
  ],
  // Approvals, the plan dialog and the conflict panels (PT components/approvals/**, top-bar.vue).
  "shield-check": [p(SHIELD), p("m9 12 2 2 4-4")],
  "shield-alert": [p(SHIELD), p("M12 8v4"), p("M12 16h.01")],
  info: [circle, p("M12 16v-4"), p("M12 8h.01")],
  ban: [circle, p("m4.9 4.9 14.2 14.2")],
  clock: [circle, p("M12 6v6l4 2")],
  copy: [
    ["rect", { width: "14", height: "14", x: "8", y: "8", rx: "2", ry: "2" }],
    p("M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"),
  ],
  // The write actions (P4 T6): Send, RefreshCw, GitMerge, GitBranch, Trash2.
  send: [
    p(
      "M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z",
    ),
    p("m21.854 2.147-10.94 10.939"),
  ],
  "refresh-cw": [
    p("M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"),
    p("M21 3v5h-5"),
    p("M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"),
    p("M8 16H3v5"),
  ],
  "git-merge": [
    ["circle", { cx: "18", cy: "18", r: "3" }],
    ["circle", { cx: "6", cy: "6", r: "3" }],
    p("M6 21V9a9 9 0 0 0 9 9"),
  ],
  "git-branch": [
    p("M6 3v12"),
    ["circle", { cx: "18", cy: "6", r: "3" }],
    ["circle", { cx: "6", cy: "18", r: "3" }],
    p("M18 9a9 9 0 0 1-9 9"),
  ],
  trash: [
    p("M3 6h18"),
    p("M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"),
    p("M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"),
    p("M10 11v6"),
    p("M14 11v6"),
  ],
} as const satisfies Record<string, readonly Shape[]>;

export type TrackerIcon = keyof typeof ICONS;

const NS = "http://www.w3.org/2000/svg";

/** A decorative icon: hidden from screen readers, the words beside it say what it means. */
export function icon(name: TrackerIcon, size = 16, className?: string): SVGSVGElement {
  const svg = document.createElementNS(NS, "svg");
  for (const [key, value] of Object.entries({
    width: String(size),
    height: String(size),
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    focusable: "false",
  })) {
    svg.setAttribute(key, value);
  }
  if (className !== undefined) svg.setAttribute("class", className);
  for (const [tag, attrs] of ICONS[name]) {
    const node = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    svg.append(node);
  }
  return svg;
}
