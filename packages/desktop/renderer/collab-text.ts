// Small text helpers shared by the People, Inbox, Room and Editor-strip views. Everything that
// reaches the screen from another person goes through cleanText first.

const DROP_PATTERN = /[\u{061C}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matches control code points to strip them.
const CONTROL_PATTERN = /[\x00-\x08\x0B-\x1F\x7F-\x9F]/g;

/** Display-safe text: bidi/invisible marks and control characters (bar newline/tab) dropped. */
export function cleanText(raw: string, max = Number.POSITIVE_INFINITY): string {
  const cleaned = raw.replace(DROP_PATTERN, "").replace(CONTROL_PATTERN, "");
  return Number.isFinite(max) ? [...cleaned].slice(0, max).join("") : cleaned;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Everyone in a joined session but this laptop: the owner first, then the other participants. */
export function alsoHere(j: {
  owner: string;
  me?: string;
  peers: readonly { login: string }[];
}): string[] {
  const me = j.me?.toLowerCase();
  const seen = new Set<string>();
  const out: string[] = [];
  for (const login of [j.owner, ...j.peers.map((p) => p.login)]) {
    const key = login.toLowerCase();
    if (key === me || seen.has(key)) continue;
    seen.add(key);
    out.push(login);
  }
  return out;
}
export const REASONS: Record<string, string> = {
  "no-role": "They no longer have a role that allows this.",
  "not-pending": "This card was already handled.",
  "unknown-session": "That session is gone.",
  "start-failed": "Couldn't start an agent for this project.",
  "does-not-apply": "The diff does not apply to your working tree.",
  "not-a-repo": "The project folder is not the root of a git repository.",
  symlink: "The diff writes through a symbolic link.",
  path: "The diff has a path outside the project.",
  "git-dir": "The diff touches .git.",
  binary: "Binary patches are not accepted.",
  mode: "The diff changes a file mode that is not allowed.",
  malformed: "That is not a unified diff with a diff --git header for every file.",
  invisible: "The diff adds invisible or direction-changing characters.",
  "not-claude": "Messages only go to a Claude Code agent; this project's agent is not one.",
  "too-large": "The diff is too large.",
  offline: "They are not reachable right now.",
  "not-a-contact": "Not one of your contacts.",
  "already-sharing": "You already share something with them.",
  "no-project": "That terminal or session is not in a project with a git origin.",
  empty: "The reply is empty.",
  stale: "The reply changed since you reviewed it. Review it again before sending.",
  "no-change": "There is nothing newer from the agent.",
  "confirm-sensitive": "This diff touches files that can run code. Confirm to apply it.",
  "sensitive-desktop-only":
    "A diff touching files that can run code is applied only on the desktop.",
};
