# The sim peer

A virtual colleague for trying the chat features by hand when no real second
person is around. It is test tooling: it signs in against a **fake GitHub**
(a local server that accepts the two logins it lists), so it must never point
at a real account and is not part of any release.

The sim world is one background process holding:

- a fake GitHub on `127.0.0.1:7792` with two users, `you` ("You Tester") and
  `sim-gaber` ("Sim Gaber", with a generated avatar the fake serves);
- a rendezvous on `127.0.0.1:7791`;
- Gaber's own daemon, run headless;
- a control API on `127.0.0.1:7790` that the `sim` command calls.

Everything lives under `~/.jarvis-sim`: `you/` is the HOME of the desktop you
drive, `gaber/` is Gaber's, and `state.json` holds the ports and pids. The homes
persist, so a restart keeps the data; `--fresh` wipes them.

## Commands

The sim needs a built tree (`pnpm build`, or `pnpm --filter @jarvis/desktop package:mac`, which builds first). It reads the packaged app's own build stamp for the `you` daemon, so a later `pnpm build` does not break the handshake.

Then:

| Command | What it does |
|---|---|
| `pnpm sim start [--fresh] [--no-auto]` | start the world |
| `pnpm sim desktop` | launch the packaged `release/mac-arm64/Jarvis.app` against `~/.jarvis-sim/you` (debug port 9312, log `you/jarvis.log`) |
| `pnpm sim connect` | sign `you` in, make you and Gaber contacts, and print a `jarvis://pair` link for a phone |
| `pnpm sim pair` / `approve-pair` | print a fresh pairing link / approve the phone's request |
| `pnpm sim status`, `pnpm sim stop` | report / stop everything the sim started, desktop included |

Gaber, toward `you`:

| Command | |
|---|---|
| `say <text>`, `reply <text> [--root id]` | a message, or a reply in the latest thread |
| `typing [--thread]`, `burst <n>`, `mention` | typing for about 5 s, n messages a second apart, an `@you` message |
| `pr open <url>`, `pr request-changes\|fixed\|approve\|merged` | a PR thread tracked from his side, and a marker in the latest PR thread |
| `call-miss`, `file <MB>`, `image` | ring for 8 s then hang up (the desktop shows its incoming-call toast about 1.5 s in; the phone rings only through its native notification, so turn Notifications on in the phone's Settings first), send a generated file or PNG |
| `task share "<title>" [--assign you\|gaber] [--owner gaber\|you] [--subs n]` | make a point on Gaber's side (with n sub-tasks) in his "Sim tasks" list and share it into the chat. `--owner you` hands ownership to you and needs `--assign you` (the default then) |
| `task status todo\|doing\|blocked\|done`, `task sub <n> done` | change the newest active shared task, or tick its nth sub-task. `done` is a loud event for the owner |
| `task assign you\|gaber\|none`, `task owner you\|gaber`, `task unshare` | assign it, hand over ownership, stop sharing (owner only; a refusal is printed) |
| `task flood <n>` | n quiet notes edits, 1.2 s apart: the chat should show quiet lines and no unread count |
| `fixroom join` | Gaber joins the newest fix room that offers him a place (open one from a PR thread with him as a member first) |
| `fixroom file <n>` | as the reviewer, file n findings (tasks) in the room |
| `fixroom status <task> claimed\|done\|confirmed\|open` | take that step on a task as Gaber: claim, done (he must hold it), confirm (he must have filed it), release |
| `fixroom block <task> "<reason>"` | files the reason as a task and makes the task wait for it, so the room marks it blocked ("needs a human"). Works only on a task Gaber filed or holds, and until it is done |
| `edit-last <text>`, `react <emoji>` | edit his last message, react to yours |
| `auto on\|off` | auto-reply ("got it: ...", in the thread when you replied in one) after 2 s, except to task lines; on by default |
| `rpc <channel> [json]` | a raw call to the `you` daemon, for scripting checks |

A person has no channel to file room tasks, so `fixroom` gives Gaber a stored
fix session in his `collab.db` (as the e2e does) and speaks to the room through
his member proxy. His daemon needs an agent config dir for that: the world adds
one (`gaber/agent-cfg`) to his config when it starts, so restart a world that was
started before (`pnpm sim stop`, `pnpm sim start`). Test tooling only.

`pnpm -s sim pair` (silent) prints only the link, ready for
`adb shell am start -d '<link>'`.

`connect` sets the phone bridge's owner password to `jarvis-sim-owner-1` (the bridge will not pair
without one) and prints it with the link. The link lasts 2 minutes; `pair` makes a new one, and
`approve-pair` approves the phone's request once it asks (otherwise approve it in the desktop's dialog).

The `you` daemon keeps real ICE candidates so a phone on the same Wi-Fi can join
calls; Gaber's daemon stays loopback-only, which still connects to it on the same
machine.
