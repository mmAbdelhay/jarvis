# @jarvis/partyline-host

A thin embeddable wrapper around the core of [partyline](https://github.com/yehia-khalil/partyline) (MIT, Yehia Khalil), pinned at SHA `eef4c24f701c39f3a10e7e56f9f61f0986c8073d` (0.7.0). Partyline has no library entry point, so this mirrors its `src/node/server.ts` without `process.exit`, env reads, the all-interfaces bind or the web assets.

`createPartyline({ dbPath, host: "127.0.0.1", port: 0, origin? })` returns `{ port, addTeam, addMember, removeMember, members, close }`. Teams and 32-byte hex tokens live in memory and are re-read by partyline on every request, so changes apply without a restart.

`pnpm --filter @jarvis/partyline-host bundle` writes `dist/index.mjs` (esbuild, runs under plain Node 24) plus `dist/LICENSE-partyline`. The desktop build runs it, and electron-builder ships both under `resources/partyline-host`.

## Maintenance notes

- `src/types/*.d.ts` are hand-written mirrors of partyline's `src/core` exports (including the 12-method `Rooms` interface). Diff them against the source on every SHA bump.
- The dependency is a GitHub tarball with no integrity hash. The commit SHA in `package.json` is the pin, so a bump is a deliberate review of the new sources.
- Room streams (`/t/<team>/rooms/<id>/ws`) have no auth or Origin check, as upstream: the 128-bit room id is the only capability, and the frames carry notices only.
- `/app` answers 404 (the web page is not shipped). `/mcp` and `/api` answer 401 until some team has a member.
