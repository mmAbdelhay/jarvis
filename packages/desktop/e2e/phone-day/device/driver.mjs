// Presses the app's buttons by their labels and keeps count. `device` is adb (adb.mjs) or a
// stand-in that replays saved dumps (driver.test.mjs).
import { center, find, parse, screenFlags } from "./ui.mjs";

export const SLOW_MS = 2000;

export class Missing extends Error {}

export function createDriver(device, { now = Date.now, timeoutMs = 20_000 } = {}) {
  const screen = device.screen();
  let record;
  let lastAction = now();
  /** Time spent on answers that held no screen. It does not count as waiting for the app. */
  let unread = 0;

  /** The phone reads a screen only when it holds still: no answer says nothing about the screen. */
  async function read() {
    for (let i = 0; ; i += 1) {
      const asked = now();
      const dump = await device.dump();
      if (dump.includes("<node") || i === 5) return dump;
      await device.sleep(1000);
      unread += now() - asked;
    }
  }

  async function look() {
    const nodes = parse(await read());
    for (const flag of screenFlags(nodes, screen)) {
      record.flags.set(`${flag.kind} ${flag.what}`, flag);
    }
    return nodes;
  }

  /** Waits for `pattern`, scrolling down when the screen has more; counts a wait over 2 s. */
  async function seek(pattern, { optional = false, main = false, timeout = timeoutMs } = {}) {
    const since = lastAction;
    const deadline = now() + timeout - unread;
    let scrolls = 0;
    for (;;) {
      // A dump takes a second or two itself, so the wait is measured to when it began.
      const asked = now();
      const nodes = await look();
      const node = find(nodes, pattern);
      if (node) {
        if (asked - since > SLOW_MS) record.waits.push({ for: String(pattern), ms: asked - since });
        if (main && scrolls > 1) {
          record.flags.set(`far-main-action ${pattern}`, {
            kind: "far-main-action",
            what: `${pattern}: ${scrolls} scrolls`,
            at: "",
          });
        }
        return node;
      }
      if (scrolls < 4 && nodes.some((n) => n.scrollable)) {
        await device.scroll();
        scrolls += 1;
        record.scrolls += 1;
      } else if (now() - unread >= deadline) {
        if (optional) return undefined;
        throw new Missing(`nothing on screen is called ${pattern}`);
      } else {
        await device.sleep(500);
      }
    }
  }

  const acted = () => {
    lastAction = now();
  };
  return {
    seek,
    async tap(pattern, options) {
      const node = await seek(pattern, options);
      if (!node) return false;
      await device.tap(...center(node));
      record.taps += 1;
      acted();
      return true;
    },
    /** Back to the top of a page: a search that found nothing leaves it scrolled down. */
    async top() {
      for (let i = 0; i < 3; i += 1) await device.scroll("up");
      acted();
    },
    async type(text) {
      await device.type(text);
      acted();
    },
    async key(name) {
      await device.key(name);
      acted();
    },
    async openApp() {
      await device.openApp();
      acted();
    },
    async network(on) {
      await device.network(on);
      acted();
    },
    sleep: (ms) => device.sleep(ms),
    /** One scene: its numbers, its screenshot, and whether it got to the end. */
    async scene(name, work) {
      record = { scene: name, taps: 0, scrolls: 0, waits: [], flags: new Map(), skipped: [] };
      const start = now();
      lastAction = start;
      const skip = (reason) => record.skipped.push(reason);
      try {
        await work(skip);
        record.ok = true;
      } catch (error) {
        record.ok = false;
        record.error = error.message;
      }
      record.seconds = Math.round((now() - start) / 1000);
      record.screenshot = await device.screenshot(name).catch(() => undefined);
      return { ...record, flags: [...record.flags.values()] };
    },
  };
}

export function report(results, app) {
  const lines = [
    `# Phone day on a device`,
    ``,
    `App: ${app}`,
    ``,
    `| Scene | Result | Taps | Seconds | Waits over 2 s | Flags |`,
    `|---|---|---|---|---|---|`,
  ];
  for (const r of results) {
    const state = !r.ok ? "failed" : r.skipped.length ? "partly" : "passed";
    lines.push(
      `| ${r.scene} | ${state} | ${r.taps} | ${r.seconds} | ${r.waits.length} | ${r.flags.length} |`,
    );
  }
  for (const r of results) {
    lines.push(``, `## ${r.scene}`);
    if (r.error) lines.push(`- failed: ${r.error}`);
    for (const reason of r.skipped) lines.push(`- skipped: ${reason}`);
    for (const wait of r.waits)
      lines.push(`- waited ${(wait.ms / 1000).toFixed(1)} s for ${wait.for}`);
    for (const flag of r.flags)
      lines.push(`- ${flag.kind}: ${flag.what}${flag.at ? ` (at ${flag.at})` : ""}`);
    if (r.screenshot) lines.push(`- screenshot: ${r.screenshot}`);
  }
  return `${lines.join("\n")}\n`;
}
