// What /proc says about processes. A pid alone proves nothing after a phone restart (Android
// reuses them densely), so a process is identified by pid and start time together.
import { readFileSync, readdirSync } from "node:fs";

/** `/proc/<pid>/stat`: the name may hold spaces and brackets, so read after the last one. */
export function parseStat(text) {
  const fields = text
    .slice(text.lastIndexOf(")") + 1)
    .trim()
    .split(" ");
  return { state: fields[0], parent: Number(fields[1]), started: fields[19] };
}

export function createProc(root = "/proc") {
  const stat = (pid) => {
    try {
      return parseStat(readFileSync(`${root}/${pid}/stat`, "utf8"));
    } catch {
      return undefined;
    }
  };
  const rssKb = (pid) => {
    try {
      const status = readFileSync(`${root}/${pid}/status`, "utf8");
      return Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0);
    } catch {
      return 0;
    }
  };
  return {
    /** Every process visible here. Android kills an app's children past about 32 of them. */
    count: () => readdirSync(root).filter((name) => /^\d+$/.test(name)).length,
    startTime(pid) {
      const s = stat(pid);
      return s === undefined || s.state === "Z" ? undefined : s.started;
    },
    /** Resident memory of a process and everything it started. */
    treeKb(pid) {
      const children = new Map();
      for (const name of readdirSync(root)) {
        const parent = /^\d+$/.test(name) ? stat(name)?.parent : undefined;
        if (parent === undefined) continue;
        children.set(parent, [...(children.get(parent) ?? []), Number(name)]);
      }
      let total = 0;
      for (const queue = [pid]; queue.length > 0; ) {
        const next = queue.pop();
        total += rssKb(next);
        queue.push(...(children.get(next) ?? []));
      }
      return total;
    },
  };
}
