// The editor and database pages on This phone. The bridge's sidecar proxy needs a certificate
// with a DNS name, which a daemon on 127.0.0.1 cannot have and a WebView will not accept
// self-signed. So the same proxy and handle registry are served here over plain HTTP on
// loopback: each page still needs the one-time key, then its cookie.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import { createSidecarRegistry, type SidecarKind } from "@jarvis/remote";
import { createSidecarProxy } from "@jarvis/remote/listen";
import type { DbGateConnection } from "@jarvis/platform";
import type { SidecarPublisher } from "../dispatch.js";

/** Kept the same between starts: code-server stores its layout per origin. */
export const PHONE_SIDECAR_PORT = 7728;

export type PhoneSidecars = {
  publish: SidecarPublisher["publish"];
  /** What code-server is started with, as HASHED_PASSWORD: its session cookie must equal it. */
  editorSecret: string;
  /** Whether a page of this kind has a connection working right now. */
  busy(kind: SidecarKind): boolean;
  /** Ends the pages of one device, or of all without an id. */
  revoke(deviceId?: string): void;
  close(): Promise<void>;
};

export async function createPhoneSidecars(deps: {
  log(line: string): void;
  port?: number;
}): Promise<PhoneSidecars> {
  const registry = createSidecarRegistry({ random: randomBytes, now: Date.now });
  const proxy = createSidecarProxy({ registry, log: deps.log });
  const editorSecret = createHash("sha256").update(randomBytes(32)).digest("hex");
  const kinds = new Map<string, SidecarKind>();
  const open = new Map<SidecarKind, number>();
  const devices = new Set<string>();

  // An editor keeps a WebSocket open and DbGate a streaming response while its page is up.
  // Idle keep-alive connections are not counted.
  function hold(url: string, until: { once(event: "close", done: () => void): unknown }): void {
    const kind = kinds.get(url.split("/")[2] ?? "");
    if (kind === undefined) return;
    open.set(kind, (open.get(kind) ?? 0) + 1);
    until.once("close", () => open.set(kind, (open.get(kind) ?? 1) - 1));
  }

  const server = createServer((request, response) => {
    hold(request.url ?? "", response);
    proxy.handleRequest(request, response);
  });
  server.on("upgrade", (request, socket, head) => {
    hold(request.url ?? "", socket);
    proxy.handleUpgrade(request, socket, head);
  });
  const port = await listen(server, deps.port ?? PHONE_SIDECAR_PORT);

  return {
    editorSecret,
    publish(deviceId, target) {
      const parsed = URL.canParse(target.url) ? new URL(target.url) : undefined;
      if (parsed?.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || !parsed.port) {
        return { ok: false, reason: "bad-target" };
      }
      devices.add(deviceId);
      const published = registry.publish(deviceId, {
        kind: target.kind,
        port: Number(parsed.port),
        ...(target.basicAuth === undefined ? {} : { basicAuth: target.basicAuth }),
        ...(target.kind === "editor" ? { cookie: `code-server-session=${editorSecret}` } : {}),
      });
      kinds.set(published.handle, target.kind);
      const path = parsed.pathname.replace(/^\//, "");
      const query = parsed.search === "" ? "?" : `${parsed.search}&`;
      return {
        ok: true,
        url: `http://127.0.0.1:${port}/s/${published.handle}/${path}${query}k=${published.key}${parsed.hash}`,
      };
    },
    busy: (kind) => (open.get(kind) ?? 0) > 0,
    revoke(deviceId) {
      for (const id of deviceId === undefined ? [...devices] : [deviceId]) {
        devices.delete(id);
        registry.revokeDevice(id);
        proxy.closeDevice(id);
      }
    },
    close() {
      registry.clear();
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

/** The wanted port, or any free one when something else holds it. */
function listen(server: Server, wanted: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const bind = (port: number): void => {
      server.once("error", (error: NodeJS.ErrnoException) => {
        if (port !== 0 && error.code === "EADDRINUSE") bind(0);
        else reject(error);
      });
      server.listen(port, "127.0.0.1", () => {
        server.removeAllListeners("error");
        const address = server.address();
        resolve(typeof address === "object" && address !== null ? address.port : port);
      });
    };
    bind(wanted);
  });
}

/** The image's own MySQL and MariaDB, offered when a project declares no database of its own.
 *  Both take root on 127.0.0.1 with the image's password. DbGate hides "Add connection" while any
 *  connection is seeded, as it does on the laptop for a project with `databases:`. */
export function phoneDatabases(exists: (path: string) => boolean): DbGateConnection[] {
  const local = { host: "127.0.0.1", user: "root", passwordEnv: PHONE_DB_PASSWORD_ENV };
  const servers: [string, DbGateConnection][] = [
    [
      "/opt/mysql/bin/mysqld",
      { ...local, id: "mysql", label: "MySQL", engine: "mysql", port: 3306 },
    ],
    [
      "/usr/sbin/mariadbd",
      { ...local, id: "mariadb", label: "MariaDB", engine: "mariadb", port: 3307 },
    ],
  ];
  return servers.filter(([binary]) => exists(binary)).map(([, connection]) => connection);
}

const PHONE_DB_PASSWORD_ENV = "JARVIS_PHONE_DB_PASSWORD";
/** Made by `jarvis-phone run` (packages/phone-image), which also gives root that password. */
const PHONE_DB_PASSWORD_FILE = "/var/lib/jarvis/services/db-password";

/** What DbGate's seeded connections read their password from, fresh at every start. */
export function phoneDbEnv(
  env: NodeJS.ProcessEnv,
  file = PHONE_DB_PASSWORD_FILE,
): NodeJS.ProcessEnv {
  return {
    ...env,
    get [PHONE_DB_PASSWORD_ENV]() {
      return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
    },
  };
}

/** Editor settings for a phone's screen and process limit. Written once: the user's own stay. */
export function seedEditorSettings(userDataDir: string): void {
  const file = join(userDataDir, "User", "settings.json");
  if (existsSync(file)) return;
  const settings = {
    // The assistant panel takes a third of the screen, and Claude Code runs in the terminal.
    "chat.disableAIFeatures": true,
    "workbench.secondarySideBar.defaultVisibility": "hidden",
    "workbench.startupEditor": "none",
    // Dark like the app around it.
    "workbench.colorTheme": "Default Dark Modern",
    // 360 to 412 px wide, and under half the height with the keyboard up.
    "editor.minimap.enabled": false,
    "editor.wordWrap": "on",
    "editor.fontSize": 14,
    "editor.folding": false,
    "editor.glyphMargin": false,
    "editor.lineNumbersMinChars": 3,
    "breadcrumbs.enabled": false,
    "window.commandCenter": false,
    "window.menuBarVisibility": "compact",
    "workbench.activityBar.location": "top",
    "workbench.layoutControl.enabled": false,
    "workbench.navigationControl.enabled": false,
    "workbench.statusBar.visible": false,
    "workbench.tips.enabled": false,
    "telemetry.telemetryLevel": "off",
    "extensions.autoUpdate": false,
    "extensions.autoCheckUpdates": false,
    "typescript.disableAutomaticTypeAcquisition": true,
  };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
}
