/** The last 4 hex characters of the pairing link's `fp` (fingerprint)
 *  query parameter — the same value, computed the same way
 *  (`fingerprint.slice(-4)`), as the phone's own `fingerprintTail`
 *  (apps/mobile/src/lib/pair-flow.ts). Parsed from the link text with
 *  the browser's own `URLSearchParams` rather than `@jarvis/wire`'s
 *  `parsePairingUri`: the renderer may only ever `import type` from a
 *  workspace package (no-value-imports.test.ts) since it runs in a
 *  browser context that lacks the Node built-ins those packages use, so
 *  a value import of the real parser is not an option here — and the
 *  fingerprint is already in the same `status.pairing.uri` the link text
 *  and the QR both come from, so no new field or channel is needed
 *  either. Returns undefined for a URI that doesn't carry a well-formed
 *  `fp` param — the caller then shows nothing rather than a stray tail. */
export function fingerprintTailFromUri(uri: string): string | undefined {
  const queryIndex = uri.indexOf("?");
  if (queryIndex === -1) return undefined;
  const fingerprint = new URLSearchParams(uri.slice(queryIndex + 1)).get("fp");
  if (fingerprint === null || fingerprint.length < 4) return undefined;
  return fingerprint.slice(-4);
}
