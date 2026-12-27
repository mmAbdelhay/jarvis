// A page or a text a program in This phone's Linux asked for (core: phone-open.ts). Read field by
// field, and the site named is the one that will really be opened.

export type OpenRequest =
  | { kind: "link"; url: string; host: string }
  | { kind: "text"; text: string };

const MAX_CHARS = 4096;
// Only letters, digits, dots and hyphens in the host: no user name before an "@", no lookalikes.
const HTTPS = /^https:\/\/([A-Za-z0-9.-]+)(?::\d{1,5})?(?:[/?#][^\s]*)?$/;

export function readOpenRequest(payload: unknown): OpenRequest | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const { kind, value } = payload as Record<string, unknown>;
  if (typeof value !== "string" || value === "" || value.length > MAX_CHARS) return undefined;
  if (kind === "text") return { kind, text: value };
  if (kind !== "link") return undefined;
  const host = HTTPS.exec(value)?.[1];
  return host === undefined ? undefined : { kind, url: value, host: host.toLowerCase() };
}
