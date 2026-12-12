// Static icon set for the collab views, copied from design/collab/*.dc.html. Built with
// createElementNS (never innerHTML); stroke is currentColor so an icon follows its button.
type Shape = readonly [tag: "path" | "rect" | "circle", attrs: Record<string, string>];
type Def = { width?: string; transform?: string; shapes: readonly Shape[] };

const p = (d: string): Shape => ["path", { d }];

const ICONS = {
  robot: {
    shapes: [
      ["rect", { x: "3", y: "8", width: "18", height: "12", rx: "3" }],
      p("M12 8V4M8 13v2M16 13v2"),
    ],
  },
  code: { shapes: [p("m16 18 6-6-6-6M8 6l-6 6 6 6")] },
  send: { width: "2.2", shapes: [p("M22 2 11 13M22 2l-7 20-4-9-9-4z")] },
  checks: { shapes: [p("M18 6 7 17l-5-5M22 10l-7.5 7.5L13 16")] },
  check: { shapes: [p("M20 6 9 17l-5-5")] },
  shield: {
    shapes: [p("M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4")],
  },
  file: { shapes: [p("M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6")] },
  threads: { width: "2", shapes: [p("M4 6h16M4 12h10M4 18h6")] },
  hash: { shapes: [p("M4 9h16M4 15h16M10 3 8 21M16 3l-2 18")] },
  search: { shapes: [["circle", { cx: "11", cy: "11", r: "7" }], p("m21 21-4.3-4.3")] },
  plus: { width: "2.2", shapes: [p("M12 5v14M5 12h14")] },
  phone: {
    shapes: [
      p(
        "M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z",
      ),
    ],
  },
  video: {
    shapes: [
      ["rect", { x: "2", y: "6", width: "14", height: "12", rx: "2" }],
      p("m16 10 6-4v12l-6-4"),
    ],
  },
  panel: {
    shapes: [["rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }], p("M15 3v18")],
  },
  paperclip: {
    shapes: [
      p(
        "m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5",
      ),
    ],
  },
  copy: {
    shapes: [
      ["rect", { x: "9", y: "9", width: "13", height: "13", rx: "2" }],
      p("M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"),
    ],
  },
  close: { shapes: [p("M18 6 6 18M6 6l12 12")] },
  warning: {
    shapes: [
      p(
        "M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01",
      ),
    ],
  },
  bell: { shapes: [p("M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0")] },
  users: {
    shapes: [
      p(
        "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM19 8v6M22 11h-6",
      ),
    ],
  },
  mic: {
    shapes: [
      ["rect", { x: "9", y: "2", width: "6", height: "12", rx: "3" }],
      p("M5 10a7 7 0 0 0 14 0M12 17v5"),
    ],
  },
  "mic-off": {
    shapes: [
      p(
        "M2 2l20 20M9 9v3a3 3 0 0 0 5 2.2M15 9.3V5a3 3 0 0 0-5.9-.6M19 10v1a7 7 0 0 1-.6 2.8M5 10a7 7 0 0 0 11.5 5.4M12 18v4",
      ),
    ],
  },
  camera: {
    shapes: [
      ["rect", { x: "2", y: "6", width: "14", height: "12", rx: "2" }],
      p("m16 10 6-4v12l-6-4"),
    ],
  },
  "camera-off": {
    shapes: [
      p(
        "M2 2l20 20M16 16v1a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2m4 0h4a2 2 0 0 1 2 2v3.3l6-4.3v12",
      ),
    ],
  },
  screen: {
    shapes: [
      ["rect", { x: "2", y: "3", width: "20", height: "14", rx: "2" }],
      p("M8 21h8M12 17v4"),
    ],
  },
  "phone-off": {
    width: "2.2",
    transform: "rotate(135deg)",
    shapes: [
      p(
        "M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z",
      ),
    ],
  },
  info: { shapes: [["circle", { cx: "12", cy: "12", r: "9" }], p("M12 8h.01M11 12h1v4h1")] },
  minimize: { shapes: [p("M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7")] },
  maximize: { shapes: [p("M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7")] },
  smile: {
    shapes: [
      ["circle", { cx: "12", cy: "12", r: "9" }],
      p("M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01"),
    ],
  },
  hand: {
    shapes: [
      p(
        "M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10V4.5a1.5 1.5 0 0 1 3 0V11M14 10.5V6a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7h-.5A6.5 6.5 0 0 1 4 16l-1.3-3.2a1.5 1.5 0 0 1 2.6-1.4L8 14",
      ),
    ],
  },
  cc: {
    shapes: [
      ["rect", { x: "3", y: "5", width: "18", height: "14", rx: "2" }],
      p("M10 10.5a2 2 0 1 0 0 3M16 10.5a2 2 0 1 0 0 3"),
    ],
  },
  popout: {
    shapes: [p("M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5")],
  },
  background: {
    shapes: [
      ["circle", { cx: "12", cy: "9", r: "3.5" }],
      p("M5 20a7 7 0 0 1 14 0M3 3h4M17 3h4M3 3v4M21 3v4"),
    ],
  },
  pip: {
    shapes: [
      ["rect", { x: "3", y: "5", width: "18", height: "14", rx: "2" }],
      ["rect", { x: "12", y: "11", width: "7", height: "5", rx: "1" }],
    ],
  },
} as const satisfies Record<string, Def>;

export type IconName = keyof typeof ICONS;
const NS = "http://www.w3.org/2000/svg";

export function icon(name: IconName, size = 16): SVGSVGElement {
  const def: Def = ICONS[name];
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", def.width ?? "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  if (def.transform !== undefined) svg.style.transform = def.transform;
  for (const [tag, attrs] of def.shapes) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.append(node);
  }
  return svg;
}
