// CLI for self-hosting the rendezvous:
//   node packages/rendezvous/dist/node-main.js [--host 127.0.0.1] [--port 8787] [--public-host host:port] [--ice '<json>']
import { startNodeRendezvous } from "./node.js";
import type { IceServer } from "./core.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const host = arg("host") ?? "127.0.0.1";
const port = Number(arg("port") ?? 8787);
const publicHost = arg("public-host");
const iceJson = arg("ice");
let iceServers: IceServer[] = [{ urls: "stun:stun.cloudflare.com:3478" }];
if (iceJson) {
  try {
    iceServers = JSON.parse(iceJson) as IceServer[];
    if (!Array.isArray(iceServers)) throw new Error("not an array");
  } catch (error) {
    console.error(`invalid --ice JSON (expected an array of RTCIceServer): ${String(error)}`);
    process.exit(2);
  }
}

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`invalid --port ${arg("port")}`);
  process.exit(2);
}

if (!publicHost && (host === "0.0.0.0" || host === "::")) {
  console.warn(
    `warning: bound to ${host} without --public-host; clients will be refused until --public-host <host:port> is set to the host they dial`,
  );
}
const server = await startNodeRendezvous({ host, port, iceServers, publicHost });
console.log(`rendezvous listening on ${server.url}`);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void server.close().then(() => process.exit(0)));
}
