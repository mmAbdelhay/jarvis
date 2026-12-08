import type { ShapeName } from "./welcome-model.js";

// The welcome wizard's particle field, ported from the approved prototype
// (design/collab/beta2/welcome-wizard.html): 1500 particles on springs toward
// a target shape per step. The shape functions, spring constants, perspective
// and colours are the prototype's; what is new is everything a real window
// needs — resize and devicePixelRatio, a loop that stops when the overlay is
// closed, a still-frame mode for reduced motion, and a canvas that may not
// have a 2D context at all (jsdom) without anything throwing.

const N = 1500;
const R = 120;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

type Vec = [number, number, number];

type Particle = {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Spring stiffness seed and size seed. */
  s: number;
  /** Hue and wobble seed. */
  h: number;
};

function sphere(i: number, n: number, r: number): Vec {
  const y = 1 - (i / (n - 1)) * 2;
  const rad = Math.sqrt(1 - y * y);
  const th = GOLDEN * i;
  return [Math.cos(th) * rad * r, y * r, Math.sin(th) * rad * r];
}

/** A point at fraction `u` of the perimeter of a w x h rectangle centred on 0. */
function onRect(u: number, w: number, h: number): [number, number] {
  const per = 2 * (w + h);
  let d = u * per;
  if (d < w) return [-w / 2 + d, -h / 2];
  d -= w;
  if (d < h) return [w / 2, -h / 2 + d];
  d -= h;
  if (d < w) return [w / 2 - d, h / 2];
  d -= w;
  return [-w / 2, h / 2 - d];
}

/** Shapes drawn without the global turn. */
const FLAT: ReadonlySet<ShapeName> = new Set(["wave", "window", "pair"]);
/** Flat outlines that would turn edge-on (a thin line) if they spun all the
 *  way round: they sway a little either side of facing the viewer instead. */
const SWAY: ReadonlySet<ShapeName> = new Set(["phone", "folders"]);
/** How far a SWAY shape turns either way, in radians (about 26°). */
export const SWAY_RADIANS = 0.45;

type Size = { w: number; h: number };
type ShapeFn = (i: number, t: number, size: Size) => Vec;

const SHAPES: Record<ShapeName, ShapeFn> = {
  core(i, t) {
    return sphere(i, N, R * (1 + 0.04 * Math.sin(t * 1.6 + i * 0.01)));
  },
  orbit(i, t) {
    // Two rings crossing: agents.
    const k = i % 3;
    const a = (i / N) * Math.PI * 2 * 3 + t * (k ? 0.5 : -0.4);
    if (k === 0) return sphere(i, N, 46);
    const r = k === 1 ? 150 : 115;
    const tilt = k === 1 ? 0.9 : -0.7;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    return [x, z * Math.sin(tilt), z * Math.cos(tilt)];
  },
  wave(i, t) {
    const u = i / N;
    const x = (u - 0.5) * 560;
    const env = Math.sin(u * Math.PI);
    const band = (i % 5) - 2;
    const amp = 70 * env * (0.55 + 0.45 * Math.sin(t * 2.3 + u * 7));
    return [
      x,
      Math.sin(u * 28 - t * 5) * amp * (1 - Math.abs(band) * 0.18) + band * 3,
      Math.cos(u * 20 + t) * 20,
    ];
  },
  folders(i) {
    const layer = i % 3;
    const u = Math.floor(i / 3) / (N / 3);
    let x: number;
    let y: number;
    if (u < 0.14) {
      // The tab.
      const v = u / 0.14;
      const pts: [number, number][] = [
        [-120, -80],
        [-106, -100],
        [-44, -100],
        [-30, -80],
      ];
      const seg = Math.min(2, Math.floor(v * 3));
      const f = v * 3 - seg;
      const a = pts[seg] as [number, number];
      const b = pts[seg + 1] as [number, number];
      x = a[0] + (b[0] - a[0]) * f;
      y = a[1] + (b[1] - a[1]) * f;
    } else {
      [x, y] = onRect((u - 0.14) / 0.86, 240, 160);
    }
    const o = layer - 1;
    return [x + o * 26, y + o * -22, o * 60];
  },
  cube(i) {
    const e = i % 12;
    const u = (Math.floor(i / 12) / (N / 12)) * 2 - 1;
    const s = 105;
    const edges: [number, number, number][] = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    const [ax, a, b] = edges[e % 6] as [number, number, number];
    const sa = e < 6 ? -1 : 1;
    const sb = (e % 2 ? 1 : -1) * (e < 6 ? 1 : -1);
    const v: Vec = [0, 0, 0];
    v[ax] = u * s;
    v[a] = sa * s;
    v[b] = sb * s;
    return v;
  },
  pair(i, t) {
    // Two spheres at +-170 joined by a flowing arc. Each turns about its own
    // centre here, and the shape is drawn unrotated (see FLAT): turning the
    // whole pair about the middle swung the two spheres in front of one
    // another, which read as a single sphere half of the time.
    const k = i % 10;
    if (k < 8) {
      const [x, y, z] = sphere(i, N, 62);
      const a = t * 0.35;
      const lx = x * Math.cos(a) - z * Math.sin(a);
      const lz = x * Math.sin(a) + z * Math.cos(a);
      return [lx + (k < 4 ? -170 : 170), y, lz];
    }
    const u = ((i / N) * 7 + t * 0.35) % 1;
    const x = -170 + u * 340;
    return [x, -Math.sin(u * Math.PI) * 70 + Math.sin(i) * 4, Math.cos(i) * 6];
  },
  phone(i, t) {
    const u = i / N;
    if (i % 4) {
      const [x, y] = onRect(u, 150, 290);
      return [x, y, 0];
    }
    const g = Math.floor(i / 4) % 64;
    const gx = g % 8;
    const gy = Math.floor(g / 8);
    return [(gx - 3.5) * 14, (gy - 3.5) * 14 - 10, Math.sin(t * 2 + g) * 10];
  },
  burst(i, t) {
    const [x, y, z] = sphere(i, N, 95 + 14 * Math.sin(t * 0.8 + i));
    return [x * 1.25, y, z];
  },
  window(i, _t, size) {
    // Spread to the window's edges: the finale.
    const [x, y] = onRect(i / N, size.w * 1.02, size.h * 1.02);
    return [x, y, 0];
  },
};

/** Where particle `i` of a shape wants to be at time `t` (seconds), before the
 *  spring and the perspective. Exposed so the shapes can be tested. */
export function shapeTarget(
  shape: ShapeName,
  i: number,
  t: number,
  size: { w: number; h: number } = { w: 1120, h: 740 },
): [number, number, number] {
  return SHAPES[shape](i, t, size);
}

export type FieldPlacement = { cxFraction: number; cy: number; scale: number };

export type FieldOptions = {
  /** Springs and a running loop; false snaps to each shape and draws once. */
  animate: boolean;
};

export type Field = {
  setShape(shape: ShapeName, placement: FieldPlacement): void;
  /** Re-measures the canvas; call on window resize. */
  resize(placement?: FieldPlacement): void;
  /** Kick the particles: the prototype's `energy = 1` on a step change. */
  pulse(): void;
  start(): void;
  /** Stops the loop. The overlay being closed must cost nothing. */
  stop(): void;
  readonly running: boolean;
};

export function createField(canvas: HTMLCanvasElement, options: FieldOptions): Field {
  const ctx = canvas.getContext?.("2d") ?? null;
  const particles: Particle[] = Array.from({ length: N }, () => ({
    x: (Math.random() - 0.5) * 900,
    y: (Math.random() - 0.5) * 600,
    z: (Math.random() - 0.5) * 400,
    vx: 0,
    vy: 0,
    vz: 0,
    s: Math.random(),
    h: Math.random(),
  }));

  let width = 1;
  let height = 1;
  let shape: ShapeName = "core";
  let spin = 0;
  let energy = 0;
  let cy = 250;
  let cxFraction = 0.5;
  let scale = 1;
  let targetCy = cy;
  let targetCx = cxFraction;
  let targetScale = scale;
  let raf: number | undefined;

  function measure(): void {
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    width = Math.max(1, canvas.clientWidth || canvas.parentElement?.clientWidth || 1);
    height = Math.max(1, canvas.clientHeight || canvas.parentElement?.clientHeight || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function draw(t: number, snap: boolean): void {
    if (ctx === null) return;
    const fn = SHAPES[shape];
    const size: Size = { w: width, h: height };
    const flat = FLAT.has(shape);
    const angle = SWAY.has(shape) ? Math.sin(spin * 1.6) * SWAY_RADIANS : spin;
    const cs = Math.cos(angle);
    const sn = Math.sin(angle);
    const finale = shape === "window";
    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < N; i += 1) {
      const p = particles[i] as Particle;
      const [tx, ty, tz] = fn(i, t, size);
      if (snap) {
        p.x = tx;
        p.y = ty;
        p.z = tz;
        p.vx = p.vy = p.vz = 0;
      } else {
        const k = 0.018 + p.s * 0.02;
        p.vx = (p.vx + (tx - p.x) * k) * 0.86;
        p.vy = (p.vy + (ty - p.y) * k) * 0.86;
        p.vz = (p.vz + (tz - p.z) * k) * 0.86;
        p.x += p.vx + Math.sin(t * 1.3 + p.h * 9) * 0.15 * (1 + energy * 6);
        p.y += p.vy + Math.cos(t * 1.1 + p.h * 7) * 0.15 * (1 + energy * 6);
        p.z += p.vz;
      }
      const rx = flat ? p.x : p.x * cs - p.z * sn;
      const rz = flat ? p.z : p.x * sn + p.z * cs;
      const persp = (520 / (520 + rz)) * (finale ? 1 : scale);
      const sx = (finale ? width / 2 : width * cxFraction) + rx * persp;
      const sy = (finale ? height / 2 : cy) + p.y * persp;
      const depth = Math.max(0, Math.min(1, (rz + 200) / 400));
      const alpha = (0.25 + 0.6 * (1 - depth)) * (finale ? 0.5 : 1);
      const radius = (0.7 + (1 - depth) * 1.1) * (p.s > 0.97 ? 2 : 1);
      const hue = 212 + depth * 55 + p.h * 10;
      ctx.fillStyle = `hsla(${hue},95%,${62 + (1 - depth) * 14}%,${alpha})`;
      ctx.beginPath();
      ctx.arc(sx, sy, radius, 0, 6.283);
      ctx.fill();
    }
  }

  function frame(ms: number): void {
    raf = undefined;
    spin += 0.0032;
    cy += (targetCy - cy) * 0.06;
    cxFraction += (targetCx - cxFraction) * 0.06;
    scale += (targetScale - scale) * 0.06;
    draw(ms / 1000, false);
    energy *= 0.94;
    raf = globalThis.requestAnimationFrame?.(frame);
  }

  function applyPlacement(placement: FieldPlacement, snap: boolean): void {
    targetCy = placement.cy;
    targetCx = placement.cxFraction;
    targetScale = placement.scale;
    if (snap) {
      cy = targetCy;
      cxFraction = targetCx;
      scale = targetScale;
    }
  }

  measure();

  return {
    setShape(next, placement) {
      shape = next;
      energy = 1;
      applyPlacement(placement, !options.animate);
      if (!options.animate) draw(0, true);
    },
    resize(placement) {
      measure();
      if (placement !== undefined) applyPlacement(placement, true);
      if (!options.animate || raf === undefined) draw(0, !options.animate);
    },
    pulse() {
      energy = 1;
    },
    start() {
      if (!options.animate || raf !== undefined || globalThis.requestAnimationFrame === undefined) {
        if (!options.animate) draw(0, true);
        return;
      }
      raf = globalThis.requestAnimationFrame(frame);
    },
    stop() {
      if (raf !== undefined) globalThis.cancelAnimationFrame?.(raf);
      raf = undefined;
    },
    get running() {
      return raf !== undefined;
    },
  };
}
