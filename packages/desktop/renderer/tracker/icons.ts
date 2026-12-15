// The Tracker screens' icons: the lucide shapes PR Tracker draws (@lucide/vue), built with
// createElementNS (never innerHTML). Stroke is currentColor, so an icon takes its tone's colour.
type Shape = readonly [tag: "path" | "circle" | "rect" | "polyline", attrs: Record<string, string>];

const p = (d: string): Shape => ["path", { d }];
const circle: Shape = ["circle", { cx: "12", cy: "12", r: "10" }];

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
