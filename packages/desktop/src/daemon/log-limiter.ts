// Caps how often one identical log line is written, so a peer that can trigger
// the same background error in a loop cannot flood the daemon log.
export function createLogLimiter(
  write: (line: string) => void,
  opts: { max?: number; windowMs?: number; now?: () => number } = {},
): (line: string) => void {
  const max = opts.max ?? 10;
  const windowMs = opts.windowMs ?? 60_000;
  const now = opts.now ?? Date.now;
  const seen = new Map<string, { start: number; count: number }>();
  const flush = (line: string, e: { count: number }): void => {
    if (e.count > max) write(`${line} (suppressed ${e.count - max} identical messages)`);
  };
  return (line) => {
    const t = now();
    const e = seen.get(line);
    if (e && t - e.start < windowMs) {
      e.count++;
      if (e.count <= max) write(line);
      return;
    }
    if (e) flush(line, e);
    seen.set(line, { start: t, count: 1 });
    if (seen.size > 200) {
      const oldest = seen.keys().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    write(line);
  };
}
