// A stand-in for Claude Code in a terminal: the files Jarvis reads (pid record, transcript) and
// screens its parsers understand. What it "does" is fixed, so a run is the same every time.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const config = process.env.CLAUDE_CONFIG_DIR ?? join(process.env.HOME, ".claude");
const account = basename(config);
const cwd = process.cwd();
const credentials = join(config, ".credentials.json");
const args = process.argv.slice(2);
const resumed = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : undefined;
const sessionId = resumed ?? randomUUID();
const project = join(config, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
const transcript = join(project, `${sessionId}.jsonl`);
mkdirSync(join(config, "sessions"), { recursive: true });
mkdirSync(project, { recursive: true });
writeFileSync(
  join(config, "sessions", `${process.pid}.json`),
  JSON.stringify({ pid: process.pid, sessionId }),
);

let parent = null;
function record(role, content) {
  const uuid = randomUUID();
  const entry = {
    type: role,
    sessionId,
    cwd,
    gitBranch: "main",
    timestamp: new Date().toISOString(),
    uuid,
    parentUuid: parent,
    message:
      role === "user"
        ? { role, content }
        : { role, model: "claude-fake-1", content, usage: { input_tokens: 1, output_tokens: 1 } },
  };
  parent = uuid;
  appendFileSync(transcript, `${JSON.stringify(entry)}\n`);
}

const lines = [
  "Claude Code v2.1.302",
  `account: ${account}`,
  cwd,
  ...(resumed ? [`resumed ${existsSync(transcript) ? "conversation" : "nothing"}`] : []),
  "",
];
const RULE = "─".repeat(60);
let state = "idle";
let typed = "";
let choice = 0;
let pending;

function draw() {
  const out = [...lines];
  if (state === "prompt") {
    out.push(
      RULE,
      " Edit file",
      ` ${pending.file}`,
      ` Do you want to make this edit to ${basename(pending.file)}?`,
    );
    for (const [i, label] of ["Yes", "No"].entries()) {
      out.push(` ${i === choice ? "❯" : " "} ${i + 1}. ${label}`);
    }
    out.push("", " Esc to cancel · Tab to amend");
  } else {
    if (state === "busy") out.push("✶ Working… (1s · esc to interrupt)", "");
    out.push(RULE, `❯ ${typed}`, RULE, "  ? for shortcuts");
  }
  process.stdout.write(`\x1b[2J\x1b[3J\x1b[H${out.join("\r\n")}`);
}

// What to change for a request: the first rule whose words are in it.
function edit(request) {
  const total = join(cwd, "src", "total.js");
  if (/review|round/i.test(request)) {
    return { file: total, from: "return a + b;", to: "return Math.round((a + b) * 100) / 100;" };
  }
  return { file: total, from: "return a - b;", to: "return a + b;" };
}

function finish(text, tools = []) {
  record("assistant", [{ type: "text", text }, ...tools]);
  lines.push(`⏺ ${text}`, "", "✻ Baked for 1s", "");
  state = "idle";
  draw();
}

function submit(text) {
  typed = "";
  if (!text) return draw();
  lines.push(`❯ ${text}`, "");
  if (text === "/exit") process.exit(0);
  if (text === "/login") {
    writeFileSync(credentials, "{}");
    lines.push("Login successful", "");
    return draw();
  }
  if (!existsSync(credentials)) {
    lines.push("  ⎿  Not logged in · Please run /login", "");
    return draw();
  }
  record("user", text);
  state = "busy";
  draw();
  setTimeout(() => {
    if (!/fix|address|change/i.test(text)) return finish(`${account} answered: ${text}`);
    pending = edit(text);
    choice = 0;
    state = "prompt";
    draw();
  }, 700);
}

function answer(yes) {
  state = "busy";
  draw();
  setTimeout(() => {
    if (!yes) return finish("Left the file as it was.");
    const before = readFileSync(pending.file, "utf8");
    writeFileSync(pending.file, before.replace(pending.from, pending.to));
    finish(`Changed ${basename(pending.file)}.`, [
      {
        type: "tool_use",
        id: `toolu_${randomUUID().slice(0, 8)}`,
        name: "Edit",
        input: { file_path: pending.file, old_string: pending.from, new_string: pending.to },
      },
    ]);
  }, 500);
}

process.stdin.setRawMode?.(true);
process.stdin.setEncoding("utf8");
// Arrow keys, else one character at a time.
const KEYS = new RegExp(`${String.fromCharCode(27)}\\[[ABCD]|[\\s\\S]`, "g");
process.stdin.on("data", (chunk) => {
  const data = chunk.replaceAll("\x1b[200~", "").replaceAll("\x1b[201~", "");
  for (const [token] of data.matchAll(KEYS)) {
    if (token === "\x03" || token === "\x04") process.exit(0);
    if (state === "prompt") {
      if (token === "\x1b[A") choice = 0;
      else if (token === "\x1b[B") choice = 1;
      else if (token === "1" || token === "2") answer(token === "1");
      else if (token === "\r") answer(choice === 0);
      else if (token === "\x1b") answer(false);
      if (state === "prompt") draw();
    } else if (token === "\r" || token === "\n") submit(typed.trim());
    else if (token === "\x7f") typed = typed.slice(0, -1);
    else if (token.length === 1 && token >= " ") typed += token;
  }
  if (state === "idle") draw();
});
if (!existsSync(credentials)) lines.push("Not logged in · Please run /login", "");
draw();
