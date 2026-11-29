/** A Jarvis project as the collaboration UI sees it. `key` is absent when the
 *  project has no usable git remote, so rooms are unavailable for it. */
export type CollabProject = { name: string; key?: string };

const SCP_LIKE = /^[^/@\s]+@([^:/\s]+):(?!\/)(.+)$/;

function normalize(host: string, path: string): string | undefined {
  const segments = path
    .replace(/\.git\/*$/i, "")
    .split("/")
    .filter((s) => s !== "");
  if (host === "" || segments.length < 2) return undefined;
  return `${host.toLowerCase()}/${segments.join("/")}`;
}

/**
 * The room/role identity of a project: its origin remote as
 * `host/owner/repo` — lowercase host, no scheme, port, credentials or `.git`.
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
  if (!["http:", "https:", "ssh:", "git:"].includes(parsed.protocol)) return undefined;
  return normalize(parsed.hostname, decodeURIComponent(parsed.pathname));
}
