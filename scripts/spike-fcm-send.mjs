// SPIKE: node scripts/spike-fcm-send.mjs [title] [body]
// Reads the push key from ~/.jarvis-release/firebase/spike-push-key.b64 (created by --gen-key) and the
// service account from ~/.jarvis-release/firebase/service-account.json. Prints neither.
import { createSign, createCipheriv, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const dir = join(homedir(), ".jarvis-release/firebase");
const keyPath = join(dir, "spike-push-key.b64");
if (process.argv[2] === "--gen-key") {
  writeFileSync(keyPath, randomBytes(32).toString("base64"), { mode: 0o600 });
  console.log("key written");
  process.exit(0);
}
if (!existsSync(keyPath)) throw new Error("run --gen-key first");
const key = Buffer.from(readFileSync(keyPath, "utf8").trim(), "base64");
const sa = JSON.parse(readFileSync(join(dir, "service-account.json"), "utf8"));
const b64u = (b) => Buffer.from(b).toString("base64url");

const now = Math.floor(Date.now() / 1000);
const unsigned = `${b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64u(JSON.stringify({
  iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging",
  aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
}))}`;
const sig = createSign("RSA-SHA256").update(unsigned).sign(sa.private_key).toString("base64url");
const tr = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${sig}` }),
});
const tj = await tr.json();
if (!tj.access_token) throw new Error(`oauth failed ${tr.status} ${tj.error ?? ""}`);

const token = readFileSync(join(dir, "spike-fcm-token.txt"), "utf8").trim();
const iv = randomBytes(12);
const c = createCipheriv("aes-256-gcm", key, iv);
const plain = JSON.stringify({ title: process.argv[2] ?? "Spike", body: process.argv[3] ?? `push ${new Date().toISOString()}` });
const ct = Buffer.concat([c.update(plain, "utf8"), c.final(), c.getAuthTag()]); // Java GCM wants tag appended
const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
  method: "POST",
  headers: { authorization: `Bearer ${tj.access_token}`, "content-type": "application/json" },
  body: JSON.stringify({ message: { token, android: { priority: "HIGH", ttl: "60s" },
    data: { v: "1", kind: "message", iv: iv.toString("base64"), ct: ct.toString("base64") } } }),
});
console.log("fcm status", res.status, res.ok ? "" : (await res.text()).replace(/[A-Za-z0-9_-]{40,}/g, "<redacted>"));
