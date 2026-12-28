// "Build your phone": what a person's work needs on the phone, and where each part comes from.

/** The release's ready-made packs. */
export const PHONE_PACKS = ["php", "go", "browser", "editor", "copilot", "codex"] as const;
export type PhonePack = (typeof PHONE_PACKS)[number];

/** The only places an own part may come from. */
export type PackageSource = "apt" | "npm" | "pypi";
export type OwnPackage = { from: PackageSource; name: string };

/** Who asks for a part, and the program, module or file that says so. `reason` is set only when
 *  the account's own AI suggested it. */
export type PartUse = { sign: string; reason?: string } & (
  | { by: "skill" | "tool"; account: string; name: string }
  | { by: "hook" | "account"; account: string }
  | { by: "project"; project: string }
);

export type PhonePart = { id: string; uses: PartUse[] } & (
  | { kind: "ready"; pack: PhonePack }
  | { kind: "own"; package: OwnPackage }
  /** The phone has another way; the guide names it. */
  | { kind: "replaced" }
  | { kind: "impossible"; why: "mac" | "production" }
);

const NAMES: Record<PackageSource, RegExp> = {
  // A trailing "-" tells apt-get to remove; an archive name tells npm to read a file.
  apt: /^[a-z0-9][a-z0-9+.-]{1,80}(?<!-)$/,
  npm: /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]{0,80}(?<!\.tgz|\.tar|\.tar\.gz)$/,
  pypi: /^[A-Za-z0-9]([A-Za-z0-9._-]{0,80}[A-Za-z0-9])?$/,
};

/** A plain package name: never a link, a path, a version range or an option. */
export function isOwnPackage(value: unknown): value is OwnPackage {
  if (typeof value !== "object" || value === null) return false;
  const { from, name } = value as Record<string, unknown>;
  return (
    typeof from === "string" &&
    Object.hasOwn(NAMES, from) &&
    typeof name === "string" &&
    NAMES[from as PackageSource].test(name)
  );
}

/** One line of a phone guide. `id` is what it is about; `edited` lines are the person's own. */
export type GuideLine = { id: string; skill?: string; text: string; edited?: true };
export type PhoneGuide = { lines: GuideLine[] };

/** What goes to the phone: it travels with "Terminal setup" as one file. */
export type PartsList = { packs: PhonePack[]; own: OwnPackage[] };

/** The laptop's saved choices. `parts` is what was found when they were made. */
export type PartsChoices = {
  accounts: string[];
  projects: string[];
  parts: PhonePart[];
  ticked: string[];
  guides: Record<string, PhoneGuide>;
};

export type GuideChange = { id: string; skill?: string; from?: string; to?: string };

export type PartsView = {
  accounts: { id: string; cli: "claude" | "codex" | "copilot" }[];
  /** `held` false: Live only, so it is not looked at. */
  projects: { name: string; held: boolean }[];
  saved: PartsChoices | null;
};

/** What a look at the work found, beside what was saved before. */
export type PartsFound = {
  parts: PhonePart[];
  /** Ids that were not there last time; all of them the first time. */
  fresh: string[];
  guides: Record<string, { guide: PhoneGuide; changes: GuideChange[] }>;
};

/** `unsupported`: its CLI cannot be asked without tools. */
export type PartsAskState = "ok" | "empty" | "failed" | "timeout" | "cancelled" | "unsupported";
/** What the ticked accounts' own AI added, and how each of them did. */
export type PartsAsked = { parts: PhonePart[]; accounts: { id: string; state: PartsAskState }[] };

/** One line of the talk with the assistant that puts an image together. */
export type PhoneTalkLine = { me: boolean; text: string };
export type PhoneTalkAnswer = { say: string; chips: string[]; add: PhonePart[]; remove: string[] };
/** `secret`: something typed looks like a password, so it was not passed on. */
export type PhoneTalked = PhoneTalkAnswer | { failed: "account" | "secret" | "no-answer" };

export type OwnPartState = "waiting" | "installing" | "installed" | "failed";
export type PartsState = {
  list: PartsList;
  /** Names this exact list; `parts:accept` says it back. */
  key: string;
  accepted: boolean;
  own: { package: OwnPackage; state: OwnPartState }[];
};
