// The Claude Code hook that guards a fix-room session. Jarvis writes it to disk at runtime (see
// fix-guard.ts) and passes it per session through --settings. It only talks to Jarvis's own
// loopback gate; every failure on a PreToolUse event is a deny.
// argv: <secretPath> <port>. stdin: the hook JSON.
export const FIX_GUARD_HOOK_SCRIPT = `import { readFileSync } from "node:fs";

const TIMEOUT_MS = 5000;
const raw = (() => {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
})();

function out(o) {
  process.stdout.write(JSON.stringify(o) + "\\n");
}
function deny(reason) {
  out({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
}

let event = "PreToolUse";
try {
  const p = JSON.parse(raw);
  if (typeof p?.hook_event_name === "string") event = p.hook_event_name;
} catch {
  // an unreadable payload is treated as a PreToolUse: fail closed
}

try {
  const [secretPath, port] = process.argv.slice(2);
  const secret = readFileSync(secretPath, "utf8").trim();
  if (!secret || !/^[0-9]+$/.test(String(port))) throw new Error("bad setup");
  const res = await fetch("http://127.0.0.1:" + port + "/hook", {
    method: "POST",
    headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
    body: raw,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error("gate " + res.status);
  const answer = await res.json();
  if (event === "PreToolUse") {
    if (answer.decision === "deny") deny(String(answer.reason ?? "Denied by Jarvis"));
    else if (answer.decision === "allow") {
      out({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", ...(answer.updatedInput ? { updatedInput: answer.updatedInput } : {}) } });
    } else if (answer.decision === "pass") {
      if (answer.updatedInput) out({ hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: answer.updatedInput } });
    } else throw new Error("bad answer");
  }
} catch {
  if (event === "PreToolUse") deny("Jarvis guard unreachable");
}
process.exit(0);
`;
