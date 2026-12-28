import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error the phone image's scripts are plain ESM
import { request, send } from "./handoff.mjs";

describe("request", () => {
  const none = () => "";

  it("opens https addresses only", () => {
    expect(request("xdg-open", ["https://github.com/login/device"], none)).toEqual({
      op: "open",
      url: "https://github.com/login/device",
    });
    for (const url of ["http://x", "file:///etc/passwd", "", `https://${"a".repeat(4096)}`]) {
      expect(request("xdg-open", [url], none)).toBeUndefined();
    }
  });

  it("copies what is piped to xclip, whatever its flags", () => {
    expect(request("xclip", ["-in", "-selection", "clipboard"], () => "AB12-CD34")).toEqual({
      op: "copy",
      text: "AB12-CD34",
    });
    expect(request("xclip", [], () => "a".repeat(4097))).toBeUndefined();
    expect(request("xclip", ["-o"], () => "x")).toBeUndefined();
  });
});

describe("send", () => {
  const dir = mkdtempSync(join(tmpdir(), "h-"));
  const path = join(dir, "s");
  const got: string[] = [];
  let server: Server;

  beforeAll(async () => {
    server = createServer((socket) =>
      socket.on("data", (data) => {
        got.push(String(data));
        socket.end(`{"ok":${String(data).includes("yes")}}\n`);
      }),
    );
    await new Promise<void>((done) => server.listen(path, done));
  });
  afterAll(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("sends one line and reports the answer", async () => {
    expect(await send(path, { op: "copy", text: "yes" })).toBe(true);
    expect(await send(path, { op: "copy", text: "no" })).toBe(false);
    expect(got[0]).toBe('{"op":"copy","text":"yes"}\n');
  });

  it("fails without a socket", async () => {
    expect(await send(join(dir, "missing"), { op: "open", url: "https://x" })).toBe(false);
  });
});
