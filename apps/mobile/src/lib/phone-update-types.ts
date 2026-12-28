// The phone updater's state and store, as the UI sees them. The store
// itself (checks, download, verify, install) is phone-update-store.ts; this
// file only names its shape, so the UI can be built and tested against it.

export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "current"; checkedAt: number }
  | { kind: "available"; version: string; notes: string }
  | { kind: "downloading"; version: string; progress: number }
  /** progress: 0..1 of the file hashed so far. */
  | { kind: "verifying"; version: string; progress: number }
  | { kind: "ready"; version: string }
  | {
      kind: "failed";
      /** unverifiable: the release's SHA256SUMS has no line for the APK. */
      reason: "offline" | "download" | "checksum" | "unverifiable" | "install";
      version?: string;
    };

export type PhoneUpdateView = {
  state: UpdateState;
  /** The installed app's version. */
  current: string;
  /** Only Android can download and install an update. */
  canInstall: boolean;
  /** False on web: the bridge's CSP blocks api.github.com, so the browser
   *  build never checks and shows the version only. */
  canCheck: boolean;
  /** When a check last succeeded; kept through every later state. */
  lastCheckedAt: number | undefined;
  /** Whether betas are offered too. Undefined until the saved choice is read. */
  betas: boolean | undefined;
};

export type PhoneUpdateStore = {
  get(): PhoneUpdateView;
  /** Returns the unsubscribe. */
  subscribe(fn: (view: PhoneUpdateView) => void): () => void;
  check(): Promise<void>;
  /** Offers betas too, or stops; kept across restarts. A change checks again at once, and
   *  turning it off takes a waiting beta away. Ignored while a check or an update runs. */
  setBetas(on: boolean): Promise<void>;
  update(): Promise<void>;
  start(): void;
  stop(): void;
};
