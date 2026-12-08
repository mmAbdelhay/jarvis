// The welcome orb's dots, precomputed once (never per frame): the sphere as meridian rings whose
// width is animated natively, and the bell and phone shapes it morphs into. Unit space: x and y in
// [-1, 1], y down. Pure and deterministic.

export type Dot = { x: number; y: number };

export const MERIDIAN_COUNT = 8;
export const DOTS_PER_MERIDIAN = 18;

/** One meridian great circle seen face-on at yaw 0: a unit circle of dots. Rotating the sphere
 *  about the vertical axis by psi scales this ring's x by cos(psi). */
export function meridianDots(): Dot[] {
  const out: Dot[] = [];
  for (let i = 0; i < DOTS_PER_MERIDIAN; i++) {
    const a = (i / DOTS_PER_MERIDIAN) * Math.PI * 2;
    out.push({ x: Math.sin(a), y: -Math.cos(a) });
  }
  return out;
}

/** Each meridian's yaw offset, evenly spread over half a turn (a ring is symmetric after pi). */
export function meridianPhase(index: number): number {
  return (index / MERIDIAN_COUNT) * Math.PI;
}

/** The x scale of meridian `index` when the sphere has turned `progress` (0..1) of a full turn. */
export function meridianScaleX(index: number, progress: number): number {
  return Math.cos(meridianPhase(index) + progress * Math.PI * 2);
}

type Pt = [number, number];

function pathLength(points: Pt[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Pt;
    const b = points[i] as Pt;
    total += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return total;
}

/** `count` dots evenly spaced by arc length along a polyline. */
export function samplePath(points: Pt[], count: number): Dot[] {
  const total = pathLength(points);
  const out: Dot[] = [];
  let seg = 1;
  let walked = 0;
  for (let i = 0; i < count; i++) {
    const target = (i / count) * total;
    while (seg < points.length - 1) {
      const a = points[seg - 1] as Pt;
      const b = points[seg] as Pt;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (walked + len >= target) break;
      walked += len;
      seg++;
    }
    const a = points[seg - 1] as Pt;
    const b = points[seg] as Pt;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const f = len === 0 ? 0 : (target - walked) / len;
    out.push({ x: a[0] + (b[0] - a[0]) * f, y: a[1] + (b[1] - a[1]) * f });
  }
  return out;
}

function arc(cx: number, cy: number, r: number, from: number, to: number, steps: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = from + ((to - from) * i) / steps;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

function circle(cx: number, cy: number, r: number, count: number): Dot[] {
  return arc(cx, cy, r, 0, Math.PI * 2 * (1 - 1 / count), count - 1).map(([x, y]) => ({ x, y }));
}

/** The notification bell: dome, flared rim, knob and clapper. */
export function bellDots(): Dot[] {
  const outline: Pt[] = [
    ...arc(0, -0.2, 0.52, Math.PI, Math.PI * 2, 14),
    [0.52, -0.2],
    [0.62, 0.3],
    [0.9, 0.55],
    [-0.9, 0.55],
    [-0.62, 0.3],
    [-0.52, -0.2],
  ];
  return [...samplePath(outline, 128), ...circle(0, -0.86, 0.07, 5), ...circle(0, 0.8, 0.13, 10)];
}

// A QR hint inside the phone: three finder blocks and a scatter. 1 is a dot.
const QR_ROWS = ["11.1.11", "11.1.11", "......1", "1.11...", "..1.11.", "11...1."] as const;

/** A phone outline with a QR code on its screen. */
export function phoneDots(): Dot[] {
  const w = 0.5;
  const h = 0.92;
  const r = 0.16;
  const outline: Pt[] = [
    ...arc(w - r, -h + r, r, -Math.PI / 2, 0, 5),
    ...arc(w - r, h - r, r, 0, Math.PI / 2, 5),
    ...arc(-w + r, h - r, r, Math.PI / 2, Math.PI, 5),
    ...arc(-w + r, -h + r, r, Math.PI, Math.PI * 1.5, 5),
    [w - r, -h],
  ];
  const dots = samplePath(outline, 100);
  const cell = 0.115;
  const x0 = -((QR_ROWS[0].length - 1) * cell) / 2;
  const y0 = -0.5;
  QR_ROWS.forEach((row, ry) => {
    [...row].forEach((c, rx) => {
      if (c === "1") dots.push({ x: x0 + rx * cell, y: y0 + ry * cell });
    });
  });
  for (let i = 0; i < 5; i++) dots.push({ x: -0.16 + i * 0.08, y: h - 0.2 });
  return dots;
}

/** A stable 0..1 pseudo-random per dot index (no Math.random: the layout must not change). */
export function dotShade(index: number): number {
  const v = Math.sin(index * 12.9898 + 78.233) * 43758.5453;
  return v - Math.floor(v);
}
