// A stand-in for the Copilot CLI: its session folder and a plain prompt.
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const id = randomUUID();
const dir = join(process.env.HOME, ".copilot", "session-state", id);
mkdirSync(dir, { recursive: true });
const now = new Date().toISOString();
writeFileSync(
  join(dir, "workspace.yaml"),
  `id: ${id}\ncwd: ${process.cwd()}\nbranch: main\nname: copilot session\ncreated_at: ${now}\nupdated_at: ${now}\n`,
);
const event = (type, data) =>
  appendFileSync(join(dir, "events.jsonl"), `${JSON.stringify({ type, data })}\n`);

process.stdout.write("GitHub Copilot CLI (fake)\r\naccount: copilot\r\n\r\n> ");
let typed = "";
// A boxed numbered question, answered with the arrows and Enter.
let asking = false;
let choice = 0;
const ask = () =>
  process.stdout.write(
    `\x1b[2J\x1b[H│ Do you want to run this command? │\r\n│ ${choice === 0 ? "❯" : " "} 1. Yes │\r\n│ ${choice === 1 ? "❯" : " "} 2. No │\r\n`,
  );
process.stdin.setRawMode?.(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  if (asking) {
    if (chunk.includes("\x1b[B")) choice = 1;
    if (chunk.includes("\x1b[A")) choice = 0;
    if (!chunk.includes("\r")) return ask();
    asking = false;
    process.stdout.write(
      `\x1b[2J\x1b[Hcopilot ${choice === 0 ? "ran" : "did not run"} it\r\n\r\n> `,
    );
    return;
  }
  for (const ch of chunk.replaceAll("\x1b[200~", "").replaceAll("\x1b[201~", "")) {
    if (ch === "\x03" || ch === "\x04") process.exit(0);
    if (ch !== "\r" && ch !== "\n") {
      typed += ch;
      process.stdout.write(ch);
      continue;
    }
    if (typed === "/exit") process.exit(0);
    if (typed === "run the tests") {
      typed = "";
      asking = true;
      return ask();
    }
    event("user.message", { content: typed });
    const reply = `copilot answered: ${typed}`;
    event("assistant.message", { content: reply, model: "copilot-fake" });
    process.stdout.write(`\r\n● ${reply}\r\n\r\n> `);
    typed = "";
  }
});
