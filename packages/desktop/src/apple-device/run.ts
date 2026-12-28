import { spawn } from "node:child_process";
import { NO_ANSWER, type Run } from "./tools.js";

const MOST = 2_000_000;

/** Runs Apple's tools from the Xcode in Applications, whatever `xcode-select` points at. */
export const runTool: Run = (file, args, o = {}) =>
  new Promise((done) => {
    const child = spawn(file, args, {
      cwd: o.cwd,
      env: { ...process.env, DEVELOPER_DIR: "/Applications/Xcode.app/Contents/Developer" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    // The last part is kept: that is where a tool says what went wrong.
    const more = (chunk: string) => {
      out = (out + chunk).slice(-MOST);
    };
    child.stdout.setEncoding("utf8").on("data", more);
    child.stderr.setEncoding("utf8").on("data", more);
    const kill = () => child.kill("SIGKILL");
    const timer = setTimeout(kill, o.ms ?? 60_000);
    if (o.signal?.aborted) kill();
    o.signal?.addEventListener("abort", kill, { once: true });
    const end = (code: number) => {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", kill);
      done({ code, out });
    };
    child.on("error", () => end(127));
    child.on("close", (code) => end(code ?? NO_ANSWER));
  });
