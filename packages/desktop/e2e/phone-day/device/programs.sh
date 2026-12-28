#!/bin/bash
# Starts each program of the phone's Linux once and says how it went. Run by smoke.mjs in a terminal
# of the phone itself; works in a new folder under /tmp and leaves nothing behind.
to=$1
W=$(mktemp -d /tmp/smoke.XXXX) && cd "${W:?}" || exit 1
out=$W/out
: >"$out"
say() { echo "$1" | tee -a "$out"; }
# t <name> <command…>: PASS with the last line it printed, or FAIL with the last three.
t() {
  local name=$1 since code text
  shift
  since=$(date +%s)
  text=$(timeout "${T:-60}" bash -c "$*" 2>&1 </dev/null)
  code=$?
  if [ $code = 0 ]; then
    say "PASS $name ($(($(date +%s) - since))s): $(printf '%s' "$text" | tail -n 1 | cut -c1-90)"
  else
    say "FAIL $name exit=$code: $(printf '%s' "$text" | tail -n 3 | tr '\n' ' ' | cut -c1-300)"
  fi
}
# A program of a pack the person did not choose is not a failure.
has() { command -v "$1" >/dev/null || { say "SKIP $1: not on this phone"; return 1; }; }

t jarvis 'grep -m1 "\"version\"" /opt/jarvis/package.json'
t git 'git init -q r && cd r && echo a>a && git add a && git -c user.name=x -c user.email=x@example.invalid commit -qm a && git log --oneline | grep -q " a" && git --version'
t node 'node -e "console.log(process.version)"'
t python 'python3 -c "import sys,ssl,sqlite3;print(sys.version.split()[0])"'
for p in claude copilot codex gh pnpm composer; do has $p && t $p "$p --version 2>/dev/null | grep -m1 ."; done
has php && t php 'php -r "echo PHP_VERSION;"'
printf 'package main\nimport "fmt"\nfunc main(){fmt.Println("go-ok")}\n' >main.go
has go && T=150 t go "cd $W && go run main.go | grep go-ok"
has code-server && t editor 'code-server --version | grep -m1 .'

# Only what was not running is started, and only that is stopped again.
running=$(jarvis-phone service list 2>/dev/null | tail -n 1)
for s in mysql mariadb postgres redis meilisearch mailpit; do
  was=$(printf '%s' "$running" | node -e '
    const line = require("fs").readFileSync(0, "utf8");
    try { const all = JSON.parse(line).services ?? []; const one = all.find((s) => s.name === process.argv[1]);
      console.log(one?.running ? "on" : "off"); } catch { console.log("off"); }' "$s")
  since=$(date +%s)
  answer=$(timeout 90 jarvis-phone service start $s 2>&1 | tail -n 1)
  case $answer in
    *'"ok":true'*) say "PASS service-$s ($(($(date +%s) - since))s): started" ;;
    *not-installed*) say "SKIP service-$s: not on this phone"; continue ;;
    *) say "FAIL service-$s: $(printf '%s' "$answer" | cut -c1-300)"; continue ;;
  esac
  [ $s = mysql ] && t mysql-query 'mysql -N -e "select 40+2" | grep 42'
  [ $s = redis ] && t redis-query 'redis-cli ping | grep PONG'
  [ "$was" = on ] || jarvis-phone service stop $s >/dev/null 2>&1
done

if has jarvis-browser; then
  # The browser takes a script inside a project.
  P=$(find /root/projects -mindepth 1 -maxdepth 1 -type d 2>/dev/null | head -n 1)
  if [ -n "$P" ]; then
    F=jarvis-smoke-$$.js
    cat >"${P:?}/${F:?}" <<'J'
const { chromium } = require("playwright-core");
(async () => {
  const options = JSON.parse(process.env.JARVIS_BROWSER_OPTIONS);
  const context = await chromium.launchPersistentContext(process.env.JARVIS_BROWSER_PROFILE, options);
  const page = await context.newPage();
  await page.setContent("<input id=i><button onclick='document.title=i.value'>x</button>");
  await page.fill("#i", "typed");
  await page.click("button");
  console.log("BROWSER-OK", await page.title());
  await context.close();
})().catch((error) => { console.error(error.message); process.exit(1); });
J
    T=100 t browser "cd '$P' && jarvis-browser run $F | grep 'BROWSER-OK typed'"
    rm -f "${P:?}/${F:?}"
  else
    say "SKIP browser: no project on this phone"
  fi
fi
t internet 'curl -sS -o /dev/null -w "%{http_code}" https://github.com | grep 200'
curl -s --data-binary @"$out" "$to" >/dev/null
cd /tmp && rm -r "${W:?}"
