// The phone over adb. Only the app named on the command line is started or looked at.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** `input text` goes through the phone's shell: spaces become %s and the whole is quoted. */
export const inputText = (text) => `'${text.replaceAll(" ", "%s").replaceAll("'", `'\\''`)}'`;

export function adbDevice(serial, app, out) {
  const run = (args, options = {}) =>
    execFileSync("adb", ["-s", serial, ...args], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      ...options,
    });
  const sh = (command) => run(["shell", command]);
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  let screen;
  const read = () => {
    const [width, height] = /(\d+)x(\d+)\s*$/.exec(sh("wm size").trim()).slice(1).map(Number);
    const density = Number(/(\d+)\s*$/.exec(sh("wm density").trim())[1]);
    return { width, height, density };
  };
  return {
    screen: () => {
      screen ??= read();
      return screen;
    },
    async dump() {
      return sh(
        "uiautomator dump /sdcard/phone-day.xml >/dev/null 2>&1; cat /sdcard/phone-day.xml; rm -f /sdcard/phone-day.xml",
      );
    },
    async tap(x, y) {
      sh(`input tap ${x} ${y}`);
      await sleep(400);
    },
    async type(text) {
      sh(`input text ${inputText(text)}`);
      await sleep(400);
    },
    async key(name) {
      sh(`input keyevent KEYCODE_${name}`);
      await sleep(400);
    },
    async scroll(way = "down") {
      const { width, height } = this.screen();
      const [from, to] = (way === "up" ? [0.3, 0.7] : [0.7, 0.3]).map((at) =>
        Math.round(height * at),
      );
      sh(`input swipe ${width >> 1} ${from} ${width >> 1} ${to} 250`);
      await sleep(400);
    },
    async openApp() {
      sh(`monkey -p ${app} -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1`);
      await sleep(800);
    },
    async network(on) {
      sh(`svc wifi ${on ? "enable" : "disable"}; svc data ${on ? "enable" : "disable"}`);
    },
    async screenshot(name) {
      const path = join(out, `${name}.png`);
      writeFileSync(path, run(["exec-out", "screencap", "-p"], { encoding: "buffer" }));
      return path;
    },
    sleep,
  };
}
