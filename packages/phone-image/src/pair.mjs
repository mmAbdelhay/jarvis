// Opens pairing for the app on this same phone and approves it, with nobody to press "Approve".
// Only one request, and only under the exact name asked for: the link is the secret, and the name
// is the second check that the request is the one this call was made for.

export const PAIR_LIMIT_MS = 150_000;
const POLL_MS = 500;
/** The control socket answers before the bridge listens, so pairing is retried for this long. */
export const OPEN_LIMIT_MS = 30_000;

/**
 * Resolves with the link once pairing is open; `done` then resolves with how it ended:
 * "approved", "wrong-device" (declined, which closes the window) or "closed".
 */
export async function openPairing(client, deviceName, deps) {
  const openBy = deps.now() + OPEN_LIMIT_MS;
  let opened = await client.invoke("remote:pair", []);
  while (!opened.ok && deps.now() < openBy) {
    await deps.sleep(POLL_MS);
    opened = await client.invoke("remote:pair", []);
  }
  if (!opened.ok) throw Object.assign(new Error(opened.text), { code: "pairing-unavailable" });
  const { pairing } = await client.invoke("remote:status", []);
  if (pairing.kind !== "open") {
    throw Object.assign(new Error("Pairing closed at once"), { code: "pairing-unavailable" });
  }
  const watch = async () => {
    const deadline = deps.now() + PAIR_LIMIT_MS;
    while (deps.now() < deadline) {
      await deps.sleep(POLL_MS);
      const status = (await client.invoke("remote:status", [])).pairing;
      if (status.kind === "closed") return "closed";
      if (status.kind === "confirming") {
        const approve = status.deviceName === deviceName;
        const reached = await client.invoke("remote:decidePair", [status.requestId, approve]);
        if (reached !== true) return "closed";
        return approve ? "approved" : "wrong-device";
      }
    }
    await client.invoke("remote:cancelPair", []);
    return "closed";
  };
  return {
    link: pairing.uri,
    expiresAt: pairing.expiresAt,
    done: watch().finally(() => client.close()),
  };
}
