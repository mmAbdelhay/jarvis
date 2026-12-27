// Icon geometry for the phone UI, copied from the design mockups' inline
// SVGs. Pure data: components/Icon.tsx draws it with react-native-svg.
export type IconShape =
  | { kind: "path"; attrs: { d: string } }
  | { kind: "circle"; attrs: { cx: number; cy: number; r: number } }
  | { kind: "rect"; attrs: { x: number; y: number; width: number; height: number; rx: number } }
  | { kind: "ellipse"; attrs: { cx: number; cy: number; rx: number; ry: number } };

export type IconSpec = {
  /** Default "0 0 24 24". */
  viewBox?: string;
  /** Default 2. */
  strokeWidth?: number;
  /** Painted with the colour and no stroke, instead of stroked. */
  fill?: boolean;
  /** Flips horizontally in a right-to-left layout (it points along the reading direction). */
  mirror?: boolean;
  shapes: readonly IconShape[];
};

const path = (d: string): IconShape => ({ kind: "path", attrs: { d } });
const circle = (cx: number, cy: number, r: number): IconShape => ({
  kind: "circle",
  attrs: { cx, cy, r },
});

export const ICONS = {
  brand: {
    strokeWidth: 2.4,
    shapes: [circle(12, 12, 4), path("M12 2v3M12 19v3M2 12h3M19 12h3")],
  },
  settings: {
    shapes: [
      circle(12, 12, 3),
      path(
        "M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
      ),
    ],
  },
  home: { shapes: [path("M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z")] },
  sessions: { shapes: [path("M4 6h16M4 12h16M4 18h10")] },
  mic: {
    strokeWidth: 2.2,
    shapes: [
      { kind: "rect", attrs: { x: 9, y: 3, width: 6, height: 11, rx: 3 } },
      path("M5 11a7 7 0 0 0 14 0M12 18v3"),
    ],
  },
  workspace: {
    shapes: [
      { kind: "rect", attrs: { x: 3, y: 4, width: 18, height: 16, rx: 2 } },
      path("M3 9h18M8 4v5"),
    ],
  },
  changes: {
    shapes: [
      circle(6, 6, 2.5),
      circle(6, 18, 2.5),
      circle(18, 12, 2.5),
      path("M6 8.5v7M8.3 7.2l7.4 3.6"),
    ],
  },
  history: { shapes: [circle(12, 12, 8), path("M12 8v4l3 2")] },
  people: {
    shapes: [
      circle(9, 8, 3.5),
      path("M3 20a6 6 0 0 1 12 0"),
      path("M16 4.5a3.5 3.5 0 0 1 0 7"),
      path("M21 20a6 6 0 0 0-4-5.6"),
    ],
  },
  globe: {
    shapes: [circle(12, 12, 9), path("M3 12h18M12 3c3 3 3 15 0 18c-3-3-3-15 0-18")],
  },
  box: { shapes: [path("M3 8l9-5 9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8")] },
  cluster: {
    shapes: [
      circle(12, 5, 2.5),
      circle(5, 18, 2.5),
      circle(19, 18, 2.5),
      path("M11 7.2l-5 8.6M13 7.2l5 8.6M7.5 18h9"),
    ],
  },
  keyboard: {
    shapes: [
      { kind: "rect", attrs: { x: 2, y: 6, width: 20, height: 12, rx: 2 } },
      path("M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"),
    ],
  },
  plus: { strokeWidth: 2.6, shapes: [path("M12 5v14M5 12h14")] },
  search: { shapes: [circle(11, 11, 7), path("M20 20l-3.5-3.5")] },
  chevronDown: { strokeWidth: 2.2, shapes: [path("M6 9l6 6 6-6")] },
  chevronUp: { strokeWidth: 2.2, shapes: [path("M6 15l6-6 6 6")] },
  back: { strokeWidth: 2.2, mirror: true, shapes: [path("M15 18l-6-6 6-6")] },
  more: { fill: true, shapes: [circle(5, 12, 1.8), circle(12, 12, 1.8), circle(19, 12, 1.8)] },
  send: { strokeWidth: 2.4, mirror: true, shapes: [path("M5 12h14M13 6l6 6-6 6")] },
  // The Tracker tab: a branch leaving a line.
  track: {
    strokeWidth: 2,
    shapes: [
      path("M6 7.2V21M13 5h3a2 2 0 0 1 2 2v9.8M15.5 2.5 13 5l2.5 2.5"),
      circle(6, 5, 2.2),
      circle(18, 19, 2.2),
    ],
  },
  branch: {
    strokeWidth: 2.2,
    shapes: [
      circle(6, 6, 2.5),
      circle(6, 18, 2.5),
      circle(18, 8, 2.5),
      path("M6 8.5v7M18 10.5c0 4-6 3-10 6"),
    ],
  },
  terminal: { shapes: [path("M4 17l6-5-6-5M12 19h8")] },
  database: {
    shapes: [
      { kind: "ellipse", attrs: { cx: 12, cy: 6, rx: 7, ry: 3 } },
      path("M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"),
    ],
  },
  pencil: { shapes: [path("M4 20h4L19 9l-4-4L4 16z")] },
  close: { strokeWidth: 2.2, shapes: [path("M6 6l12 12M18 6L6 18")] },
  file: {
    shapes: [path("M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"), path("M14 3v5h5")],
  },
  fileNew: {
    shapes: [
      path("M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"),
      path("M14 3v5h5M12 11v6M9 14h6"),
    ],
  },
  folder: {
    shapes: [path("M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z")],
  },
  folderNew: {
    shapes: [
      path("M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"),
      path("M12 11v5M9.5 13.5h5"),
    ],
  },
  folderFilled: {
    fill: true,
    shapes: [path("M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z")],
  },
  check: { strokeWidth: 3.4, shapes: [path("M5 12l5 5 9-10")] },
  arrowDown: { strokeWidth: 2.6, shapes: [path("M12 5v14M6 13l6 6 6-6")] },
  // The terminal's Fit toggle: two edges, arrows spreading out to them.
  fitWidth: {
    strokeWidth: 2.2,
    shapes: [path("M4 5v14M20 5v14M8 12h8M11 9l-3 3 3 3M13 9l3 3-3 3")],
  },
  // Claude chat view (mockup boards 1-4).
  enter: { strokeWidth: 2.4, shapes: [path("M20 5v7a3 3 0 0 1-3 3H5M9 11l-4 4 4 4")] },
  image: {
    shapes: [
      { kind: "rect", attrs: { x: 3, y: 5, width: 18, height: 14, rx: 2 } },
      circle(9, 10, 2),
      path("M21 16l-5-5-8 8"),
    ],
  },
  camera: { shapes: [path("M4 8h3l2-3h6l2 3h3v11H4z"), circle(12, 13, 3.5)] },
  external: {
    shapes: [path("M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5")],
  },
  laptop: {
    shapes: [
      { kind: "rect", attrs: { x: 3, y: 4, width: 18, height: 12, rx: 2 } },
      path("M2 20h20"),
    ],
  },
  lock: {
    shapes: [
      { kind: "rect", attrs: { x: 5, y: 11, width: 14, height: 10, rx: 2 } },
      path("M8 11V8a4 4 0 0 1 8 0v3"),
    ],
  },
  smartphone: {
    shapes: [
      { kind: "rect", attrs: { x: 6, y: 2, width: 12, height: 20, rx: 2 } },
      path("M11 18h2"),
    ],
  },
  bolt: { strokeWidth: 2.4, shapes: [path("M13 3L5 14h6l-1 7 8-11h-6z")] },
  // The desktop's call and video glyphs (renderer/collab-icons.ts), so the chat header matches.
  phone: {
    strokeWidth: 1.8,
    shapes: [
      path(
        "M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z",
      ),
    ],
  },
  robot: {
    strokeWidth: 2,
    shapes: [
      { kind: "rect", attrs: { x: 3, y: 8, width: 18, height: 12, rx: 3 } },
      path("M12 8V4M8 13v2M16 13v2"),
    ],
  },
  video: {
    strokeWidth: 1.8,
    shapes: [
      { kind: "rect", attrs: { x: 2, y: 6, width: 14, height: 12, rx: 2 } },
      path("M16 10l6-4v12l-6-4"),
    ],
  },
  // Phone chat (message sheet, composer, header menu).
  pin: { strokeWidth: 1.8, shapes: [path("M9 4h6l-1 6 3 3H7l3-3z"), path("M12 13v7")] },
  reply: {
    strokeWidth: 1.9,
    mirror: true,
    shapes: [path("M10 8L4 13l6 5v-3.5c5 0 8 1 10 4-.5-5-3.5-8.5-10-8.5z")],
  },
  copy: {
    strokeWidth: 1.8,
    shapes: [
      { kind: "rect", attrs: { x: 9, y: 9, width: 11, height: 11, rx: 2 } },
      path("M5 15V6a2 2 0 0 1 2-2h8"),
    ],
  },
  trash: { strokeWidth: 1.8, shapes: [path("M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3")] },
  smile: {
    strokeWidth: 1.8,
    shapes: [circle(12, 12, 9), path("M8 14c1 1.5 2.3 2.2 4 2.2s3-.7 4-2.2M9 9.5v.5M15 9.5v.5")],
  },
  clock: { strokeWidth: 1.9, shapes: [circle(12, 12, 9), path("M12 7v5l3 2")] },
  play: { fill: true, shapes: [path("M8 5v14l11-7z")] },
  pause: { fill: true, shapes: [path("M7 5h4v14H7zM13 5h4v14h-4z")] },
  stop: { fill: true, shapes: [path("M7 7h10v10H7z")] },
  user: { strokeWidth: 1.8, shapes: [circle(12, 8, 4), path("M4 21c1-4 4-6 8-6s7 2 8 6")] },
  bellOff: {
    strokeWidth: 1.8,
    shapes: [path("M6 9a6 6 0 0 1 9-5M18 10c0 5 2 6 2 7H7M10 20a2 2 0 0 0 4 0M3 3l18 18")],
  },
  link: {
    strokeWidth: 1.9,
    shapes: [
      path(
        "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
      ),
    ],
  },
  list: {
    strokeWidth: 2,
    mirror: true,
    shapes: [path("M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01")],
  },
  quote: { strokeWidth: 1.9, mirror: true, shapes: [path("M5 6v12M10 8h9M10 12h9M10 16h6")] },
  code: { strokeWidth: 2, shapes: [path("M8 7l-5 5 5 5M16 7l5 5-5 5M14 5l-4 14")] },
  listOrdered: {
    strokeWidth: 2,
    mirror: true,
    shapes: [path("M10 6h11M10 12h11M10 18h11M4 5l1.5-1v4M3.5 13h3l-3 3.5h3.2")],
  },
  upload: { strokeWidth: 1.9, shapes: [path("M12 16V4M7 9l5-5 5 5M5 20h14")] },
  minus: { strokeWidth: 3.2, shapes: [path("M6 12h12")] },
  arrowRight: { strokeWidth: 2.8, mirror: true, shapes: [path("M5 12h14M13 6l6 6-6 6")] },
  // The row chevron: points the way the language reads.
  chevronEnd: { strokeWidth: 2.2, mirror: true, shapes: [path("M9 6l6 6-6 6")] },
  chat: {
    strokeWidth: 1.9,
    shapes: [path("M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5 4V6a1 1 0 0 1 1-1z")],
  },
  inbox: {
    strokeWidth: 1.9,
    shapes: [path("M4 13l2.5-7h11L20 13v6H4zM4 13h5l1 2h4l1-2h5")],
  },
  refresh: { strokeWidth: 1.9, shapes: [path("M20 11a8 8 0 1 0-2 6M20 5v6h-6")] },
  // The call screen (design/collab/beta2/phone-chat.html screen 4).
  micOff: {
    strokeWidth: 2.2,
    shapes: [
      path(
        "M2 2l20 20M9 9v2a3 3 0 0 0 5 2.2M15 9.3V5a3 3 0 0 0-5.9-.6M19 10v1a7 7 0 0 1-.6 2.8M5 10a7 7 0 0 0 11.5 5.4M12 18v3",
      ),
    ],
  },
  videoOff: {
    strokeWidth: 1.8,
    shapes: [
      path(
        "M2 2l20 20M16 16v1a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h2m4 0h6a1 1 0 0 1 1 1v3l5-3v10",
      ),
    ],
  },
  phoneDown: {
    shapes: [
      path("M3 14.5c5-4.7 13-4.7 18 0l-2.3 2.6-3.4-1.4v-2.3a11 11 0 0 0-6.6 0v2.3l-3.4 1.4z"),
    ],
  },
  hand: {
    shapes: [
      path(
        "M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10V4.5a1.5 1.5 0 0 1 3 0V11M14 10.5V6a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7h-.5A6.5 6.5 0 0 1 4 16l-1.3-3.2a1.5 1.5 0 0 1 2.6-1.4L8 14",
      ),
    ],
  },
  cc: {
    shapes: [
      { kind: "rect", attrs: { x: 3, y: 5, width: 18, height: 14, rx: 2 } },
      path("M10 10.5a2 2 0 1 0 0 3M16 10.5a2 2 0 1 0 0 3"),
    ],
  },
  flip: {
    shapes: [
      path("M4 9a8 8 0 0 1 14-3l2 2M20 15a8 8 0 0 1-14 3l-2-2"),
      path("M20 4v4h-4M4 20v-4h4"),
    ],
  },
  pip: {
    shapes: [
      { kind: "rect", attrs: { x: 3, y: 5, width: 18, height: 14, rx: 2 } },
      { kind: "rect", attrs: { x: 12, y: 11, width: 7, height: 5, rx: 1 } },
    ],
  },
  screenShare: {
    shapes: [
      { kind: "rect", attrs: { x: 3, y: 4, width: 18, height: 13, rx: 2 } },
      path("M8 21h8M12 17v4"),
    ],
  },
} as const satisfies Record<string, IconSpec>;

export type IconName = keyof typeof ICONS;
