// The second package entry — everything that touches the network, the
// filesystem for real, or third-party TLS/cert code. `@jarvis/remote`'s
// main entry (index.ts) never reaches any of this, so importing the
// package alone can never open a port; only `desktop/src/main.ts` imports
// from `@jarvis/remote/listen`.
export { alertsProof, createAlertsServer } from "./alerts-server.js";
export type { AlertsServer, AlertsServerDeps } from "./alerts-server.js";
export { listenTls } from "./server.js";
export { loadCertificate, notAfterOf, type CertificateDeps } from "./certificate.js";
export { nodeFs, nodeTimers } from "./node-io.js";
export { createSidecarProxy } from "./proxy.js";
export {
  buildWebManifest,
  createWebRequestHandler,
  listenWeb,
  webHeaders,
} from "./web-server.js";
