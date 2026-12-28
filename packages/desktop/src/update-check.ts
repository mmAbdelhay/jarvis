// "Is there a newer Jarvis?" — asked once at launch and once a day while
// the app runs (updater.ts), and from Settings' Check now. The user chose
// automatic checks. It is one GET to GitHub's public releases API: no
// token, nothing about this machine in it.

import { isBetaVersion, isNewer, isOfferable, type ReleaseAsset } from "@jarvis/wire";

export { isBetaVersion, isNewer, type ReleaseAsset } from "@jarvis/wire";

export const RELEASES_API = "https://api.github.com/repos/mmAbdelhay/jarvis/releases/latest";
/** Asked instead when the person takes betas: `latest` never names a pre-release. */
export const RELEASES_LIST_API =
  "https://api.github.com/repos/mmAbdelhay/jarvis/releases?per_page=30";
const RELEASE_PAGES = "https://github.com/mmAbdelhay/jarvis/releases/";

export type UpdateCheck =
  | { kind: "current"; current: string }
  | {
      kind: "newer";
      current: string;
      latest: string;
      url: string;
      notes: string;
      assets: ReleaseAsset[];
    }
  | { kind: "failed"; current: string };

/** Release notes are shown in Settings; a runaway body is cut, not refused. */
const MAX_NOTES = 4000;

/** GitHub's `assets` array → the well-formed entries; anything else → []. */
function parseAssets(raw: unknown): ReleaseAsset[] {
  if (!Array.isArray(raw)) return [];
  const assets: ReleaseAsset[] = [];
  for (const entry of raw as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const { name, browser_download_url: url, size } = entry as Record<string, unknown>;
    if (typeof name !== "string" || typeof url !== "string") continue;
    if (typeof size !== "number" || !Number.isFinite(size) || size < 0) continue;
    assets.push({ name, url, size });
  }
  return assets;
}

/** The newest release on the list that may be offered, or undefined when there is none. */
function newestOf(list: unknown[]): Record<string, unknown> | undefined {
  let newest: Record<string, unknown> | undefined;
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const release = entry as Record<string, unknown>;
    if (!isOfferable(release, true)) continue;
    if (
      newest === undefined ||
      isNewer(release["tag_name"] as string, newest["tag_name"] as string)
    ) {
      newest = release;
    }
  }
  return newest;
}

export async function checkForUpdate(deps: {
  current: string;
  /** Offer betas too. Off unless the person turned it on. */
  betas?: boolean;
  /** Defaults to RELEASES_API; overridden only to test against a local server. */
  api?: string;
  fetch: (
    url: string,
    init: { headers: Record<string, string> },
  ) => Promise<{
    ok: boolean;
    json(): Promise<unknown>;
  }>;
}): Promise<UpdateCheck> {
  const { current, betas = false } = deps;
  try {
    const response = await deps.fetch(deps.api ?? (betas ? RELEASES_LIST_API : RELEASES_API), {
      headers: { accept: "application/vnd.github+json", "user-agent": "jarvis-desktop" },
    });
    if (!response.ok) return { kind: "failed", current };
    const answer = await response.json();
    // A list with nothing to offer means this version stands; an answer that is no list failed.
    if (betas && Array.isArray(answer) && newestOf(answer) === undefined) {
      return { kind: "current", current };
    }
    const body = (betas && Array.isArray(answer) ? newestOf(answer) : answer) as
      | Record<string, unknown>
      | null
      | undefined;
    const tag = body?.["tag_name"];
    const url = body?.["html_url"];
    // Only a release page on github.com is ever offered as a link.
    if (typeof tag !== "string" || typeof url !== "string" || !url.startsWith(RELEASE_PAGES)) {
      return { kind: "failed", current };
    }
    const latest = tag.replace(/^v/, "");
    if (!isNewer(latest, current)) return { kind: "current", current };
    // A beta published by mistake as the latest release is still not for everyone.
    if (!betas && isBetaVersion(latest)) return { kind: "current", current };
    const notes = typeof body?.["body"] === "string" ? body["body"].slice(0, MAX_NOTES) : "";
    return { kind: "newer", current, latest, url, notes, assets: parseAssets(body?.["assets"]) };
  } catch {
    return { kind: "failed", current };
  }
}
