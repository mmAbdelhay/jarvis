/** A Jarvis project as the collaboration UI sees it. `key` is absent when the
 *  project has no usable git remote, so rooms are unavailable for it. */
export type CollabProject = { name: string; key?: string };

const SCP_LIKE = /^(?:[^/@\s]+@)?([^:/\s]+):(?!\/)(.+)$/;
const SEGMENT = /^[A-Za-z0-9._-]+$/;
const SCHEMES = ["http:", "https:", "ssh:", "git:", "git+ssh:", "ssh+git:"];

function normalize(host: string, path: string): string | undefined {
  const segments = path
    .replace(/\.git\/*$/i, "")
    .split("/")
    .filter((s) => s !== "");
  const bare = host.replace(/\.$/, "");
  if (bare === "" || segments.length < 2) return undefined;
  if (segments.some((s) => s === "." || s === ".." || !SEGMENT.test(s))) return undefined;
  return `${bare}/${segments.join("/")}`.toLowerCase();
}

/**
 * The room/role identity of a project: its origin remote as
 * `host/owner/repo` — lowercase, no scheme, port, credentials or `.git`.
 */
export function projectKeyFromRemote(url: string): string | undefined {
  const trimmed = url.trim();
  if (trimmed === "") return undefined;
  const scp = SCP_LIKE.exec(trimmed);
  if (scp !== null && !trimmed.includes("://")) return normalize(scp[1] ?? "", scp[2] ?? "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (!SCHEMES.includes(parsed.protocol)) return undefined;
  return normalize(parsed.hostname, parsed.pathname);
}
