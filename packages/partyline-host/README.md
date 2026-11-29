# @jarvis/partyline-host

A thin embeddable wrapper around the core of [partyline](https://github.com/yehia-khalil/partyline) (MIT, Yehia Khalil), pinned at SHA `eef4c24f701c39f3a10e7e56f9f61f0986c8073d` (0.7.0). Partyline has no library entry point, so this mirrors its `src/node/server.ts` without `process.exit`, env reads, the all-interfaces bind or the web assets.

`createPartyline({ dbPath, host: "127.0.0.1", port: 0, origin? })` returns `{ port, addTeam, addMember, removeMember, members, close }`. Teams and 32-byte hex tokens live in memory and are re-read by partyline on every request, so changes apply without a restart.

`pnpm --filter @jarvis/partyline-host bundle` writes `dist/index.mjs` (esbuild, runs under plain Node 24) plus `dist/LICENSE-partyline`. The desktop build runs it, and electron-builder ships both under `resources/partyline-host`.
