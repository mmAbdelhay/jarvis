// Runs inside the container (container.mjs): the phone's first day, from setup to a browser page.
import { execFileSync, spawn } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const PASSWORD = "test-password-1234";
let failures = 0;

async function step(name, work) {
  const from = Date.now();
  try {
    const detail = await work();
    console.log(`PASS ${name} (${Date.now() - from} ms)${detail ? `: ${detail}` : ""}`);
  } catch (error) {
    failures++;
    console.log(`FAIL ${name}: ${String(error.stderr || error.message).slice(-900)}`);
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sh = (command) =>
  execFileSync("bash", ["-c", command], { encoding: "utf8", stdio: "pipe" }).trim();
const must = (condition, message) => {
  if (!condition) throw new Error(message);
};

/** One `jarvis-phone` call, answered by its last line, as the app reads it. */
function phone(args, env = {}) {
  let out;
  try {
    out = execFileSync("jarvis-phone", args, { encoding: "utf8", env: { ...process.env, ...env } });
  } catch (error) {
    out = error.stdout;
  }
  return JSON.parse(out.trim().split("\n").at(-1));
}
const ok = (answer) => {
  must(answer.ok, JSON.stringify(answer));
  return answer;
};

const processes = () => readdirSync("/proc").filter((n) => /^\d+$/.test(n));
const commandLine = (pid) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ").slice(0, 90);
  } catch {
    return "";
  }
};

let runner;
function startRunner() {
  runner = spawn("jarvis-phone", ["run"], { stdio: ["ignore", "pipe", "pipe"] });
  runner.output = "";
  for (const stream of [runner.stdout, runner.stderr])
    stream.on("data", (d) => (runner.output += d));
  runner.ended = new Promise((resolve) => runner.once("exit", resolve));
}

const root = "/opt/jarvis/node_modules/";
const probe = await import(
  pathToFileURL(`${realpathSync(`${root}@jarvis/remote`)}/dist/probe-client.js`)
);
const wire = await import(pathToFileURL(`${realpathSync(`${root}@jarvis/wire`)}/dist/index.js`));

let link;
let credential;
let session;
const call = async (...args) => {
  const reply = await session.call(...args);
  must(reply.t === "res", `${args[0]} ${JSON.stringify(reply)}`);
  return reply.v;
};
async function signIn() {
  session = await probe.connectDevice(link, credential);
  await call("auth:login", { password: PASSWORD });
}

await step("setup", () => {
  const first = ok(phone(["setup"], { JARVIS_PHONE_PASSWORD: PASSWORD }));
  must(first.created && first.configured && first.password === "set", JSON.stringify(first));
  must(first.remote.enabled && first.remote.port === 7727, JSON.stringify(first));
  return JSON.stringify(first);
});

await step("setup again changes nothing", () => {
  const before = readFileSync("/root/.config/jarvis/jarvis.yaml", "utf8");
  writeFileSync("/root/p", "another-password-99\n", { mode: 0o600 });
  const again = ok(phone(["setup", "--password-file", "/root/p"]));
  must(!again.created && !again.configured && again.password === "kept", JSON.stringify(again));
  must(readFileSync("/root/.config/jarvis/jarvis.yaml", "utf8") === before, "the config changed");
  must(!readdirSync("/root").includes("p"), "the password file is still there");
});

await step("run and pair", async () => {
  startRunner();
  let answer;
  for (let i = 0; i < 100; i++) {
    answer = phone(["pair", "This phone"]);
    if (answer.error !== "not-running") break;
    await sleep(200);
  }
  ok(answer);
  link = wire.parsePairingUri(answer.link);
  must(link.host === "127.0.0.1" && link.port === 7727, answer.link.replace(/secret=[^&]+/, ""));
  credential = await probe.pairDevice(link, "This phone", { timeoutMs: 30_000 });
});

await step("a device with another name is declined", async () => {
  const other = wire.parsePairingUri(ok(phone(["pair", "This phone"])).link);
  const outcome = await probe.pairDevice(other, "Another phone", { timeoutMs: 30_000 }).then(
    () => "paired",
    (error) => error.message,
  );
  must(outcome !== "paired", "it was approved");
  return outcome;
});

await step("sign in", signIn);

await step("a starter project, and jarvisd in phone mode", async () => {
  must(readFileSync("/root/projects/phone/README.md", "utf8").length > 0, "no README");
  must(sh("git -C /root/projects/phone symbolic-ref --short HEAD") === "main", "not on main");
  const daemon = processes().find((p) => /jarvisd\.js run/.test(commandLine(p)));
  const environment = readFileSync(`/proc/${daemon}/environ`, "utf8").split("\0");
  must(environment.includes("JARVIS_PHONE=1"), "no JARVIS_PHONE");
  await call("terminal:open", "phone");
});

await step("clone refuses without a sign-in, or from another host", () => {
  const unsigned = phone(["project", "clone", "me/app"]);
  must(unsigned.error === "not-signed-in", JSON.stringify(unsigned));
  const other = phone(["project", "clone", "https://gitlab.com/me/app"]);
  must(other.error === "invalid-repo", JSON.stringify(other));
});

// The image's own @jarvis/platform records the account; only gh is a stand-in.
await step("clone with two accounts records each project's own", () => {
  sh("mkdir -p /tmp/bin && cp /tmp/fake-gh.mjs /tmp/bin/gh && chmod 755 /tmp/bin/gh");
  const accounts = [
    { login: "alice", active: true },
    { login: "bob", active: false },
  ];
  writeFileSync("/tmp/gh.json", JSON.stringify({ accounts }));
  const env = { PATH: `/tmp/bin:${process.env.PATH}`, FAKE_GH_STATE: "/tmp/gh.json" };
  const named = ok(phone(["project", "clone", "--account", "bob", "o/one"], env));
  const plain = ok(phone(["project", "clone", "o/two"], env));
  must(named.account === "bob" && plain.account === "alice", JSON.stringify([named, plain]));
  const nobody = phone(["project", "clone", "--account", "carol", "o/three"], env);
  must(nobody.error === "unknown-account", JSON.stringify(nobody));
  const password = (name) =>
    execFileSync("git", ["-C", `/root/projects/${name}`, "credential", "fill"], {
      env: { ...process.env, ...env },
      input: "protocol=https\nhost=github.com\n\n",
      encoding: "utf8",
    }).match(/^password=(.*)$/m)[1];
  must(password("one") === "token-bob", password("one"));
  must(password("two") === "token-alice", password("two"));
});

await step("add a project while running", () => {
  sh(
    "mkdir -p /root/projects/demo && cd /root/projects/demo && git init -q -b main && git config user.name t && git config user.email t@example.invalid && echo hi > a.txt && git add -A && git commit -qm start",
  );
  const added = ok(phone(["project", "add", "demo", "/root/projects/demo"]));
  must(added.through === "daemon", JSON.stringify(added));
});

// The real `gh`, with accounts whose tokens are made up.
await step("two GitHub accounts, and a project that needs a third", async () => {
  mkdirSync("/root/.config/gh", { recursive: true });
  writeFileSync(
    "/root/.config/gh/hosts.yml",
    `github.com:
    git_protocol: https
    users:
        sam:
            oauth_token: made-up-sam
        sam-work:
            oauth_token: made-up-work
    user: sam
    oauth_token: made-up-sam
`,
    { mode: 0o600 },
  );
  const demo = ["-C", "/root/projects/demo"];
  execFileSync("git", [...demo, "config", "jarvis.githubUser", "sam-gone"]);
  const before = await call("copy:accounts");
  must(
    before.accounts.map((a) => `${a.login} ${a.active}`).join() === "sam true,sam-work false" &&
      // The clones above belong to accounts that are gone too.
      before.needed.join() === "alice,bob,sam-gone",
    JSON.stringify(before),
  );
  const set = await call("copy:setAccount", "demo", "sam-work");
  must(set.ok, JSON.stringify(set));
  const filled = execFileSync("git", [...demo, "credential", "fill"], {
    input: "protocol=https\nhost=github.com\n\n",
    encoding: "utf8",
  });
  must(/^username=sam-work\npassword=made-up-work$/m.test(filled), "not as sam-work");
  const after = await call("copy:accounts");
  must(after.needed.join() === "alice,bob", JSON.stringify(after));
  rmSync("/root/.config/gh", { recursive: true });
  execFileSync("git", [...demo, "config", "--unset-all", "jarvis.githubUser"]);
  execFileSync("git", [...demo, "config", "--remove-section", "credential.https://github.com"]);
});

let pane;
const screen = async () => (await call("terminal:snapshot", pane)).text;
async function waitFor(pattern, limitMs = 15_000) {
  const deadline = Date.now() + limitMs;
  let text = "";
  while (Date.now() < deadline) {
    text = await screen();
    if (pattern.test(text)) return text;
    await sleep(100);
  }
  throw new Error(`no ${pattern} in: ${text.slice(-600)}`);
}

await step("terminal", async () => {
  await call("terminal:open", "demo");
  await sleep(1500);
  const tab = (await call("workspace:snapshot")).tabs.find(
    (t) => t.kind === "terminal" && t.project === "demo",
  );
  pane = (await call("terminal:panes", tab.id))[0].paneKey;
  session.subscribe([{ ch: "terminal:data", key: pane }]);
  await call("terminal:resize", pane, 120, 40);
  await call("terminal:input", pane, "echo hi-$((40+2)) $SHELL; git log --oneline | head -1\r");
  await waitFor(/hi-42 \/bin\/bash[\s\S]*start/);
  await call("terminal:input", pane, "which claude node gh jarvisd && echo paths-$((1+1))\r");
  await waitFor(/paths-2/);
});

await step("Claude Code opens in a terminal", async () => {
  await call("terminal:input", pane, "claude\r");
  await waitFor(/Welcome|Claude Code|theme|Choose/i, 30_000);
  must(
    processes().some((p) => /^(\S*\/)?claude\b/.test(commandLine(p))),
    "no claude process",
  );
  await call("terminal:input", pane, "\u0003\u0003");
});

await step("the bridge listens on 127.0.0.1 only", () => {
  const listening = sh("lsof -nP -iTCP -sTCP:LISTEN -Fn | grep '^n' | sort -u");
  must(
    listening.split("\n").every((l) => l.startsWith("n127.0.0.1:")),
    listening,
  );
  return listening.replace(/\n/g, " ");
});

await step("php extensions and composer", () => {
  const modules = sh("php -m").split("\n");
  for (const name of [
    "gd",
    "intl",
    "bcmath",
    "zip",
    "mbstring",
    "curl",
    "xml",
    "pdo_mysql",
    "mysqli",
    "redis",
  ]) {
    must(modules.includes(name), `missing ${name}`);
  }
  return `${sh("php -r 'echo PHP_VERSION;'")}, ${sh("composer --version 2>/dev/null").split("\n")[0]}`;
});

await step("go builds and runs", () => {
  writeFileSync(
    "/tmp/main.go",
    'package main\nimport "fmt"\nfunc main() { fmt.Println("go-ok") }\n',
  );
  must(sh("cd /tmp && go run main.go") === "go-ok", "wrong output");
  return sh("go version");
});

const service = (action, name) => ok(phone(["service", action, ...(name ? [name] : [])]));

await step("services are listed", () => {
  const listed = service("list");
  must(
    listed.services.map((s) => s.name).join() === "mysql,mariadb,redis,meilisearch,mailpit",
    JSON.stringify(listed),
  );
  return `${listed.processes} processes`;
});

const DB_PASSWORD_FILE = "/var/lib/jarvis/services/db-password";
const checks = {
  mysql: () =>
    sh(
      // Over TCP with the password, over the socket with none.
      `mysql -uroot -e 'create database if not exists app' && DB_PASSWORD=$(cat ${DB_PASSWORD_FILE}) php -r '$p=new PDO("mysql:host=127.0.0.1;dbname=app","root",getenv("DB_PASSWORD"));$p->exec("create table if not exists t(x int)");$p->exec("insert into t values(1)");echo "rows=",$p->query("select count(*) from t")->fetchColumn();' && php -r 'new PDO("mysql:host=localhost","root","");echo " socket ok";'`,
    ),
  mariadb: () =>
    sh(
      `mariadb -e 'create database if not exists g' && MYSQL_PWD=$(cat ${DB_PASSWORD_FILE}) mariadb --protocol=tcp -h127.0.0.1 -P3307 -uroot -e 'select 41+1 as x' | tail -1`,
    ),
  redis: () =>
    sh(`php -r '$r=new Redis;$r->connect("127.0.0.1");$r->set("k","v");echo $r->get("k");'`),
  meilisearch: () => sh("curl -fsS http://127.0.0.1:7700/health"),
  mailpit: () => {
    writeFileSync("/tmp/mail.txt", "Subject: hello\r\n\r\nbody\r\n");
    sh(
      "curl -fsS smtp://127.0.0.1:1025 --mail-from a@example.invalid --mail-rcpt b@example.invalid -T /tmp/mail.txt",
    );
    const total = JSON.parse(sh("curl -fsS http://127.0.0.1:8025/api/v1/messages")).total;
    must(total === 1, `messages=${total}`);
    return `messages=${total}`;
  },
};

for (const [name, check] of Object.entries(checks)) {
  await step(`service ${name}`, () => {
    const started = service("start", name).service;
    must(started.running, JSON.stringify(started));
    return `${check()}, ${Math.round(started.memoryKb / 1024)} MB`;
  });
}

await step("all services at once", () => {
  const listed = service("list");
  must(
    listed.services.every((s) => s.running),
    JSON.stringify(listed),
  );
  for (const pid of processes()) console.log(`  ${pid} ${commandLine(pid)}`);
  const memory = listed.services.map((s) => `${s.name} ${Math.round(s.memoryKb / 1024)} MB`);
  const listening = sh("lsof -nP -iTCP -sTCP:LISTEN -Fn | grep '^n' | sort -u").split("\n");
  must(
    listening.every((l) => l.startsWith("n127.0.0.1:")),
    listening.join(" "),
  );
  return `${listed.processes} processes, ${memory.join(", ")}`;
});

await step("database root needs the password over TCP, nothing over the socket", () => {
  for (const port of [3306, 3307]) {
    const open = sh(
      `mariadb --no-defaults --protocol=tcp -h127.0.0.1 -P${port} -uroot -e 'select 1' >/dev/null 2>&1; echo $?`,
    );
    must(open !== "0", `${port} takes root without a password`);
  }
  must(sh(`stat -c %a ${DB_PASSWORD_FILE}`) === "600", "the password file is readable");
  const logins = service("list").services.filter((s) => s.login);
  must(logins.map((s) => s.name).join() === "mysql,mariadb", JSON.stringify(logins.length));
});

await step(
  "copilot and codex run",
  () => `${sh("copilot --version | head -1")}; ${sh("codex --version")}`,
);

await step("services stop", () => {
  for (const name of Object.keys(checks)) {
    const stopped = service("stop", name).service;
    must(!stopped.running && !stopped.forced, JSON.stringify(stopped));
  }
});

await step("MySQL keeps its data over a second start", () => {
  service("start", "mysql");
  must(sh("mysql -uroot -N -e 'select count(*) from app.t'") === "1", "rows lost");
});

await step("Arabic page in Chromium", async () => {
  const script = `
    const { chromium } = require("playwright-core");
    const fs = require("node:fs");
    (async () => {
      const browser = await chromium.launch({ executablePath: "/usr/bin/chromium" });
      const page = await browser.newPage();
      await page.setContent('<html lang="ar" dir="rtl"><body style="font:32px Arial"><h1>مرحبا بالعالم</h1><p>هذه صفحة اختبار على الهاتف 123</p><input id="i"><button onclick="document.title=i.value">تم</button></body></html>');
      await page.fill("#i", "نجاح");
      await page.click("button");
      const width = await page.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector("h1")); return r.getBoundingClientRect().width; });
      const running = fs.readdirSync("/proc").filter((n) => /^\\d+$/.test(n)).length;
      await page.screenshot({ path: "/tmp/arabic.png" });
      console.log(JSON.stringify({ title: await page.title(), h1: await page.textContent("h1"), width, running, version: browser.version() }));
      await browser.close();
    })().catch((e) => { console.error(e.message); process.exit(1); });
  `;
  writeFileSync("/tmp/page.js", script);
  const result = JSON.parse(sh("node /tmp/page.js"));
  must(
    result.title === "نجاح" && result.h1 === "مرحبا بالعالم" && result.width > 50,
    JSON.stringify(result),
  );
  const font = sh("fc-match 'Arial:lang=ar' family");
  return `${JSON.stringify(result)}, Arabic font: ${font}, Arial: ${sh("fc-match Arial family")}`;
});

await step("jarvis-browser lends a project's profile to a script", () => {
  writeFileSync(
    "/root/projects/demo/shot.js",
    `const { chromium } = require("playwright-core");
    (async () => {
      const context = await chromium.launchPersistentContext(
        process.env.JARVIS_BROWSER_PROFILE, JSON.parse(process.env.JARVIS_BROWSER_OPTIONS));
      const page = await context.newPage();
      await page.setContent("<h1>مرحبا</h1>");
      await page.pdf({ path: "guide.pdf", format: "A4" });
      console.log(await page.textContent("h1"));
      await context.close();
    })().catch((e) => { console.error(e.message); process.exit(1); });`,
  );
  const printed = sh("cd /root/projects/demo && jarvis-browser run shot.js");
  must(printed === "مرحبا", printed);
  must(sh("head -c4 /root/projects/demo/guide.pdf") === "%PDF", "no PDF");
  const outside = sh("cd /tmp && jarvis-browser run /root/projects/demo/shot.js 2>&1 || true");
  must(/no Jarvis project/.test(outside), outside);
});

// A stand-in for the API, only to see what Claude Code sends it.
await step("Claude reads the phone's notes, in any account", async () => {
  const bodies = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      bodies.push(body);
      response.writeHead(400, { "content-type": "application/json" });
      response.end('{"type":"error","error":{"type":"invalid_request_error","message":"stub"}}');
    });
  });
  await new Promise((resolve) => server.listen(8999, "127.0.0.1", resolve));
  const seen = () =>
    bodies.some((b) => b.includes("jarvis-browser run") && b.includes("Android phone"));
  for (const config of ["/root/.claude", "/root/.config/claude-accounts/work"]) {
    bodies.length = 0;
    const child = spawn("claude", ["-p", "hi"], {
      cwd: "/root/projects/demo",
      stdio: "ignore",
      env: {
        ...process.env,
        CLAUDE_CONFIG_DIR: config,
        ANTHROPIC_API_KEY: "stub",
        ANTHROPIC_BASE_URL: "http://127.0.0.1:8999",
      },
    });
    const deadline = Date.now() + 40_000;
    while (!seen() && Date.now() < deadline) await sleep(200);
    child.kill("SIGKILL");
    must(seen(), `not sent with ${config}; ${bodies.length} requests`);
  }
  server.close();
});

/** A process and all it started: how many, and their share of memory (Pss). */
function tree(pattern) {
  const parent = new Map(
    processes().map((pid) => {
      try {
        return [pid, readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1).split(" ")[1]];
      } catch {
        return [pid, "0"];
      }
    }),
  );
  const roots = new Set(processes().filter((pid) => pattern.test(commandLine(pid))));
  const members = [...parent.keys()].filter((pid) => {
    for (let at = pid; at && at !== "0"; at = parent.get(at)) if (roots.has(at)) return true;
    return false;
  });
  let kb = 0;
  for (const pid of members) {
    try {
      kb += Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))[1]);
    } catch {}
  }
  return { processes: members.length, megabytes: Math.round(kb / 1024) };
}

/** Runs one page script in the browser pack's Chromium, while this process keeps its session. */
async function inBrowser(name, script, url) {
  writeFileSync(
    `/tmp/${name}.js`,
    `const { chromium } = require("playwright-core");
    (async () => {
      const browser = await chromium.launch({ executablePath: "/usr/bin/chromium" });
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      try {
        await page.goto(process.argv[2], { timeout: 90000 });
        ${script}
      } finally {
        await page.screenshot({ path: "/tmp/${name}.png" }).catch(() => {});
        await browser.close();
      }
    })().catch((e) => { console.error(e.message); process.exit(1); });`,
  );
  const child = spawn("node", [`/tmp/${name}.js`, url], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let errors = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (errors += d));
  const lines = () => out.split("\n").filter(Boolean);
  const done = new Promise((resolve, reject) =>
    child.once("exit", (code) => (code === 0 ? resolve(lines()) : reject(new Error(errors)))),
  );
  // The script prints "open" when its page is up and waits, so it can be measured.
  const open = new Promise((resolve) => child.stdout.on("data", () => resolve()));
  await Promise.race([open, done]);
  return done;
}

const PAGE_URL = /^http:\/\/127\.0\.0\.1:7728\/s\/[0-9a-f]{32}\/.*[?&]k=[0-9a-f]{64}$/;
const loopbackPorts = (command) =>
  sh(`lsof -nP -a -c ${command} -iTCP -sTCP:LISTEN -Fn 2>/dev/null | grep '^n' | sort -u || true`)
    .split("\n")
    .filter(Boolean);

await step("the editor opens a file and saves it, through the bridge and proxy", async () => {
  const before = processes().length;
  const answer = await call("editor:open", "demo");
  must(answer.ok && PAGE_URL.test(answer.value), JSON.stringify(answer));
  let measured;
  const watch = setInterval(() => {
    const now = tree(/code-server/);
    if (!measured || now.processes >= measured.processes) measured = now;
  }, 1000);
  try {
    await inBrowser(
      "editor",
      `await page.waitForSelector(".monaco-workbench", { timeout: 90000 });
       // Asked the first time any folder is opened, a moment after the page is up.
       await page.getByRole("button", { name: /Yes, I trust the authors/ }).click({ timeout: 60000 });
       await page.getByRole("treeitem", { name: "a.txt" }).dblclick({ timeout: 60000 });
       await page.locator(".monaco-editor .view-lines").first().click({ timeout: 60000 });
       await page.keyboard.press("Control+End");
       await page.keyboard.type("saved-on-phone");
       await page.locator(".view-lines", { hasText: "saved-on-phone" }).first().waitFor();
       await page.keyboard.press("Control+s");
       await page.waitForTimeout(3000);
       console.log("open");
       await page.waitForTimeout(20000);`,
      answer.value,
    );
  } finally {
    clearInterval(watch);
  }
  const text = readFileSync("/root/projects/demo/a.txt", "utf8");
  must(text.includes("saved-on-phone"), `not saved: ${text}`);
  // Straight at code-server, as another app on the phone would, it asks for a password.
  const direct = tree(/code-server/).processes && loopbackPorts("node");
  const statuses = [];
  for (const line of direct || []) {
    const reply = await fetch(`http://${line.slice(1)}/?folder=/root`, {
      redirect: "manual",
    }).catch(() => undefined);
    if (reply)
      statuses.push(`${line.slice(1)}=${reply.status} ${reply.headers.get("location") ?? ""}`);
  }
  must(
    statuses.some((s) => /=302 .*login/.test(s)),
    statuses.join(", "),
  );
  for (const pid of processes()) console.log(`  ${pid} ${commandLine(pid)}`);
  return `editor tree ${JSON.stringify(measured)}, ${before} processes before; ${statuses.join(", ")}`;
});

await step("DbGate lists the tables of MySQL and MariaDB", async () => {
  service("start", "mariadb");
  sh("mysql -uroot -e 'create table if not exists app.phone_mysql_table(x int)'");
  sh(
    "mariadb -e 'create database if not exists g; create table if not exists g.phone_maria_table(x int)'",
  );
  const answer = await call("database:open", "demo");
  must(answer.ok && PAGE_URL.test(answer.value.url), JSON.stringify(answer));
  let measured;
  const watch = setInterval(() => {
    const now = tree(/dbgate-serve|dbgate-api/);
    if (!measured || now.processes >= measured.processes) measured = now;
  }, 1000);
  try {
    await inBrowser(
      "database",
      `for (const [server, database, table] of [["MySQL", "app", "phone_mysql_table"], ["MariaDB", "g", "phone_maria_table"]]) {
         await page.getByText(server).first().click({ timeout: 90000 });
         await page.getByText(database, { exact: true }).first().click({ timeout: 60000 });
         await page.getByText(table).first().waitFor({ timeout: 60000 });
       }
       console.log("open");
       await page.waitForTimeout(5000);`,
      answer.value.url,
    );
  } finally {
    clearInterval(watch);
  }
  for (const pid of processes()) console.log(`  ${pid} ${commandLine(pid)}`);
  const listening = sh("lsof -nP -iTCP -sTCP:LISTEN -Fn | grep '^n' | sort -u").split("\n");
  must(
    listening.every((l) => l.startsWith("n127.0.0.1:")),
    listening.join(" "),
  );
  const total = processes().length;
  service("stop", "mariadb");
  return `DbGate tree ${JSON.stringify(measured)}, ${total} processes with the editor still up`;
});

await step("sign-in hand-off, time zone and secrets-wipe", () => {
  sh("xdg-open https://github.com/login/device");
  sh("echo AB12-CD34 | xclip -in -selection clipboard");
  must(sh("xdg-open http://example.invalid; echo $?") === "1", "a plain http address was taken");
  const zone = sh("TZ=Africa/Cairo date +%Z");
  must(zone === "EET" || zone === "EEST", zone);
  const wiped = ok(phone(["secrets-wipe", "no-such-laptop"]));
  return `zone ${zone}, wiped ${JSON.stringify(wiped)}`;
});

await step("stop ends the services and jarvisd", async () => {
  await session.bye();
  runner.kill("SIGTERM");
  const code = await Promise.race([runner.ended, sleep(20_000).then(() => "still running")]);
  must(code === 0, `exit ${code}: ${runner.output.slice(-500)}`);
  const left = processes()
    .map(commandLine)
    .filter((c) => /mysqld|redis|jarvisd|daemon|meili|mailpit/.test(c));
  must(left.length === 0, left.join("; "));
});

await step("run again after a kill, over the stale files", async () => {
  startRunner();
  for (let i = 0; i < 100 && !phone(["pair", "x"]).ok; i++) await sleep(200);
  service("start", "redis");
  // As Android does it: the whole tree at once, nothing tidied.
  const victims = processes().filter((p) => /jarvis|redis/.test(commandLine(p)));
  for (const pid of victims) process.kill(Number(pid), "SIGKILL");
  await runner.ended;
  await sleep(500);
  startRunner();
  let answer;
  for (let i = 0; i < 150; i++) {
    answer = phone(["service", "start", "redis"]);
    if (answer.ok) break;
    await sleep(200);
  }
  ok(answer);
  // The runner answers before jarvisd's bridge listens.
  for (let i = 0; ; i++) {
    try {
      await signIn();
      break;
    } catch (error) {
      if (i === 100) throw error;
      await sleep(200);
    }
  }
  await session.bye();
});

await step("project remove with jarvisd stopped", async () => {
  runner.kill("SIGTERM");
  await runner.ended;
  const removed = ok(phone(["project", "remove", "demo"]));
  must(removed.through === "file" && removed.changed, JSON.stringify(removed));
  return JSON.stringify(ok(phone(["service", "list"])).processes);
});

if (failures) {
  console.log(runner.output.slice(-1500));
  console.log(sh("tail -n 15 /root/.config/jarvis/logs/jarvisd.log | cut -c1-240 || true"));
}
console.log(`${failures} failed`);
runner.kill("SIGKILL");
process.exit(failures ? 1 : 0);
