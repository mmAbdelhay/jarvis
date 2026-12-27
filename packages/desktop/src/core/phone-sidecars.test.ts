import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPhoneSidecars,
  phoneDatabases,
  phoneDbEnv,
  seedEditorSettings,
  type PhoneSidecars,
} from "./phone-sidecars.js";

type Reply = { status: number; headers: IncomingHttpHeaders; body: string };

function get(url: string, cookie?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { agent: false, headers: cookie ? { cookie } : {} }, (res) => {
      let body = "";
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    request.on("error", reject);
    request.end();
  });
}

describe("phone sidecars", () => {
  const seen: IncomingHttpHeaders[] = [];
  let hang = false;
  const sidecar = createServer((request, response) => {
    seen.push(request.headers);
    if (hang) response.write("open");
    else response.end(`path ${request.url}`);
  });
  let target = "";
  let phone: PhoneSidecars;

  beforeAll(async () => {
    await new Promise<void>((done) => sidecar.listen(0, "127.0.0.1", done));
    const address = sidecar.address();
    target = `http://127.0.0.1:${typeof address === "object" ? address?.port : 0}/`;
    phone = await createPhoneSidecars({ log: () => {}, port: 0 });
  });
  afterAll(async () => {
    await phone.close();
    sidecar.closeAllConnections();
    sidecar.close();
  });

  async function openPage(kind: "editor" | "database", url = target) {
    const published = phone.publish("dev", { kind, url });
    if (!published.ok) throw new Error(published.reason);
    const first = await get(published.url);
    const cookie = String(first.headers["set-cookie"]).split(";")[0] ?? "";
    const location = new URL(String(first.headers.location), published.url).href;
    return { published: published.url, first, cookie, location };
  }

  it("serves a page over plain http only with the key, then the cookie", async () => {
    const page = await openPage("editor", `${target}?folder=%2Froot`);
    expect(page.published).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/s\/[0-9a-f]{32}\/\?folder=%2Froot&k=[0-9a-f]{64}$/,
    );
    expect(page.first.status).toBe(302);
    expect((await get(page.location, page.cookie)).body).toBe("path /?folder=%2Froot");
    expect(seen.at(-1)?.cookie).toBe(`code-server-session=${phone.editorSecret}`);
    await expect(get(page.location)).rejects.toThrow();
    await expect(get(page.published)).rejects.toThrow();
  });

  it("sends DbGate its login and no editor cookie", async () => {
    const published = phone.publish("dev", {
      kind: "database",
      url: target,
      basicAuth: { login: "jarvis", password: "secret" },
    });
    if (!published.ok) throw new Error(published.reason);
    const first = await get(published.url);
    await get(
      new URL(String(first.headers.location), published.url).href,
      String(first.headers["set-cookie"]).split(";")[0],
    );
    expect(seen.at(-1)?.authorization).toBe(
      `Basic ${Buffer.from("jarvis:secret").toString("base64")}`,
    );
    expect(seen.at(-1)?.cookie).toBeUndefined();
  });

  it("is busy only while a response is open, and a revoke closes it", async () => {
    const page = await openPage("database");
    expect(phone.busy("database")).toBe(false);
    hang = true;
    const closed = new Promise<void>((done) => {
      const request = httpRequest(
        page.location,
        { agent: false, headers: { cookie: page.cookie } },
        (res) => {
          res.on("data", () => {
            expect(phone.busy("database")).toBe(true);
            expect(phone.busy("editor")).toBe(false);
            phone.revoke("dev");
          });
          res.on("close", () => done());
          res.on("error", () => done());
        },
      );
      request.end();
    });
    await closed;
    hang = false;
    await expect.poll(() => phone.busy("database")).toBe(false);
    await expect(get(page.location, page.cookie)).rejects.toThrow();
  });

  it("ends every page when every login ends", async () => {
    const page = await openPage("editor");
    phone.revoke();
    await expect(get(page.location, page.cookie)).rejects.toThrow();
  });

  it("refuses a target that is not a loopback page", () => {
    for (const url of ["nonsense", "http://10.0.0.1:80/", "https://127.0.0.1:81/"]) {
      expect(phone.publish("dev", { kind: "editor", url })).toEqual({
        ok: false,
        reason: "bad-target",
      });
    }
  });
});

describe("phoneDatabases", () => {
  it("offers only the servers the image has", () => {
    expect(phoneDatabases(() => false)).toEqual([]);
    expect(phoneDatabases((path) => path.endsWith("mariadbd")).map((c) => c.port)).toEqual([3307]);
    expect(phoneDatabases(() => true).map((c) => c.id)).toEqual(["mysql", "mariadb"]);
  });
});

describe("seedEditorSettings", () => {
  it("writes once and keeps what is there", () => {
    const dir = mkdtempSync(join(tmpdir(), "seed-"));
    const file = join(dir, "User", "settings.json");
    seedEditorSettings(dir);
    expect(JSON.parse(readFileSync(file, "utf8"))["chat.disableAIFeatures"]).toBe(true);
    writeFileSync(file, "{}");
    seedEditorSettings(dir);
    expect(readFileSync(file, "utf8")).toBe("{}");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("phoneDbEnv", () => {
  it("reads the password when asked, not when made", () => {
    const dir = mkdtempSync(join(tmpdir(), "pw-"));
    const file = join(dir, "db-password");
    const env = phoneDbEnv({}, file);
    expect(env["JARVIS_PHONE_DB_PASSWORD"]).toBe("");
    writeFileSync(file, "abc\n");
    expect(env["JARVIS_PHONE_DB_PASSWORD"]).toBe("abc");
    rmSync(dir, { recursive: true, force: true });
  });
});
