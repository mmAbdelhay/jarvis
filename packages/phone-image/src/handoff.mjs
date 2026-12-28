#!/usr/bin/env node
// `xdg-open` and `xclip` in the phone's Linux, which has no screen and no clipboard of its own.
// The link or text goes to jarvisd, and the app shows it for the user to tap. Exits non-zero when
// that fails, so a caller such as `gh auth login` still prints the address itself.
import { createConnection } from "node:net";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync, realpathSync } from "node:fs";

const MAX = 4096;
const REPLY_MS = 5000;

/** The request for one command line, or undefined when there is nothing to hand over. */
export function request(command, args, input) {
  if (command === "xclip") {
    // Nothing can be read back from the phone's clipboard: -o prints nothing.
    const reading = args.some((arg) => /^-(o|out)$/.test(arg));
    const text = reading ? "" : input();
    return text !== "" && text.length <= MAX ? { op: "copy", text } : undefined;
  }
  const url = args[0] ?? "";
  return url.startsWith("https://") && url.length <= MAX ? { op: "open", url } : undefined;
}

export function send(socketPath, message) {
  return new Promise((resolve) => {
    let reply = "";
    const socket = createConnection(socketPath);
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(REPLY_MS, () => done(false));
    socket.on("error", () => done(false));
    socket.on("connect", () => socket.write(`${JSON.stringify(message)}\n`));
    socket.on("data", (chunk) => {
      reply += chunk;
      const end = reply.indexOf("\n");
      if (end === -1) return;
      try {
        done(JSON.parse(reply.slice(0, end)).ok === true);
      } catch {
        done(false);
      }
    });
    socket.on("close", () => done(false));
  });
}

async function main(command, args) {
  if (command === "xclip" && args.some((arg) => /^-(o|out)$/.test(arg))) return 0;
  const message = request(command, args, () => readFileSync(0, "utf8"));
  if (message === undefined) return 1;
  const home = process.env.HOME || "/root";
  return (await send(join(home, ".jarvis-phone/browser/control.sock"), message)) ? 0 : 1;
}

// Run by the name it was linked under.
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  process.exitCode = await main(basename(process.argv[1]), process.argv.slice(2));
}
