// "Secrets on phone" (`secrets:*`): what the laptop lets a paired phone's own core hold, chosen
// only on the laptop. The two cores cannot reach each other: the phone app reads an item from
// the laptop (`secrets:manifest`, `secrets:read`) and puts it into This phone (`secrets:put`).
// Values travel only in `secrets:read`'s answer and `secrets:put`'s argument, over the bridge.

/** A project file, or a sign-in file, at most this big. */
export const MAX_SECRET_BYTES = 1_048_576;
/** A file of "Terminal setup". In base64 it stays under MAX_PARTED_CHARS. */
export const MAX_SETUP_FILE_BYTES = 8_388_608;

/** "setup" is "Terminal setup": `target` is a path under the phone's home (phone-setup-paths.ts). */
export type SecretKind = "file" | "github" | "npm" | "composer" | "env" | "setup";

/** What can be chosen of one account's config folder. */
export const SETUP_PARTS = [
  "instructions",
  "settings",
  "skills",
  "commands",
  "agents",
  "keybindings",
  "plugins",
  "tools",
  "memories",
] as const;
export type SetupPart = (typeof SETUP_PARTS)[number];

export type SetupCli = "claude" | "codex" | "copilot";

/** Laptop choices for "Terminal setup". Names only. */
export type SetupChoices = {
  on: boolean;
  agents: string[];
  shell: string[];
  folders: Record<string, SetupPart[]>;
  git: boolean;
};

export type SetupShellKind = "alias" | "function" | "export";

export type SetupDesktopView = SetupChoices & {
  available: {
    agents: { id: string; cli: SetupCli; command: string; folder: string }[];
    shell: {
      name: string;
      kind: SetupShellKind;
      /** Why it cannot run on the phone; "secret" ones are never sent. */
      problem?: "mac" | "zsh" | "secret" | "too-large";
    }[];
    folders: { id: string; cli: SetupCli; folder: string; parts: SetupPart[] }[];
    git: boolean;
  };
  /** Left out of what is chosen, by name only. */
  skipped: { name: string; why: SetupSkipReason }[];
  /** Hooks that run only where their program exists, by name only. */
  hooks: { name: string; why: "guarded" | "removed" }[];
};

export type SetupSkipReason =
  | "secret"
  | "too-large"
  | "outside"
  | "not-text"
  | "over-cap"
  | "program";

/** One account on the phone's own core ("Accounts"). `signedIn` null: the CLI cannot say. */
export type PhoneAccount = {
  id: string;
  cli: SetupCli;
  installed: boolean;
  signedIn: boolean | null;
  /** Typed into a terminal by one tap. */
  signInCommand: string;
  /** Installs the account's plugins from their marketplaces. */
  pluginsCommand?: string;
  /** The phone installs them by itself; the command is for trying again. */
  plugins?: "waiting" | "installing" | "installed" | "failed";
};

export type SecretRef = {
  /** Stable for the same thing: "file/<project>/<path>", "github/<login>", "env/<NAME>"… */
  id: string;
  kind: SecretKind;
  /** The path inside the project, the GitHub login or the variable name. */
  target: string;
  project?: string;
};

export type SecretItem = SecretRef & { sha256: string; size: number };

export type SecretsManifest = {
  items: SecretItem[];
  /** Still chosen but not sendable now: what the phone already holds of them stays. */
  unavailable: string[];
  /** Chosen GitHub accounts whose sign-in renews itself (or cannot be told): never sent. */
  signInOnPhone: string[];
};

export type SecretContent = { item: SecretItem; data: string };

/** What the phone reports back, for the laptop's "waiting to delete". Names only. */
export type SecretsAck = { held: SecretRef[]; kept: string[] };

export type SecretsHeld = SecretRef & {
  /** The hash of what was sent. */
  sha256: string;
  /** "edited": differs from what was sent. "missing": gone from the phone. */
  state: "same" | "edited" | "missing";
  /** The laptop hash the user said no to. */
  declined?: string;
  /** "edited": changed here. "changed": the laptop also has a newer one. "removed": unticked
   *  on the laptop after it was changed here. */
  conflict?: "edited" | "changed" | "removed";
  /** The user chose to keep this phone's own after it was unticked. */
  kept?: boolean;
};

export type SecretsPhoneState = {
  updatedAt: number | null;
  held: SecretsHeld[];
  signInOnPhone: string[];
};

export type SecretPutResult = "written" | "same" | "conflict" | "waiting";

export type SecretsPutInput = {
  source: string;
  item: SecretItem;
  data: string;
  /** The user chose the laptop's over what is on the phone. */
  replace?: boolean;
};

/** Desktop only: the choices and the names they can be made from. Never a value. */
export type SecretFileRow = {
  path: string;
  ticked: boolean;
  production: boolean;
  problem?: "missing" | "tracked" | "not-ignored" | "outside" | "too-large";
};

export type SecretProjectView = {
  project: string;
  /** False while the project's phone level is Live only: nothing is sent. */
  allowed: boolean;
  on: boolean;
  files: SecretFileRow[];
};

export type SecretsSignins = {
  github: string[];
  npm: boolean;
  composer: boolean;
  env: string[];
};

export type SecretsDesktopView = {
  projects: SecretProjectView[];
  setup: SetupDesktopView;
  signins: SecretsSignins;
  /** The laptop's gh accounts; `sendable` false means the phone signs in by itself. */
  accounts: { login: string; sendable: boolean }[];
  phones: {
    deviceId: string;
    name: string;
    /** The pairing is gone: the phone can no longer report what it deleted. */
    removed: boolean;
    waiting: SecretRef[];
    kept: SecretRef[];
  }[];
};
