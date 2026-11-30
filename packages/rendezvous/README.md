# @jarvis/rendezvous

A tiny stateless relay for Jarvis collab. Two daemons connect to
`wss://<host>/v1/mailbox`, prove they own a mailbox by signing a challenge with
their Ed25519 device key, and exchange signed WebRTC signaling envelopes. The
relay stores nothing and never looks inside an envelope (only `to` and the
64 KiB frame cap).

Protocol: server `{t:"challenge",nonce}`; client `{t:"auth",publicSsh,sig}`
(signature over `"jarvis-rdv-v1\n" + host + "\n" + nonce`, where `host` is the host[:port] of the URL the client dialed. The Node server is configured with `publicHost` / `--public-host` (default: the bound host:port) and refuses upgrades whose Host header is absent or different; the Worker uses its request URL host); server `{t:"ready",mbox,iceServers}`;
then `{t:"send",to,id,env}` (`id` is a client-chosen 22-char base64url string, else close 4400) answered by `{t:"sent",id}` or `{t:"offline",id}`,
or `{t:"limited",id}` when the mailbox is over its send budget (the send was not delivered; the socket stays open),
and incoming `{t:"deliver",env,fromMbox}` (`fromMbox` is the authenticated sender; receivers should check it against `env.from.mbox`). Close codes: 4001 replaced, 4003 bad auth,
4008 auth timeout, 4009 frame too large (1009 when it exceeds the transport limit of 65 KiB + 1 KiB), 4029 rate limit (30 sends/min are
answered `limited`; a socket that keeps sending past 60 `limited` replies is closed with 4029),
4400 malformed frame. The Node relay pings every 30 s and terminates a socket that missed the previous pong; clients
terminate and reconnect a socket that has been silent for 75 s. The Worker sketch sends no server pings, so there a quiet connection is
reconnected by the client every 75 s.

## Self-host (Node)

```
pnpm --filter @jarvis/rendezvous build   # compiles to packages/rendezvous/dist
node packages/rendezvous/dist/node-main.js --host 0.0.0.0 --port 8787 --public-host 192.168.1.20:8787
node packages/rendezvous/dist/node-main.js --ice '[{"urls":"stun:stun.example:3478"}]'
```

Defaults: `--host 127.0.0.1`, `--port 8787`, STUN `stun:stun.cloudflare.com:3478`.
With `--host 0.0.0.0` (or `::`) give `--public-host <your LAN ip>:8787`, the address clients type into
`collab.rendezvousUrl`. `--public-host` defaults to the bound `host:port` (IPv6 hosts bracketed) and is
compared exactly, but case-insensitively, with the client's Host header, which
is also what the client signs. So a server bound to `127.0.0.1:8787` is
reachable as `ws://127.0.0.1:8787/...` but not as `ws://localhost:8787/...`
(use `--host localhost`, or `--public-host localhost:8787`). Behind a TLS
proxy, set `--public-host rdv.example.com` to the host the proxy forwards in
the Host header. Binding to `0.0.0.0` or `::` without `--public-host` prints a
warning and refuses every client until it is set.
Put TLS in front of it for anything beyond a LAN. Then set
`collab.rendezvousUrl: ws://host:8787/v1/mailbox` in `jarvis.yaml`.

The Node relay holds at most 256 sockets that have not yet authenticated (each
lives up to the 10 s auth timeout), and at most 16 from one source address;
past either, a new upgrade is refused with HTTP 503. A socket stops counting as
soon as it is `ready` or closes. Behind a proxy every client shares the proxy's
address, so the per-address cap then applies to all of them together. The
Worker sketch has no such cap (each connection is its own Durable Object);
rely on Cloudflare's own rate limiting there.

## Cloudflare Worker

`src/worker.ts` is type-checked only (not run in CI). Example `wrangler.toml`
(wrangler is not a repo dependency; bundle `src/worker.ts` however you prefer):

```toml
name = "jarvis-rendezvous"
main = "src/worker.ts"
compatibility_date = "2026-01-01"

[[durable_objects.bindings]]
name = "GATEWAY"
class_name = "Gateway"

[[durable_objects.bindings]]
name = "MAILBOX"
class_name = "Mailbox"

[[migrations]]
tag = "v1"
new_classes = ["Gateway", "Mailbox"]
```

Optional secrets `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` add Cloudflare TURN
credentials (TTL 1 h) to the `iceServers` in `ready`. Note that any
authenticated key receives them, which is a cost-abuse risk; consider
allow-listing keys later.
