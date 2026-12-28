# The phone's working day

Tests that copy a working day and do all of it from the phone: two companies at once, several AI
accounts, a colleague, a pull request tracked in chat until it is approved, todos, a call, the
Tracker, the laptop going off and coming back, and the bad moments in between. Every name in them
is invented. None of them run with `pnpm test`.

## In containers

```bash
node packages/desktop/e2e/phone-day/run.mjs            # every scene
node packages/desktop/e2e/phone-day/run.mjs 02 07      # some, by part of the name
```

It type-checks and builds (`--no-build` skips that), lays the built packages over a base image and
runs each scene in its own container with no network, at most three at a time (`--jobs`). It needs
Docker on arm64 and a base image with Node, git, the built Jarvis under `/opt/jarvis` and
`jarvis-phone` (see `packages/phone-image`); name it with `PHONE_DAY_IMAGE`. The exit code is 1
when a check fails; the folder printed at the end has each scene's log and `report.json`.

In a container: the laptop's Jarvis, the phone's own Jarvis (`jarvis-phone`), a colleague's Jarvis
(the same simulated peer idea as [the sim peer](./sim-peer.md)), the repository's rendezvous, a
fake GitHub, bare git remotes, and stand-ins for `claude`, `copilot` and `gh`. The test is the
phone app: it pairs over the bridge and calls the channels the app calls. Where the app has its own
sync code (people, projects, secrets and terminal setup), that code is what runs.

A check that fails there is something the phone's user would meet. A part that cannot run prints
`skip` with the reason. `note` lines are things that work but are awkward.

Not covered: screens, touch, sound and picture, and real Claude, Copilot and GitHub.

## On a phone

```bash
node packages/desktop/e2e/phone-day/device/run.mjs <serial> <app id> \
  --contact <name> --project <project> --project2 <project> --pr-url <url>
```

It presses the app's own buttons over `adb`, finding them by their accessibility labels (English).
The serial and app id are required. Without `--contact`, `--project` and the rest, the parts that
would send a message or run a command are skipped, so use a test contact and throwaway projects:
what they send is real. `--laptop-off` says you have shut the laptop. `--toggle-network` turns
Wi-Fi and data off for 30 seconds (only with a USB cable).

For each scene it saves a screenshot and writes `report.md` with taps, seconds, waits over 2
seconds, and flags: a control with no label, a target under 44 dp, text that may be cut off, a
spinner without words, a main action more than one scroll away. Waits are measured between screen
dumps, so they are good to a second or two. The report and screenshots go to a temporary folder,
or `--out`, never into the repository: they show what is on your phone.

### Smoke test

Before a release, or after a new phone image: is this phone all right?

```bash
node packages/desktop/e2e/phone-day/device/smoke.mjs <serial> <app id> [--project <name>]
```

It opens every main screen, types one line into a terminal of the phone itself and sends it, and has
the phone's Linux start each of its programs once: git, node, Claude, the databases, the editor, the
browser. A program of a pack that is not on the phone is skipped. Choose **This phone** in the app
first, and keep the phone unlocked until it is done.

Its own logic is tested against saved screen dumps:

```bash
node --test packages/desktop/e2e/phone-day/device/device.test.mjs
```

## Nothing private in the repository

```bash
node scripts/check-public.mjs                                    # part of `pnpm lint`
JARVIS_PRIVATE_WORDS=~/private-words.txt node scripts/check-public.mjs
```

It fails on text that looks like a token, on a private key, on a home folder with a user name, and
on any word of your private list (one per line, a file you keep outside the repository; matches
are never printed in full). Mark a deliberate fake in a test with `check-public:allow` on its line
or the line above. `scripts/check-public.allow` lists the fakes that predate the check, by a hash
of the value.
