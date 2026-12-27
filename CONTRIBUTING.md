# Contributing

Jarvis is one person's tool that other people can now read. Issues, questions
and pull requests are all welcome; none of them is expected.

## Before you open a pull request

Nobody can push to `master`. Every change arrives as a pull request, and CI has
to be green before it can merge. CI runs exactly four commands, on Linux, macOS
and Windows, and you can run all four yourself:

```bash
pnpm lint        # Biome: formatting and rules, warnings included
pnpm typecheck   # tsc -b across the workspace
pnpm build       # emits dist/ and copies the vendored xterm beside it
pnpm test        # vitest, ~3,500 tests
```

`pnpm lint:fix` applies everything Biome can fix on its own, and `pnpm format`
reformats without touching rules.

Two things a fresh clone needs before `pnpm test` will pass:

- **`pnpm build`** — one test reads the emitted `dist/` and the vendored xterm
  copied beside it, and fails on a tree that was never built.
- **`pnpm bootstrap`** (or `pnpm bootstrap --pty-only`, which skips the 200 MB
  Electron download) — `pty.test.ts` spawns a real pty, so node-pty’s native
  binding has to exist. macOS and Windows get a prebuilt one; on Linux it is
  compiled, which wants `build-essential` and `python3`.

### Nothing private, no secrets

This repository is public, and so is every commit in it. Run this once in a new clone:

```
pnpm hooks       # every push is scanned first, and refused if something is found
```

`pnpm scan` runs the same checks by hand: private data, secrets
([gitleaks](https://github.com/gitleaks/gitleaks)), and known holes in libraries
([trivy](https://trivy.dev)). Install both programs first. To have your own names, clients and
addresses found as well, list them in a file outside the repository and name it with
`git config jarvis.privateWords <file>`. CI runs all of it again, over the whole history.

If a real secret was committed, revoke it first. Removing it from the files is not enough.

A fake one in a test is marked with `check-public:allow` or `gitleaks:allow` on its line. A hole that
cannot reach Jarvis goes in `.trivyignore.yaml` with the reason and an end date.

## Getting it running

**[SETUP.md](SETUP.md)** is the whole path on a new machine. The short version:

```bash
pnpm install
pnpm bootstrap                           # fetches Electron, builds node-pty
pnpm --filter @jarvis/desktop start
```

`pnpm bootstrap` is not optional — see the comment at the top of
`pnpm-workspace.yaml` for what it does and why the install script that would
normally do it is suppressed. You need **Node 24 or newer**: the session store
is built on `node:sqlite`, which Node 22 does not have.

## How the code is written

- **[docs/develop/conventions.md](docs/develop/conventions.md)** is the one to
  read first. Every user-visible string is bilingual, the renderer never
  touches `innerHTML`, dependencies are injected rather than imported, and a
  function whose behaviour differs by OS takes the platform as a parameter
  instead of reading `process.platform`.
- **[docs/develop/architecture.md](docs/develop/architecture.md)** explains the
  packages and how a feature crosses them.
- **[docs/develop/testing.md](docs/develop/testing.md)** says what is tested
  where, what the doubles stand in for, and what tests here cannot see.
- **[docs/develop/adding-a-tab.md](docs/develop/adding-a-tab.md)** covers the
  three shapes a Workspace tab comes in.

Comments say why, not what. A comment that restates the line below it will be
asked about in review.

## Commits

Conventional Commits, lowercase, with the scope where there is an obvious one:

```
fix(voice): give piper its text on stdin — there is no input-file flag
feat(terminal): install bash integration and read bash history
docs: cover Linux everywhere the guides assumed macOS
```

The subject says what changed. The body says why it needed to, and what else
was considered — that is the part worth writing.

## Tests

New behaviour comes with a test. The suite is fast and runs entirely offline;
nothing in it spawns a real agent, opens a real pty, or reaches the network. If
what you are changing seems untestable, say so in the pull request — that is
usually a seam that wants injecting rather than a thing that cannot be tested.

## Releasing

A release is a tag, a GitHub release, and the files people download from it.
Build the downloads with `pnpm --filter @jarvis/desktop package:mac` and
`package:linux` (and `package:win` for the Windows `.zip`; all land in
`packages/desktop/release/`) and the phone's `.apk`, then write their
checksums:

```bash
node scripts/release-sums.mjs --out SHA256SUMS \
  packages/desktop/release/Jarvis-<version>-arm64.dmg \
  packages/desktop/release/Jarvis-<version>.AppImage \
  packages/desktop/release/Jarvis-<version>-win-x64.zip \
  jarvis-mobile-<version>.apk
```

Build the phone APK with `eas build --local --profile preview` from
`apps/mobile`, using the same EAS signing credentials as previous releases so
Android can install it over the existing app. The phone version follows
`packages/desktop/package.json`; its Android `versionCode`
(`major * 10000 + minor * 100 + patch`) must increase with every release.
Minor and patch must each be at most 99 to avoid versionCode collisions.
Bump `packages/desktop/package.json` first, then build the APK: an APK built
before the bump reports the old version, and the phone keeps offering the
update after installing it.

A beta is versioned `<version>-beta.<n>` and tagged `v<version>-beta.<n>`. Add
its `versionCode` to `PRERELEASE_VERSION_CODES` in `apps/mobile/app.config.ts`,
and publish it as a GitHub **pre-release**, never as the latest release. Only
people who turned on **Get beta versions** are offered it.

Upload `SHA256SUMS` with the release, beside the files it lists — and list
every file the release uploads, so each one can be checked. The desktop
app's **Install update** downloads it and refuses to install anything whose
SHA-256 it cannot find there, so **a release without `SHA256SUMS` cannot be
installed automatically** — people would have to download it by hand. Every
file listed must be uploaded under exactly the name the line gives.

## Reporting a bug

Open an issue. What helps most: your OS and `node --version`, what you expected,
what happened, and anything the terminal printed. If it involves an agent, name
which one — Jarvis drives several and they behave differently.

For anything security-related, please read [SECURITY.md](SECURITY.md) instead of
opening a public issue.
