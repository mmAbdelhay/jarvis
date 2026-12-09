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
4400 malformed frame.

Keepalive: a client that has received nothing for 30 s sends exactly the text `{"t":"ping"}`
(byte for byte: no spaces, no other fields) and the relay answers `{"t":"pong"}`. It is allowed
before and after auth, is not a send (not counted against the 30/min budget), and any other
frame with `t:"ping"` is a malformed frame. On the Worker the runtime answers it itself
(`setWebSocketAutoResponse`), so it never wakes the Durable Object. The Node relay also pings
every 30 s at the WebSocket level and terminates a socket that missed the previous pong. Clients
treat any frame (a pong included) or protocol ping as traffic, and terminate and reconnect a
socket that has been silent for 75 s; with the keepalive answered, a quiet connection stays up.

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
Worker has no such cap (each connection is its own Durable Object);
rely on Cloudflare's own rate limiting there.

## Cloudflare Worker

`src/worker.ts` is the Worker adapter. `pnpm --filter @jarvis/rendezvous bundle` bundles it
(with the core, `verify.ts` and the one `@jarvis/wire` constant it uses) into a single ES module,
`dist/relay-worker.mjs`, which the desktop build ships and Settings → Collaboration uploads to
the person's own Cloudflare account as the Worker `jarvis-relay`
(`packages/desktop/src/core/cloudflare-relay.ts`, REST API v4, no wrangler). The upload binds
`GATEWAY` → `Gateway` and `MAILBOX` → `Mailbox` and applies migration `v1` with
`new_sqlite_classes` (SQLite-backed Durable Objects, so it runs on the free plan). In CI it runs
through fakes (`worker.test.ts`); it has also been smoke-tested once under miniflare/workerd.

The equivalent `wrangler.toml`, for deploying by hand (wrangler is not a repo dependency):

```toml
name = "jarvis-relay"
main = "dist/relay-worker.mjs"
compatibility_date = "2026-08-01"

[[durable_objects.bindings]]
name = "GATEWAY"
class_name = "Gateway"

[[durable_objects.bindings]]
name = "MAILBOX"
class_name = "Mailbox"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["Gateway", "Mailbox"]
```

### Hibernation and the free plan

The Gateway (one Durable Object per connection) uses the WebSocket Hibernation API
(`state.acceptWebSocket`, `webSocketMessage` / `webSocketClose` / `webSocketError`). Between
frames the object is evicted while the runtime keeps the socket open, and it is not billed for
duration. That matters on the Workers Free plan, whose Durable Object allowance is
**100,000 requests/day** and **13,000 GB-s/day** of duration, billed at 128 MB per awake object:
13,000 / 0.125 = 104,000 s, about 29 hours of one awake object a day. A socket held awake would
use up a day's allowance in about one device-day, after which Durable Object calls fail until
00:00 UTC. Asleep, a socket costs nothing for duration.

What a woken Gateway needs is on the socket (`serializeAttachment`, well under the 16 KiB limit):
its own name, the host the client signed, and the mailbox once authenticated. The core is
re-opened in `resume` mode (no new challenge; the count of `limited` replies tolerated before
4029 restarts from zero). The 10 s auth timeout is a `setTimeout`, which keeps the object awake
until it is cleared at `ready`; a socket that somehow wakes without having authenticated is
closed with 4008. Timers cannot run while asleep, so the Worker sends no pings of its own; the
client's `{"t":"ping"}` keepalive is answered by the runtime's auto-response without waking the
object (no duration, per Cloudflare's pricing notes).

Request budget, roughly: a quiet connection no longer reconnects, so it costs its connect
(about four requests: the Worker request, the Gateway upgrade, the Mailbox claim, and the release
when it closes) plus its keepalives. A ping every 30 s is 2,880 a day. If Cloudflare counts
auto-responded messages like other incoming messages (1/20 of a request each; its pricing page
says they incur no duration but does not say whether they count as requests), that is at most
about 144 requests per socket per day, so the 100,000/day allowance carries several hundred
always-connected sockets; signaling traffic and reconnects after network changes come on top.
Duration is spent only while a Gateway is actually handling a connect, a send or a delivery.

A Mailbox object persists one thing, the name of the Gateway holding its live socket, so it can
route after being evicted while idle; its 30 sends/min window is in memory (it restarts on
eviction). Optional secrets `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` (a Cloudflare Realtime TURN
key; the desktop setup creates one named `jarvis-relay`) add TURN credentials (TTL 1 h, from
`generate-ice-servers`) to the `iceServers` in `ready`. Note that any authenticated key receives
them, which is a cost-abuse risk; consider allow-listing keys later.
