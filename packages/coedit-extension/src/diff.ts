// The edits that turn one text into another, smallest first (Myers' O(ND) diff, by UTF-16 code
// unit). The editor shares a buffer it cannot describe by its own change events (after a reset)
// as these edits: text both sides have keeps its Yjs items, so what others type into it at the
// same time stays where they put it. One replaced region would delete and re-insert that text,
// moving their edits to its start.

export type TextEdit = { start: number; end: number; text: string };

/** At most this many differing code units are diffed finely; past it, one region. */
const MAX_EDIT_DISTANCE = 2000;
/** Work bound (length times distance) for the same reason. */
const MAX_WORK = 20_000_000;

/** Non-overlapping edits of `a`, in ascending order, that make it `b`. */
export function diffText(a: string, b: string): TextEdit[] {
  const shorter = Math.min(a.length, b.length);
  let p = 0;
  while (p < shorter && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < shorter - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) {
    s++;
  }
  const x0 = a.slice(p, a.length - s);
  const y0 = b.slice(p, b.length - s);
  const n = x0.length;
  const m = y0.length;
  if (n === 0 && m === 0) return [];
  const whole = [{ start: p, end: p + n, text: y0 }];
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
      while (x < n && y < m && x0.charCodeAt(x) === y0.charCodeAt(y)) {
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
  // Walk back from the end, collecting one-unit deletions and insertions (positions in `a`).
  const ops: { at: number; del: boolean; ch: string }[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const t = trace[d] as Int32Array;
    const at = (k: number) => t[k + d + 1] ?? 0;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const pk = down ? k + 1 : k - 1;
    const px = at(pk);
    const py = px - pk;
    while (x > px + (down ? 0 : 1) && y > py + (down ? 1 : 0)) {
      x--;
      y--;
    }
    if (down) ops.push({ at: px, del: false, ch: y0.charAt(py) });
    else ops.push({ at: px, del: true, ch: "" });
    x = px;
    y = py;
  }
  ops.reverse();
  const out: TextEdit[] = [];
  for (const op of ops) {
    const start = p + op.at;
    const end = op.del ? start + 1 : start;
    const last = out.at(-1);
    if (last !== undefined && last.end === start) {
      last.end = end;
      last.text += op.ch;
    } else out.push({ start, end, text: op.ch });
  }
  return out;
}
