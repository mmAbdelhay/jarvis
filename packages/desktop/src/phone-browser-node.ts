// The real process and socket behind phone-browser.ts: Chromium on its debugging pipe, and the
// private socket through which `jarvis-browser` borrows a project's profile.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { Readable, Writable } from "node:stream";
import { type PhoneOpenRequest, phoneOpenRequest } from "./phone-open.js";
import { type CdpTransport, createPhoneBrowser, type PhoneBrowser } from "./phone-browser.js";

/** The browser pack's Chromium. */
export const CHROMIUM = "/usr/bin/chromium";

/** --remote-debugging-pipe: Chromium reads fd 3 and writes fd 4, one JSON message per NUL. */
export function launchChromium(command: string, args: string[]): CdpTransport {
  const child = spawn(command, args, {
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    // Its own group, so kill() takes the helpers with it.
    detached: true,
  });
  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  const decoder = new StringDecoder("utf8");
  let message: (text: string) => void = () => {};
  let exit: () => void = () => {};
  let exited = false;
  let held = "";
  output.on("data", (chunk: Buffer) => {
    const parts = (held + decoder.write(chunk)).split("\0");
    held = parts.pop() ?? "";
    for (const part of parts) message(part);
  });
  const ended = () => {
    if (exited) return;
    exited = true;
    exit();
  };
  child.once("exit", ended);
  child.once("error", ended);
  input.on("error", () => {});
  output.on("error", () => {});
  return {
    send(text) {
      input.write(`${text}\0`);
    },
    onMessage(listener) {
      message = listener;
    },
    onExit(listener) {
      exit = listener;
    },
    kill() {
      if (exited || child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    },
  };
}

/**
 * One request line, `{"op":"acquire", project?, cwd?}`, answered by one line. The lease lasts as
 * long as the connection, so a script that dies can never leave the profiles locked.
 * The same socket takes `open` and `copy` (phone-open.ts), which `relay` hands to the app.
 */
export async function listenForScripts(
  browser: PhoneBrowser,
  folder: string,
  relay: (request: PhoneOpenRequest) => void = () => {},
): Promise<{ close(): void }> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await chmod(folder, 0o700);
  const path = join(folder, "control.sock");
  await rm(path, { force: true });
  const clients = new Set<{ destroy(): void }>();
  const server = createServer((socket) => {
    clients.add(socket);
    let text = "";
    let release: (() => void) | undefined;
    let asked = false;
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.on("close", () => {
      clients.delete(socket);
      release?.();
    });
    socket.on("data", async (chunk) => {
      if (asked) return;
      text += chunk;
      const end = text.indexOf("\n");
      if (end === -1) {
        if (text.length > 8192) socket.destroy();
        return;
      }
      asked = true;
      let request:
        | Record<"op" | "project" | "cwd" | "url" | "text", unknown>
        | Record<string, never> = {};
      try {
        request = JSON.parse(text.slice(0, end)) ?? {};
      } catch {}
      if (request.op === "open" || request.op === "copy") {
        const wanted = phoneOpenRequest(request);
        if (wanted !== undefined) relay(wanted);
        return void socket.end(`{"ok":${wanted !== undefined}}\n`);
      }
      if (request.op !== "acquire") return void socket.end('{"ok":false,"reason":"invalid"}\n');
      const result = await browser.lease(request);
      if (!result.ok) return void socket.end(`${JSON.stringify(result)}\n`);
      const { release: free, ...lease } = result.lease;
      release = free;
      // It may have gone while the running browser was closing.
      if (socket.destroyed) return free();
      socket.write(`${JSON.stringify({ ok: true, ...lease })}\n`);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, resolve);
  });
  await chmod(path, 0o600);
  return {
    // Ending the connections tells a running script's command to stop it.
    close() {
      server.close();
      for (const client of clients) client.destroy();
    },
  };
}

/** The service as jarvisd on the phone runs it. */
export function createNodePhoneBrowser(
  home: string,
  projects: () => Record<string, string>,
  relay?: (request: PhoneOpenRequest) => void,
) {
  const root = join(home, ".jarvis-phone/browser");
  const browser = createPhoneBrowser({
    projects,
    root,
    chromium: CHROMIUM,
    installed: () => existsSync(CHROMIUM),
    launch: (args) => launchChromium(CHROMIUM, args),
  });
  const scripts = listenForScripts(browser, root, relay).catch(() => {
    console.error("phone browser: the script socket could not be opened");
    return { close() {} };
  });
  return {
    ...browser,
    async dispose() {
      (await scripts).close();
      await browser.dispose();
    },
  };
}
