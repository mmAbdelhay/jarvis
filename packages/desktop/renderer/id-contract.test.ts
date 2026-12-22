import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Guards the contract between app.ts's/changes.ts's `$(id)` lookups and
// index.html's markup. $() throws `Missing element #x` for any id not
// present in the DOM — at module top level in app.ts (blanking the entire
// dashboard on load) or inside openChanges/showView in changes.ts (breaking
// the Changes route Tasks 13-15 build on). A typo here is invisible to tsc
// (ids are plain strings) and only surfaces at runtime, so this test derives
// the id list directly from both modules' source rather than hand-copying
// it, so it can't silently drift out of sync.

const appSource = readFileSync(fileURLToPath(new URL("./app.ts", import.meta.url)), "utf8");
const changesSource = readFileSync(fileURLToPath(new URL("./changes.ts", import.meta.url)), "utf8");
// session-view.ts's own `$` returns null instead of throwing, so a typo
// there fails *silently* — a pane that simply never fills in — which is
// harder to notice than the thrown "Missing element #x", not easier. Same
// contract, same check.
const sessionViewSource = readFileSync(
  fileURLToPath(new URL("./session-view.ts", import.meta.url)),
  "utf8",
);
// workspace.ts's $() throws, same contract as app.ts/changes.ts.
const workspaceSource = readFileSync(
  fileURLToPath(new URL("./workspace.ts", import.meta.url)),
  "utf8",
);
const settingsSource = readFileSync(
  fileURLToPath(new URL("./settings.ts", import.meta.url)),
  "utf8",
);
// remote-status.ts's `$()` throws, same contract as app.ts/changes.ts.
const remoteStatusSource = readFileSync(
  fileURLToPath(new URL("./remote-status.ts", import.meta.url)),
  "utf8",
);
// daemon-settings.ts's `$()` throws, same contract as app.ts/changes.ts.
const daemonSettingsSource = readFileSync(
  fileURLToPath(new URL("./daemon-settings.ts", import.meta.url)),
  "utf8",
);
// reviews-view.ts's `$()` throws, same contract as app.ts/changes.ts.
const reviewsViewSource = readFileSync(
  fileURLToPath(new URL("./reviews-view.ts", import.meta.url)),
  "utf8",
);
// settings-tracker.ts looks its host up by id (renderTracker in settings.ts) and builds the rest;
// any `$()` it ever gains is held to the same contract.
const settingsTrackerSource = readFileSync(
  fileURLToPath(new URL("./settings-tracker.ts", import.meta.url)),
  "utf8",
);
// tracker-view.ts's `$()` throws, same contract as app.ts/changes.ts.
const trackerViewSource = readFileSync(
  fileURLToPath(new URL("./tracker-view.ts", import.meta.url)),
  "utf8",
);
const htmlSource = readFileSync(fileURLToPath(new URL("./index.html", import.meta.url)), "utf8");

function idsPassedTo$(source: string): string[] {
  const ids: string[] = [];
  const pattern = /\$\(\s*"([^"]+)"\s*\)/g;
  for (const match of source.matchAll(pattern)) {
    const id = match[1];
    if (id !== undefined) ids.push(id);
  }
  return ids;
}

describe("$() id contract", () => {
  const ids = [
    ...idsPassedTo$(appSource),
    ...idsPassedTo$(changesSource),
    ...idsPassedTo$(sessionViewSource),
    ...idsPassedTo$(workspaceSource),
    ...idsPassedTo$(settingsSource),
    ...idsPassedTo$(remoteStatusSource),
    ...idsPassedTo$(daemonSettingsSource),
    ...idsPassedTo$(reviewsViewSource),
    ...idsPassedTo$(settingsTrackerSource),
    ...idsPassedTo$(trackerViewSource),
  ];

  it("finds at least one $() call across the renderer modules (sanity check the extraction itself works)", () => {
    expect(ids.length).toBeGreaterThan(0);
  });

  it.each(Array.from(new Set(ids)))('index.html has an element with id="%s"', (id) => {
    expect(htmlSource).toMatch(new RegExp(`id="${id}"`));
  });
});

describe("index.html ids", () => {
  // UI-4: the people chat once reused the Chat config section's id, so getElementById mounted
  // it over that section and left its own card empty.
  it("are unique", () => {
    const ids = [...htmlSource.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
    expect(dupes).toEqual([]);
  });

  it("give every settings nav link its own section and its own label", () => {
    const links = [
      ...htmlSource.matchAll(/class="settings-nav-link[^"]*" href="#([^"]+)">([^<]+)</g),
    ];
    const targets = links.map((m) => m[1]);
    const labels = links.map((m) => m[2]);
    expect(new Set(targets).size).toBe(targets.length);
    expect(new Set(labels).size).toBe(labels.length);
    for (const target of targets) expect(htmlSource).toContain(`id="${target}"`);
  });
});

describe("collab-topbar.ts id contract", () => {
  // Its lookups are optional-chained, so a typo would fail silently (a control that never fills).
  const source = readFileSync(
    fileURLToPath(new URL("./collab-topbar.ts", import.meta.url)),
    "utf8",
  );
  const ids = [...source.matchAll(/getElementById\("([^"]+)"\)/g)].map((m) => m[1] ?? "");

  it("looks up at least one id", () => {
    expect(ids.length).toBeGreaterThan(0);
  });

  it.each(ids)('index.html has an element with id="%s"', (id) => {
    expect(htmlSource).toContain(`id="${id}"`);
  });
});

describe("Settings after the collab redesign", () => {
  const removed = ["coedit", "work", "calls", "people-chat", "rooms"];

  it("has no nav link or section for the panels that moved to People and Workspace", () => {
    for (const name of removed) {
      expect(htmlSource).not.toContain(`settings-nav-${name}"`);
      expect(htmlSource).not.toContain(`settings-section-${name}"`);
    }
  });

  it("keeps the Collaboration link and section", () => {
    expect(htmlSource).toContain('id="settings-nav-collab"');
    expect(htmlSource).toContain('id="settings-section-collab"');
  });

  it("no source refers to a removed section id", () => {
    const dir = fileURLToPath(new URL(".", import.meta.url));
    const pattern = new RegExp(`settings-(nav|section)-(${removed.join("|")})\\b`);
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith(".ts") && f !== "id-contract.test.ts")
      .filter((f) => pattern.test(readFileSync(`${dir}${f}`, "utf8")));
    expect(offenders).toEqual([]);
  });
});
