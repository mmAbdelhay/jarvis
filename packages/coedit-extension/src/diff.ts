// The edits that turn one text into another, smallest first (Myers' O(ND) diff, by code
// point). The editor shares a buffer it cannot describe by its own change events (after a reset)
// as these edits: text both sides have keeps its Yjs items, so what others type into it at the
// same time stays where they put it. One replaced region would delete and re-insert that text,
// moving their edits to its start.

export type TextEdit = { start: number; end: number; text: string };

/** At most this many differing code points are diffed finely; past it, one region. */
const MAX_EDIT_DISTANCE = 2000;
/** Work bound (length times distance) for the same reason. */
const MAX_WORK = 20_000_000;

/** Non-overlapping edits of `a`, in ascending order, that make it `b`. Diffed by code point, so
 *  no edit starts or ends inside a surrogate pair (Yjs would turn a lone half into U+FFFD). */
export function diffText(a: string, b: string): TextEdit[] {
  const xa = codePoints(a);
  const ya = codePoints(b);
  // Code unit offset of each code point of `a` (and the end).
  const at = new Int32Array(xa.length + 1);
  for (let i = 0; i < xa.length; i++) at[i + 1] = (at[i] ?? 0) + ((xa[i] ?? 0) > 0xffff ? 2 : 1);
  const shorter = Math.min(xa.length, ya.length);
  let p = 0;
  while (p < shorter && xa[p] === ya[p]) p++;
  let s = 0;
  while (s < shorter - p && xa[xa.length - 1 - s] === ya[ya.length - 1 - s]) s++;
  const x0 = xa.subarray(p, xa.length - s);
  const y0 = ya.subarray(p, ya.length - s);
  const n = x0.length;
  const m = y0.length;
  if (n === 0 && m === 0) return [];
  const unit = (i: number): number => at[p + i] ?? 0;
  const whole = [{ start: unit(0), end: unit(n), text: fromCodePoints(y0) }];
  if (n === 0 || m === 0) return whole;
  const maxD = Math.min(n + m, MAX_EDIT_DISTANCE, Math.floor(MAX_WORK / (n + m)));
  const off = maxD + 1;
  const v = new Int32Array(2 * maxD + 3);
  // trace[d]: the furthest x per diagonal k (in [-d-1, d+1]) before step d.
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= maxD && found < 0; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && (v[off + k - 1] ?? 0) < (v[off + k + 1] ?? 0))
          ? (v[off + k + 1] ?? 0)
          : (v[off + k - 1] ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && x0[x] === y0[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return whole;
  // Walk back from the end, collecting one-code-point deletions and insertions (indexes in x0).
  const ops: { at: number; del: boolean; ch: string }[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const t = trace[d] as Int32Array;
    const fx = (k: number) => t[k + d + 1] ?? 0;
    const k = x - y;
    const down = k === -d || (k !== d && fx(k - 1) < fx(k + 1));
    const pk = down ? k + 1 : k - 1;
    const px = fx(pk);
    const py = px - pk;
    while (x > px + (down ? 0 : 1) && y > py + (down ? 1 : 0)) {
      x--;
      y--;
    }
    if (down) ops.push({ at: px, del: false, ch: String.fromCodePoint(y0[py] ?? 0) });
    else ops.push({ at: px, del: true, ch: "" });
    x = px;
    y = py;
  }
  ops.reverse();
  const out: TextEdit[] = [];
  for (const op of ops) {
    const start = unit(op.at);
    const end = op.del ? unit(op.at + 1) : start;
    const last = out.at(-1);
    if (last !== undefined && last.end === start) {
      last.end = end;
      last.text += op.ch;
    } else out.push({ start, end, text: op.ch });
  }
  return out;
}

/** The code points of `text`. A lone surrogate is one unit of its own: the diff never pairs it
 *  with a neighbour or splits around it, but it is not valid UTF-16, so the shared text (Yjs
 *  encodes UTF-8) may hold it as U+FFFD. */
function codePoints(text: string): Uint32Array {
  const out = new Uint32Array(text.length);
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const d = text.charCodeAt(i + 1);
    if (c >= 0xd800 && c <= 0xdbff && d >= 0xdc00 && d <= 0xdfff) {
      out[n++] = (c - 0xd800) * 0x400 + (d - 0xdc00) + 0x10000;
      i++;
    } else out[n++] = c;
  }
  return out.subarray(0, n);
}

function fromCodePoints(cps: Uint32Array): string {
  let out = "";
  for (let i = 0; i < cps.length; i += 4096) {
    out += String.fromCodePoint(...cps.subarray(i, i + 4096));
  }
  return out;
}
