import type { Contact } from "@jarvis/core";
import type { CloudflareAccount, CloudflareProgress } from "../src/core/cloudflare-relay.js";
import type {
  CollabNetworkInfo,
  CollabRelayEvent,
  NetworkFailure,
  NetworkResult,
  TestResult,
} from "../src/core/collab-network-settings.js";
import type { CollabStatus, CollabUpdate } from "../src/core/collab-service.js";
import type { ChatPrefs, RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { mountDiscoverySetting } from "./collab-discovery-ui.js";
import { PREVIEW_SOUND_GAP_MS, browserChatSound } from "./chat-sound.js";
import { formatClock, noteChatPrefs } from "./chat-prefs.js";
import { avatar } from "./collab-ui.js";
import { cleanText } from "./collab-text.js";
import { DND_EVENT, announceDnd } from "./dnd.js";
import { openStatusDialog } from "./status-dialog.js";
import { messageText, myStatus, onStatusChange, statusIcon, statusLabel } from "./status-ui.js";

// Settings → Collaboration (design/collab/beta2/collab-settings.html): your identity, how people
// reach you (Cloudflare relay, Tailscale, custom relay), availability, blocked people, advanced.
//
// Built once; each part redraws only when what it shows changed (a status push every few
// seconds must not wipe a half-typed address or close a fold). No innerHTML anywhere: logins
// come from other people, so everything is textContent after cleanText.
//
// The Cloudflare access key lives only in its password field until Set up / Remove is pressed:
// the field is emptied before the call goes out, and the key is never kept, drawn or logged.

type Api = Pick<
  RendererApi,
  | "collabStatus"
  | "collabSignIn"
  | "collabCancelSignIn"
  | "collabSignOut"
  | "collabContacts"
  | "collabUnblock"
  | "callStatus"
  | "callSetDnd"
  | "onCollab"
  | "onCall"
  | "collabNetwork"
  | "collabSetNetwork"
  | "collabCloudflareSetup"
  | "collabCloudflareChoose"
  | "collabCloudflareRetest"
  | "collabCloudflareRemove"
  | "collabTestRelay"
  | "collabSetClientId"
  | "collabSetGuard"
  | "onCollabRelay"
  | "collabDiscovery"
  | "collabSetDiscoverable"
  | "collabDiscoveryAllow"
  | "collabDiscoveryCancel"
  | "collabDiscoveryUpdate"
  | "onCollabGithub"
  | "plansOpenLink"
  | "restartApp"
> &
  // Beta 2: the chat's GIPHY key (optional so older test doubles stay valid).
  Partial<
    Pick<
      RendererApi,
      | "chatGifStatus"
      | "collabSetGiphyKey"
      | "chatPrefs"
      | "chatSetPrefs"
      | "collabTestNotification"
    >
  >;

/** Where the header's People and Workspace links go (showView, injected for tests). */
export type CollabSettingsNav = { openView(name: "people" | "workspace"): void };

/** Opens Settings → Collaboration (the People view's sign-in, the avatar menu). */
export function openCollabSettings(): void {
  document.getElementById("nav-settings")?.click();
  document.getElementById("settings-nav-collab")?.click();
}

type Method = "cloudflare" | "tailscale" | "custom";
type Step = { state: CloudflareProgress["state"]; detail?: string };
type Run = {
  kind: "setup" | "remove";
  steps: Partial<Record<string, Step>>;
  accounts?: CloudflareAccount[];
  failure?: NetworkFailure;
};

const SETUP_STEPS = ["checked-key", "deployed", "turn", "tested", "forgot-key"] as const;
const REMOVE_STEPS = ["checked-key", "removed", "forgot-key"] as const;
const METHODS: readonly Method[] = ["cloudflare", "tailscale", "custom"];

const LINKS = {
  cloudflare: "https://dash.cloudflare.com/",
  tailscaleAdmin: "https://login.tailscale.com/admin/machines",
  tailscaleDownload: "https://tailscale.com/download",
  githubKeys: "https://github.com/settings/keys",
} as const;

const MAX_ERROR_LENGTH = 300;
const MAX_LOGIN_CHARS = 64;
const MAX_NAME_CHARS = 100;

// ----------------------------------------------------------------------------------------------
// DOM helpers
// ----------------------------------------------------------------------------------------------

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function bdi(text: string, className?: string): HTMLElement {
  return el("bdi", className, text);
}

function btn(
  label: string,
  onClick: () => void,
  variant = "",
  opts: { disabled?: boolean; id?: string } = {},
): HTMLButtonElement {
  const b = el("button", `cs-btn${variant}`, label);
  b.type = "button";
  if (opts.disabled) b.disabled = true;
  if (opts.id !== undefined) b.id = opts.id;
  b.addEventListener("click", onClick);
  return b;
}

/** A sentence whose odd parts are bold (messages.ts collabSettingsUi). */
function rich(parts: readonly string[], boldClass = "cs-strong"): Node[] {
  return parts
    .map((part, i) => (i % 2 === 1 ? el("b", boldClass, part) : document.createTextNode(part)))
    .filter((n) => n.textContent !== "");
}

const SVG_NS = "http://www.w3.org/2000/svg";
type Shape = [string, Record<string, string>];

function svg(
  size: number,
  shapes: Shape[],
  opts: { box?: string; fill?: boolean; width?: string; className?: string } = {},
): SVGSVGElement {
  const s = document.createElementNS(SVG_NS, "svg");
  s.setAttribute("width", String(size));
  s.setAttribute("height", String(size));
  s.setAttribute("viewBox", opts.box ?? "0 0 24 24");
  s.setAttribute("aria-hidden", "true");
  if (opts.fill) s.setAttribute("fill", "currentColor");
  else {
    s.setAttribute("fill", "none");
    s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", opts.width ?? "1.8");
    s.setAttribute("stroke-linecap", "round");
    s.setAttribute("stroke-linejoin", "round");
  }
  if (opts.className !== undefined) s.setAttribute("class", opts.className);
  for (const [tag, attrs] of shapes) {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    s.append(n);
  }
  return s;
}

const path = (d: string): Shape => ["path", { d }];
const GITHUB =
  "M12 .5a11.5 11.5 0 0 0-3.6 22.4c.6.1.8-.3.8-.6v-2c-3.2.7-3.9-1.5-3.9-1.5-.5-1.3-1.3-1.7-1.3-1.7-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.7-1.6-2.6-.3-5.3-1.3-5.3-5.7 0-1.3.5-2.3 1.2-3.1-.1-.3-.5-1.5.1-3.1 0 0 1-.3 3.2 1.2a11 11 0 0 1 5.8 0c2.2-1.5 3.2-1.2 3.2-1.2.6 1.6.2 2.8.1 3.1.8.8 1.2 1.8 1.2 3.1 0 4.4-2.7 5.4-5.3 5.7.4.4.8 1.1.8 2.2v3.2c0 .3.2.7.8.6A11.5 11.5 0 0 0 12 .5z";
const ICON = {
  github: () => svg(15, [path(GITHUB)], { fill: true }),
  cloud: () =>
    svg(16, [path("M17.5 19H8a6 6 0 1 1 1.4-11.8A5 5 0 0 1 19 9.5a4.5 4.5 0 0 1-1.5 9.5z")]),
  tailnet: () =>
    svg(
      16,
      [
        [5, 5, 1],
        [12, 5, 1],
        [19, 5, 0.35],
        [5, 12, 0.35],
        [12, 12, 1],
        [19, 12, 1],
        [5, 19, 0.35],
        [12, 19, 1],
        [19, 19, 0.35],
      ].map(
        ([cx, cy, o]): Shape => [
          "circle",
          { cx: String(cx), cy: String(cy), r: "2.2", ...(o === 1 ? {} : { opacity: String(o) }) },
        ],
      ),
      { fill: true },
    ),
  server: () =>
    svg(16, [
      ["rect", { x: "3", y: "4", width: "18", height: "7", rx: "2" }],
      ["rect", { x: "3", y: "13", width: "18", height: "7", rx: "2" }],
      path("M7 7.5h.01M7 16.5h.01"),
    ]),
  lock: () =>
    svg(
      14,
      [
        ["rect", { x: "4", y: "11", width: "16", height: "10", rx: "2" }],
        path("M8 11V7a4 4 0 0 1 8 0v4"),
      ],
      { width: "2" },
    ),
  warning: () =>
    svg(
      15,
      [
        path(
          "M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01",
        ),
      ],
      { width: "2" },
    ),
  restart: () => svg(16, [path("M21 12a9 9 0 1 1-3-6.7L21 8"), path("M21 3v5h-5")], { width: "2" }),
  check: (size = 12) => svg(size, [path("M5 12l5 5L20 7")], { width: "3" }),
  cross: () => svg(11, [path("M18 6 6 18M6 6l12 12")], { width: "3" }),
  minus: () => svg(11, [path("M6 12h12")], { width: "3" }),
  caret: () =>
    svg(10, [path("M3.5 2l3 3-3 3")], { box: "0 0 10 10", width: "1.5", className: "cs-car" }),
};

function chip(tone: "good" | "warn" | "bad" | "off", text: string, live = false, small = false) {
  const c = el(
    "span",
    `cs-status cs-status--${tone}${live ? " cs-status--live" : ""}${small ? " cs-status--sm" : ""}`,
  );
  c.append(el("span", "cs-d"), document.createTextNode(text));
  return c;
}

/** Redraws `host` only when `sig()` changed since the last draw. */
function region(host: HTMLElement, sig: () => string, build: () => Node[]): () => void {
  let last: string | undefined;
  return () => {
    const next = sig();
    if (next === last) return;
    last = next;
    const nodes = build();
    host.replaceChildren(...nodes);
    // An empty part takes no room in the page's 20px rhythm.
    host.hidden = nodes.length === 0;
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function shortFp(fp: string): string {
  return fp.length > 30 ? `${fp.slice(0, 15)}…${fp.slice(-6)}` : fp;
}

function isMethod(v: unknown): v is Method {
  return v === "cloudflare" || v === "tailscale" || v === "custom";
}

// ----------------------------------------------------------------------------------------------
// The page
// ----------------------------------------------------------------------------------------------

let previewSound: ReturnType<typeof browserChatSound> | undefined;
let previewVolume: () => number = () => 80;

export function renderCollabSettings(
  root: HTMLElement,
  api: Api,
  nav?: CollabSettingsNav,
): () => void {
  const T = MESSAGES.collabSettingsUi(PRIMARY_LANGUAGE);
  let disposed = false;

  let status: CollabStatus | undefined;
  let info: CollabNetworkInfo | undefined;
  let contacts: Contact[] = [];
  let dnd = false;
  let selected: Method | undefined;
  let run: Run | undefined;
  let removeOpen = false;
  let tsCheck: "checking" | NetworkFailure | undefined;
  let switchError: string | undefined;
  const tests: { home?: TestResult | "running"; custom?: TestResult | "running" } = {};
  let customSaved = false;
  let customError: string | undefined;
  let identityError: string | undefined;
  let appError: string | undefined;
  let pageError: string | undefined;
  let notice: string | undefined;
  let copied: string | undefined;
  let appFoldDecided = false;
  let ruleOpen = false;

  const errorText = (code: string): string => T.errors[code] ?? T.errors["unknown"] ?? "";

  // --- persistent inputs (never recreated, so typing and focus survive redraws) -------------
  const tokenInput = el("input", "cs-input");
  tokenInput.type = "password";
  tokenInput.id = "cs-cf-token";
  tokenInput.autocomplete = "off";
  tokenInput.spellcheck = false;
  tokenInput.placeholder = T.keyPlaceholder;
  tokenInput.setAttribute("aria-label", T.keyAria);
  tokenInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") startSetup();
  });

  const removeInput = el("input", "cs-input");
  removeInput.type = "password";
  removeInput.id = "cs-cf-remove-token";
  removeInput.autocomplete = "off";
  removeInput.spellcheck = false;
  removeInput.placeholder = T.keyPlaceholder;
  removeInput.setAttribute("aria-label", T.keyAria);

  const customInput = el("input", "cs-input");
  customInput.id = "cs-custom-url";
  customInput.dir = "ltr";
  customInput.spellcheck = false;
  customInput.placeholder = "wss://relay.example.com";
  customInput.setAttribute("aria-label", T.relayAddress);
  let customDirty = false;
  customInput.addEventListener("input", () => {
    customDirty = true;
    customSaved = false;
  });

  const clientIdInput = el("input", "cs-input");
  clientIdInput.id = "cs-client-id";
  clientIdInput.dir = "ltr";
  clientIdInput.spellcheck = false;
  clientIdInput.placeholder = T.appPlaceholder;
  clientIdInput.setAttribute("aria-label", T.appAria);

  // --- small actions -------------------------------------------------------------------------
  const copy = (id: string, text: string): void => {
    const ok = () => {
      if (disposed) return;
      copied = id;
      relabelCopies();
      setTimeout(() => {
        if (copied === id) {
          copied = undefined;
          relabelCopies();
        }
      }, 1500);
    };
    const failed = () => {
      pageError = T.copyFailed;
      render();
    };
    try {
      navigator.clipboard.writeText(text).then(ok, failed);
    } catch {
      failed();
    }
  };
  const copyLabel = (id: string, label = T.copy) => (copied === id ? T.copied : label);
  /** "Copied" is drawn on the button itself, so nothing around it is redrawn (focus, folds). */
  const relabelCopies = (): void => {
    for (const b of root.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
      const id = b.dataset["copy"] as string;
      b.textContent = copyLabel(id, b.dataset["label"]);
    }
  };
  const copyBtn = (
    id: string,
    text: () => string,
    label: string,
    variant: string,
    elId?: string,
  ) => {
    const b = btn(
      copyLabel(id, label),
      () => copy(id, text()),
      variant,
      elId === undefined ? {} : { id: elId },
    );
    b.dataset["copy"] = id;
    b.dataset["label"] = label;
    return b;
  };
  const open = (url: string): void => {
    api.plansOpenLink(url).catch(() => undefined);
  };

  let infoLoading = false;
  let infoAgain = false;
  const refreshInfo = (): void => {
    if (infoLoading) {
      infoAgain = true;
      return;
    }
    infoLoading = true;
    api
      .collabNetwork()
      .then((next) => {
        if (disposed) return;
        info = next;
        if (!customDirty) customInput.value = next.rendezvousUrl ?? "";
        render();
      })
      .catch(() => undefined)
      .finally(() => {
        infoLoading = false;
        if (infoAgain) {
          infoAgain = false;
          refreshInfo();
        }
      });
  };

  /** A GitHub app is configured (built in or in jarvis.yaml); unknown until info arrives. */
  const appKnown = (): boolean =>
    info === undefined || info.githubApp.builtIn || info.githubApp.custom !== undefined;

  const active = (): Method | undefined => {
    if (info === undefined) return undefined;
    if (isMethod(info.network)) return info.network;
    return info.network === undefined && info.rendezvousUrl !== undefined ? "custom" : undefined;
  };
  const method = (): Method => selected ?? active() ?? "cloudflare";

  const takeResult = (r: NetworkResult): boolean => {
    if (r.ok) {
      info = r.info;
      return true;
    }
    return false;
  };

  const switchTo = (input: Parameters<Api["collabSetNetwork"]>[0]): Promise<NetworkResult> => {
    switchError = undefined;
    return api.collabSetNetwork(input).then(
      (r) => {
        if (!takeResult(r) && !r.ok && r.code !== "tailscale-not-running" && r.code !== "port-busy")
          switchError = errorText(r.code);
        return r;
      },
      () => {
        switchError = T.switchFailed;
        return { ok: false, code: "write-failed" } as NetworkFailure;
      },
    );
  };

  const checkTailscale = (): void => {
    tsCheck = "checking";
    render();
    void switchTo({ network: "tailscale" }).then((r) => {
      if (disposed) return;
      tsCheck = r.ok ? undefined : r;
      render();
    });
  };

  /** Shows a method's panel without switching to it. */
  const preview = (m: Method): void => {
    if (m !== selected) tests.home = undefined;
    // A typed access key never stays behind on a card the person left.
    if (m !== "cloudflare") {
      tokenInput.value = "";
      removeInput.value = "";
      removeOpen = false;
    }
    selected = m;
    switchError = undefined;
    if (m !== "tailscale") tsCheck = undefined;
    render();
  };

  const choose = (m: Method): void => {
    if (m !== selected) tests.home = undefined;
    if (m !== "cloudflare") {
      tokenInput.value = "";
      removeInput.value = "";
      removeOpen = false;
    }
    selected = m;
    switchError = undefined;
    if (m !== "tailscale") tsCheck = undefined;
    if (m === "cloudflare" && info?.relayUrl !== undefined && active() !== "cloudflare" && !run) {
      void switchTo({ network: "cloudflare" }).then(() => render());
    }
    if (m === "tailscale" && active() !== "tailscale") {
      checkTailscale();
      return;
    }
    render();
  };

  function startSetup(): void {
    if (run !== undefined) return;
    const token = tokenInput.value.trim();
    tokenInput.value = "";
    if (token === "") return;
    run = { kind: "setup", steps: {} };
    render();
    api.collabCloudflareSetup({ token }).then(
      (r) => {
        if (disposed) return;
        if (r.ok) {
          info = r.info;
          run = undefined;
          selected = "cloudflare";
        } else if (run !== undefined) run.failure = r;
        render();
      },
      () => {
        if (run !== undefined) run.failure = { ok: false, code: "unknown" };
        render();
      },
    );
  }

  /** A deployed relay whose test failed: "Try again" re-runs only the test (no key). */
  const retestable = (f: NetworkFailure): boolean =>
    f.step === "tested" &&
    f.partial?.relayUrl !== undefined &&
    f.code !== "relay-refused" &&
    // Another session holds the mailbox, or the address is not a relay: a re-test won't help.
    f.detail !== "replaced" &&
    f.detail !== "not-a-relay";

  function startRetest(relayUrl?: string): void {
    if (run !== undefined && run.failure === undefined) return;
    if (run === undefined) {
      run = {
        kind: "setup",
        steps: {
          "checked-key": { state: "done" },
          deployed: { state: "done", ...(relayUrl === undefined ? {} : { detail: relayUrl }) },
        },
      };
    }
    run.failure = undefined;
    run.steps.tested = { state: "working" };
    selected = "cloudflare";
    render();
    api.collabCloudflareRetest().then(
      (r) => {
        if (disposed) return;
        if (r.ok) {
          info = r.info;
          run = undefined;
          selected = "cloudflare";
        } else if (run !== undefined) run.failure = r;
        render();
      },
      () => {
        if (disposed) return;
        if (run !== undefined) run.failure = { ok: false, code: "unknown" };
        render();
      },
    );
  }

  function startRemove(): void {
    if (run !== undefined) return;
    const token = removeInput.value.trim();
    removeInput.value = "";
    if (token === "") return;
    run = { kind: "remove", steps: {} };
    render();
    api.collabCloudflareRemove({ token }).then(
      (r) => {
        if (disposed) return;
        if (r.ok) {
          info = r.info;
          run = undefined;
          removeOpen = false;
          notice = r.turnLeft === undefined ? undefined : T.turnLeft;
        } else if (run !== undefined) run.failure = r;
        render();
      },
      () => {
        if (run !== undefined) run.failure = { ok: false, code: "unknown" };
        render();
      },
    );
  }

  const testHome = (): void => {
    tests.home = "running";
    render();
    api.collabTestRelay({}).then(
      (r) => {
        tests.home = r;
        refreshInfo();
        render();
      },
      () => {
        tests.home = { ok: false, reason: "refused" };
        render();
      },
    );
  };

  // --- skeleton --------------------------------------------------------------------------------
  const header = el("div", "cs-ph");
  {
    const h1 = el("h1", undefined, T.title);
    const p = el("p");
    const link = (label: string, view: "people" | "workspace", id: string) => {
      const b = el("button", "cs-link", label);
      b.type = "button";
      b.id = id;
      b.addEventListener("click", () => nav?.openView(view));
      return b;
    };
    p.append(
      T.intro.before,
      link(T.intro.people, "people", "settings-collab-go-people"),
      T.intro.and,
      link(T.intro.workspace, "workspace", "settings-collab-go-workspace"),
      T.intro.after,
    );
    header.append(h1, p);
  }
  const restartHost = el("div");
  const pageErrorHost = el("div");

  const card = (
    id: string,
    title: string,
    sub?: string,
  ): { card: HTMLElement; chipHost: HTMLElement; body: HTMLElement } => {
    const c = el("section", "cs-card");
    c.setAttribute("aria-labelledby", id);
    const h = el("div", "cs-card-h");
    const t = el("div", "cs-grow");
    const h2 = el("h2", undefined, title);
    h2.id = id;
    t.append(h2);
    if (sub !== undefined) t.append(el("div", "cs-sub", sub));
    const chipHost = el("span");
    chipHost.className = "cs-chip-host";
    h.append(t, chipHost);
    const body = el("div", "cs-card-b");
    c.append(h, body);
    return { card: c, chipHost, body };
  };

  const idCard = card("cs-h-id", T.identity, T.identitySub);
  const idBody = el("div");
  const appFold = el("details", "cs-fold");
  appFold.id = "cs-github-app";
  const appSummary = el("summary");
  appSummary.append(ICON.caret(), document.createTextNode(T.githubApp));
  const appBox = el("div", "cs-advbox");
  const appText = el("div");
  const appField = el("div", "cs-field");
  const appErrorHost = el("div");
  appBox.append(appText, appField, appErrorHost);
  appFold.append(appSummary, appBox);
  // "Let people find me on GitHub" (collab-discovery-ui.ts), under the signed-in identity.
  const discoveryHost = el("div", "cs-disc-host");
  discoveryHost.hidden = true;
  idCard.body.append(idBody, discoveryHost, appFold);

  const netCard = card("cs-h-net", T.network, T.networkSub);
  const choices = el("div", "cs-choices");
  choices.setAttribute("role", "radiogroup");
  choices.setAttribute("aria-label", T.methodAria);
  const choiceButtons = new Map<Method, HTMLButtonElement>();
  for (const m of METHODS) {
    const b = el("button", "cs-choice");
    b.type = "button";
    b.setAttribute("role", "radio");
    b.dataset["mode"] = m;
    b.id = `cs-choice-${m}`;
    const radio = el("span", "cs-radio");
    radio.setAttribute("aria-hidden", "true");
    const ic = el("span", "cs-ic");
    ic.setAttribute("aria-hidden", "true");
    ic.append(
      m === "cloudflare" ? ICON.cloud() : m === "tailscale" ? ICON.tailnet() : ICON.server(),
    );
    const t = el("span", "cs-t");
    const d = el("span", "cs-cd");
    if (m === "cloudflare") {
      t.append(T.cfTitle, el("span", "cs-rec", T.recommended));
      d.textContent = T.cfDesc;
    } else if (m === "tailscale") {
      t.textContent = T.tsTitle;
      d.textContent = T.tsDesc;
    } else {
      t.textContent = T.customTitle;
      d.textContent = T.customDesc;
    }
    b.append(radio, ic, t, d);
    b.addEventListener("click", () => choose(m));
    b.addEventListener("keydown", (e) => {
      const i = METHODS.indexOf(m);
      const step =
        e.key === "ArrowRight" || e.key === "ArrowDown"
          ? 1
          : e.key === "ArrowLeft" || e.key === "ArrowUp"
            ? -1
            : 0;
      if (step === 0) return;
      e.preventDefault();
      const next = METHODS[(i + step + METHODS.length) % METHODS.length] as Method;
      choiceButtons.get(next)?.focus();
      // Arrows only move and show that method's panel; Enter, Space or a click commits.
      preview(next);
    });
    choiceButtons.set(m, b);
    choices.append(b);
  }
  const panelHost = el("div");
  const switchErrorHost = el("div");
  netCard.body.append(choices, panelHost, switchErrorHost);

  const avCard = card("cs-h-av", T.availability);
  const blCard = card("cs-h-bl", T.blocked, T.blockedSub);

  const advCard = el("section", "cs-card");
  advCard.setAttribute("aria-labelledby", "cs-h-adv");
  const advBody = el("div", "cs-card-b cs-card-b--top");
  const advFold = el("details", "cs-fold cs-fold--section");
  const advSummary = el("summary");
  advSummary.id = "cs-h-adv";
  advSummary.append(ICON.caret(), document.createTextNode(T.advanced));
  const advRowHost = el("div");
  advFold.append(advSummary, advRowHost);
  advBody.append(advFold);
  advCard.append(advBody);

  // --- chat: the GIF picker's GIPHY key ----------------------------------------------------------
  const chatCard = card("cs-h-chat", T.chatCard, T.chatCardSub);
  const giphyInput = el("input", "cs-input");
  giphyInput.id = "cs-giphy-key";
  giphyInput.type = "password";
  giphyInput.dir = "ltr";
  giphyInput.spellcheck = false;
  giphyInput.autocomplete = "off";
  giphyInput.placeholder = T.giphyPlaceholder;
  giphyInput.setAttribute("aria-label", T.giphyLabel);
  let giphySet = false;
  let giphyError: string | undefined;
  const giphyRow = el("div", "cs-field");
  const giphyMsg = el("div");
  const drawGiphy = (): void => {
    chatCard.chipHost.replaceChildren(
      giphySet ? chip("good", T.giphySet) : chip("off", T.giphyNone),
    );
    const save = btn(T.giphySave, () => saveGiphy(giphyInput.value), "", { id: "cs-giphy-save" });
    const parts: HTMLElement[] = [giphyInput, save];
    if (giphySet) parts.push(btn(T.giphyRemove, () => saveGiphy(null), " cs-btn--ghost"));
    giphyRow.replaceChildren(...parts);
    const note = el("div", "cs-giphy-note", T.giphyNote);
    const get = el("button", "cs-linkbtn", T.giphyGetKey);
    get.type = "button";
    get.addEventListener("click", () => {
      api.plansOpenLink("https://developers.giphy.com/dashboard/").catch(() => undefined);
    });
    note.append(" ", get);
    giphyMsg.replaceChildren(
      note,
      ...(giphyError === undefined ? [] : [el("div", "cs-error", giphyError)]),
    );
  };
  const saveGiphy = (raw: string | null): void => {
    const key = raw === null ? null : raw.trim();
    if (key !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(key)) {
      giphyError = T.giphyInvalid;
      drawGiphy();
      return;
    }
    api.collabSetGiphyKey?.({ key }).then(
      (r) => {
        giphyError = r.ok ? undefined : T.giphyFailed;
        giphySet = r.configured;
        if (r.ok) giphyInput.value = "";
        drawGiphy();
      },
      () => {
        giphyError = T.giphyFailed;
        drawGiphy();
      },
    );
  };
  giphyInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") saveGiphy(giphyInput.value);
  });
  // Notification preferences (collab.messagePreviews, collab.notificationSounds; both on by
  // default) and a test notification.
  const prefs: {
    previews: boolean;
    sounds: boolean;
    images: boolean;
    volume: number;
    timeFormat: ChatPrefs["timeFormat"];
  } = {
    previews: true,
    sounds: true,
    images: true,
    volume: 80,
    timeFormat: "auto",
  };
  const prefSwitches: Record<"previews" | "sounds" | "images", HTMLButtonElement> = {
    previews: el("button", "cs-switch"),
    sounds: el("button", "cs-switch"),
    images: el("button", "cs-switch"),
  };
  const drawPrefs = (): void => {
    for (const k of ["previews", "sounds", "images"] as const) {
      prefSwitches[k].setAttribute("aria-checked", String(prefs[k]));
    }
  };
  const prefRow = (
    k: "previews" | "sounds" | "images",
    title: string,
    desc: string,
  ): HTMLElement => {
    const row = el("div", "cs-toggle-row");
    const text = el("div", "cs-grow");
    const t = el("div", "cs-t", title);
    t.id = `cs-${k}-t`;
    text.append(t, el("div", "cs-td", desc));
    const sw = prefSwitches[k];
    sw.type = "button";
    sw.id = `cs-${k}`;
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-labelledby", t.id);
    sw.addEventListener("click", () => {
      const next = !prefs[k];
      prefs[k] = next;
      drawPrefs();
      api.chatSetPrefs?.({ [k]: next }).then(
        (r) => {
          applyPrefs(r);
        },
        () => {
          prefs[k] = !next;
          drawPrefs();
        },
      );
    });
    row.append(text, sw);
    return row;
  };
  const previewRow = prefRow("previews", T.previewsTitle, T.previewsDesc);
  const soundsRow = prefRow("sounds", T.soundsTitle, T.soundsDesc);
  const imagesRow = prefRow("images", T.imagesTitle, T.imagesDesc);
  drawPrefs();
  // Volume (0..100) and the time format of chat timestamps; the window follows at once.
  const volumeInput = el("input", "cs-range");
  volumeInput.type = "range";
  volumeInput.min = "0";
  volumeInput.max = "100";
  volumeInput.step = "5";
  volumeInput.id = "cs-volume";
  volumeInput.setAttribute("aria-labelledby", "cs-volume-t");
  const volumeValue = el("span", "cs-td cs-volume-v");
  // One sample sound for the window (a render must not open another AudioContext), on the real
  // clock so a held arrow key does not stack chimes.
  previewVolume = () => prefs.volume;
  previewSound ??= browserChatSound(() => previewVolume());
  const chimePreview = previewSound;
  const volumeRow = el("div", "cs-toggle-row");
  const volumeText = el("div", "cs-grow");
  const volumeTitle = el("div", "cs-t", T.volumeTitle);
  volumeTitle.id = "cs-volume-t";
  volumeText.append(volumeTitle, el("div", "cs-td", T.volumeDesc));
  const volumeCtl = el("div", "cs-volume");
  volumeCtl.append(volumeInput, volumeValue);
  volumeRow.append(volumeText, volumeCtl);
  const drawVolume = (): void => {
    volumeInput.value = String(prefs.volume);
    volumeValue.textContent = `${prefs.volume}%`;
  };
  const timeSelect = el("select", "cs-input cs-select");
  timeSelect.id = "cs-time-format";
  timeSelect.setAttribute("aria-labelledby", "cs-time-format-t");
  for (const [value, label] of [
    ["auto", T.timeAuto],
    ["12h", T.time12],
    ["24h", T.time24],
  ] as const) {
    const o = el("option", undefined, label);
    o.value = value;
    timeSelect.append(o);
  }
  const timeRow = el("div", "cs-toggle-row");
  const timeText = el("div", "cs-grow");
  const timeTitle = el("div", "cs-t", T.timeFormatTitle);
  timeTitle.id = "cs-time-format-t";
  timeText.append(timeTitle, el("div", "cs-td", T.timeFormatDesc));
  timeRow.append(timeText, timeSelect);
  function applyPrefs(r: ChatPrefs): void {
    prefs.previews = r.previews;
    prefs.sounds = r.sounds;
    prefs.images = r.images;
    prefs.volume = r.volume;
    prefs.timeFormat = r.timeFormat;
    noteChatPrefs({ volume: r.volume, timeFormat: r.timeFormat });
    drawPrefs();
    drawVolume();
    timeSelect.value = r.timeFormat;
  }
  volumeInput.addEventListener("input", () => {
    prefs.volume = Number(volumeInput.value);
    drawVolume();
    noteChatPrefs({ volume: prefs.volume });
  });
  volumeInput.addEventListener("change", () => {
    const before = prefs.volume;
    api.chatSetPrefs?.({ volume: before }).then(applyPrefs, () => undefined);
    // A short sample at the new level.
    chimePreview.message(PREVIEW_SOUND_GAP_MS);
  });
  timeSelect.addEventListener("change", () => {
    const next = timeSelect.value as ChatPrefs["timeFormat"];
    prefs.timeFormat = next;
    noteChatPrefs({ timeFormat: next });
    api.chatSetPrefs?.({ timeFormat: next }).then(applyPrefs, () => undefined);
  });
  drawVolume();
  api.chatPrefs?.().then(applyPrefs, () => undefined);
  const testRow = el("div", "cs-toggle-row");
  const testText = el("div", "cs-grow");
  const testNote = el("div", "cs-td", T.testNote);
  testNote.setAttribute("aria-live", "polite");
  testText.append(el("div", "cs-t", T.testTitle), testNote);
  const testBtn = btn(
    T.testButton,
    () => {
      if (testBtn.disabled) return;
      testBtn.disabled = true;
      testNote.textContent = T.testWaiting;
      const done = (): void => {
        testBtn.disabled = false;
      };
      api.collabTestNotification?.().then(
        (r) => {
          done();
          testNote.textContent = !r.supported
            ? T.testUnsupported
            : r.failed !== undefined
              ? `${T.testBlocked} (${r.failed})`
              : r.unconfirmed
                ? T.testUnconfirmed
                : T.testSent;
        },
        () => {
          done();
          testNote.textContent = T.testUnsupported;
        },
      );
    },
    " cs-btn--ghost",
    { id: "cs-test-notification" },
  );
  testRow.append(testText, testBtn);
  chatCard.body.append(
    previewRow,
    soundsRow,
    imagesRow,
    volumeRow,
    timeRow,
    ...(api.collabTestNotification === undefined ? [] : [testRow]),
    giphyRow,
    giphyMsg,
  );
  drawGiphy();
  api.chatGifStatus?.().then(
    (r) => {
      giphySet = r.configured;
      drawGiphy();
    },
    () => undefined,
  );

  root.replaceChildren(
    header,
    restartHost,
    pageErrorHost,
    idCard.card,
    netCard.card,
    avCard.card,
    blCard.card,
    ...(api.chatGifStatus === undefined ? [] : [chatCard.card]),
    advCard,
  );

  // --- nav pip ----------------------------------------------------------------------------------
  const navLink = document.getElementById("settings-nav-collab");
  const pip = el("span", "cs-pip");
  pip.hidden = true;
  if (navLink !== null) navLink.append(pip);
  const updatePip = (): void => {
    const signedIn = status?.state === "signed-in";
    const home = info?.home;
    let tone: "good" | "warn" | undefined;
    if (run !== undefined) tone = "warn";
    else if (signedIn && home === "ready") tone = "good";
    else if (signedIn && (home === "connecting" || home === "offline" || home === "replaced"))
      tone = "warn";
    pip.hidden = tone === undefined;
    pip.className = tone === "warn" ? "cs-pip cs-pip--warn" : "cs-pip";
    pip.title = tone === "good" ? T.chip.connected : tone === "warn" ? T.chip.connecting : "";
  };

  // --- identity ---------------------------------------------------------------------------------
  const identityChip = (): HTMLElement[] => {
    const s = status;
    if (s === undefined) return [];
    switch (s.state) {
      case "unconfigured":
        return [chip("off", T.notSetUp)];
      case "signed-out":
        return [chip("off", T.signedOut)];
      case "signing-in":
        return [chip("warn", T.waitingGithub, true)];
      case "signed-in":
        return [s.keyPublished ? chip("good", T.verified) : chip("warn", T.keyNotPublished)];
    }
  };

  const identityBody = (): Node[] => {
    const s = status;
    const out: Node[] = [];
    if (s === undefined) return [el("div", "cs-empty", T.loading)];
    if (s.state === "signed-in") {
      const login = cleanText(s.login, MAX_LOGIN_CHARS);
      const row = el("div", "cs-idrow");
      const who = el("div", "cs-grow");
      const name = s.name !== undefined ? cleanText(s.name, MAX_NAME_CHARS) : login;
      who.append(el("div", "cs-idname"));
      (who.firstChild as HTMLElement).append(bdi(name));
      const sub = el("div", "cs-idlogin");
      sub.append(bdi(`@${login}`), " · ", bdi(`github.com/${login}`));
      who.append(sub);
      row.append(
        avatar(login, s.name === undefined ? {} : { name: s.name }),
        who,
        btn(T.signOut, () => act(() => api.collabSignOut(), T.signOutFailed), "", {
          id: "cs-sign-out",
        }),
      );
      const kv = el("div", "cs-kv");
      const fp = cleanText(s.fp, MAX_ERROR_LENGTH);
      const code = el("code");
      code.append(bdi(shortFp(fp)));
      code.title = fp;
      kv.append(
        el("div", "cs-k", T.deviceKey),
        code,
        copyBtn("fp", () => s.fp, T.copy, " cs-btn--sm cs-btn--ghost", "cs-copy-fp"),
        el("div", "cs-k", T.onGithub),
        el(
          "div",
          s.keyPublished ? "cs-v" : "cs-v cs-v--warn",
          s.keyPublished ? T.published : T.notPublished,
        ),
        btn(T.open, () => open(LINKS.githubKeys), " cs-btn--sm cs-btn--ghost"),
      );
      out.push(row, kv);
    } else if (s.state === "signing-in") {
      const box = el("div", "cs-codebox");
      const left = el("div");
      left.append(el("div", "cs-codebox-l", T.enterCode));
      const code = el("div", "cs-code");
      code.append(bdi(s.userCode));
      code.id = "cs-device-code";
      left.append(code);
      const where = s.verificationUri.replace(/^https?:\/\//, "");
      box.append(
        left,
        el("div", "cs-grow"),
        copyBtn("code", () => s.userCode, T.copyCode, ""),
        btn(
          T.openDevice(where),
          () => {
            if (/^https:\/\//.test(s.verificationUri)) open(s.verificationUri);
          },
          " cs-btn--primary",
        ),
      );
      const wait = el("div", "cs-row cs-wait");
      const spin = el("span", "cs-spinner");
      spin.setAttribute("aria-hidden", "true");
      wait.append(
        spin,
        el("span", "cs-grow", T.waitingApprove),
        btn(
          T.cancel,
          () => act(() => api.collabCancelSignIn(), T.cancelFailed),
          " cs-btn--ghost cs-btn--sm",
        ),
      );
      out.push(box, wait);
    } else {
      const row = el("div", "cs-row");
      const lead = el(
        "div",
        "cs-grow cs-lead",
        s.state === "unconfigured" && !appKnown() ? T.unconfiguredBody : T.signedOutBody,
      );
      const signIn = btn(
        "",
        () => {
          if (s.state === "unconfigured") {
            appFold.open = true;
            clientIdInput.focus();
            return;
          }
          act(() => api.collabSignIn(), T.signInFailed);
        },
        " cs-btn--primary",
        { id: "cs-sign-in" },
      );
      signIn.append(ICON.github(), document.createTextNode(T.signIn));
      if (s.state === "unconfigured") signIn.disabled = true;
      row.append(lead, signIn);
      out.push(row);
      if (s.error !== undefined)
        out.push(el("div", "cs-error", cleanText(s.error, MAX_ERROR_LENGTH)));
    }
    if (identityError !== undefined) out.push(el("div", "cs-error", identityError));
    return out;
  };

  const act = (action: () => Promise<unknown>, message: string): void => {
    identityError = undefined;
    render();
    let pending: Promise<unknown>;
    try {
      pending = action();
    } catch {
      identityError = message;
      render();
      return;
    }
    pending.catch(() => {
      if (disposed) return;
      identityError = message;
      render();
    });
  };

  const saveClientId = (clientId: string | null): void => {
    appError = undefined;
    api.collabSetClientId({ clientId }).then(
      (r) => {
        if (r.ok) {
          info = r.info;
          clientIdInput.value = "";
        } else appError = errorText(r.code);
        render();
      },
      () => {
        appError = T.saveFailed;
        render();
      },
    );
  };

  const appFoldParts = (): void => {
    const app = info?.githubApp;
    const title = app?.custom !== undefined ? T.appOwn : app?.builtIn ? T.appBuiltIn : T.appNone;
    const note = app?.builtIn || app?.custom !== undefined ? T.appBuiltInNote : T.appNoneNote;
    const row = el("div", "cs-row");
    const t = el("div", "cs-grow");
    t.append(el("div", "cs-advbox-t", title), el("div", "cs-advbox-d", note));
    row.append(t);
    appText.replaceChildren(row);
    const buttons: HTMLElement[] = [
      btn(T.useApp, () => saveClientId(clientIdInput.value), "", { id: "cs-save-client-id" }),
    ];
    if (app?.custom !== undefined && app.builtIn) {
      buttons.push(btn(T.useBuiltIn, () => saveClientId(null), " cs-btn--ghost"));
    }
    appField.replaceChildren(clientIdInput, ...buttons);
    appErrorHost.replaceChildren(
      ...(appError === undefined ? [] : [el("div", "cs-error", appError)]),
    );
  };

  const restartBanner = (): Node[] => {
    if (!info?.githubApp.restartNeeded) return [];
    const r = el("div", "cs-restart");
    r.id = "cs-restart";
    const text = el("span", "cs-grow");
    text.append(...rich(info.githubApp.custom !== undefined ? T.restartOwn : T.restartBuiltIn, ""));
    r.append(
      ICON.restart(),
      text,
      btn(
        T.restartNow,
        () => {
          api.restartApp().catch(() => {
            pageError = T.restartFailed;
            render();
          });
        },
        " cs-btn--sm cs-btn--primary",
      ),
    );
    return [r];
  };

  // --- how people reach you ---------------------------------------------------------------------
  /** The header chip: the connection in use now, whichever card is shown. Only a change
   *  that is really running (setup, removal, a Tailscale check) shows instead. */
  const netChip = (): HTMLElement[] => {
    if (info === undefined) return [];
    // A failed run stays on screen until "Try again", but nothing is running any more.
    const running = run !== undefined && run.failure === undefined;
    if (running && run?.kind === "setup") return [chip("warn", T.chip.settingUp, true)];
    if (running && run?.kind === "remove") return [chip("warn", T.chip.removing, true)];
    if (tsCheck === "checking") return [chip("warn", T.chip.checking, true)];
    if (info.issue === "invalid") return [chip("warn", T.chip.invalid)];
    const a = active();
    if (a === undefined) return [chip("off", T.chip.notSetUp)];
    if (a === "tailscale" && info.tailscale.state !== "running")
      return [chip("off", T.chip.notSetUp)];
    if (status?.state !== "signed-in") return [chip("off", T.chip.notConnected)];
    switch (info.home) {
      case "ready":
        return [chip("good", T.chip.connected)];
      case "connecting":
        return [chip("warn", T.chip.connecting, true)];
      case "offline":
        return [chip("warn", T.chip.offline)];
      case "replaced":
        return [chip("warn", T.chip.replaced)];
      default:
        return [chip("off", T.chip.notSetUp)];
    }
  };

  const step = (n: number, title: Node[] | string, desc: Node[] | string, action?: HTMLElement) => {
    const s = el("div", "cs-step");
    const num = el("span", "cs-num", String(n));
    const mid = el("div");
    const t = el("div", "cs-t");
    if (typeof title === "string") t.textContent = title;
    else t.append(...title);
    const d = el("div", "cs-sd");
    if (typeof desc === "string") d.textContent = desc;
    else d.append(...desc);
    mid.append(t, d);
    s.append(num, mid);
    if (action !== undefined) s.append(action);
    return s;
  };

  const cfSetupPanel = (): HTMLElement => {
    const panel = el("div", "cs-panel");
    panel.id = "cs-cf-setup";
    const steps = el("div", "cs-steps");
    const manual = info?.token.addByHand[0] ?? "Realtime: Edit";
    steps.append(
      step(
        1,
        T.cfStep1,
        T.cfStep1Note,
        btn(T.openCloudflare, () => open(LINKS.cloudflare)),
      ),
      step(
        2,
        T.cfStep2,
        rich(T.cfStep2Note(manual)),
        btn(T.createKey, () => {
          if (info !== undefined) open(info.token.url);
        }),
      ),
    );
    const s3 = el("div", "cs-step cs-step--wide");
    const body = el("div");
    const field = el("div", "cs-field");
    const signedIn = status?.state === "signed-in";
    tokenInput.disabled = !signedIn;
    field.append(
      tokenInput,
      btn(T.setUp, startSetup, " cs-btn--primary", { disabled: !signedIn, id: "cs-cf-setup-go" }),
    );
    body.append(el("div", "cs-t", T.cfStep3), field);
    if (!signedIn) body.append(el("div", "cs-note", T.signInFirst));
    s3.append(el("span", "cs-num", "3"), body);
    steps.append(s3);
    const note = el("div", "cs-note");
    note.append(ICON.lock(), document.createTextNode(T.keyNote));
    const pending = info?.cloudflarePending;
    if (pending !== undefined) {
      // Deployed by an earlier setup whose test failed: test it again, no key needed.
      const box = el("div", "cs-callout cs-callout--warn");
      box.id = "cs-cf-pending";
      const body = el("div", "cs-grow");
      body.append(el("div", undefined, T.pendingRelay));
      body.append(el("div", "cs-callout-detail", cleanText(pending.relayUrl, MAX_ERROR_LENGTH)));
      const row = el("div", "cs-row");
      row.append(
        btn(T.testAgain, () => startRetest(pending.relayUrl), " cs-btn--sm", {
          id: "cs-cf-retest",
        }),
      );
      body.append(row);
      box.append(ICON.warning(), body);
      panel.append(box);
    }
    panel.append(steps, note);
    return panel;
  };

  const ckRow = (stepName: string, st: Step | undefined, failed: boolean): HTMLElement => {
    const row = el("div", "cs-ck");
    const mark = el("span", "cs-m");
    let text: Node[] = [];
    const done = st?.state === "done";
    const C = T.ck;
    if (failed) {
      mark.className = "cs-m cs-m--bad";
      mark.append(ICON.cross());
    } else if (done) {
      mark.className = "cs-m cs-m--ok";
      mark.append(ICON.check());
    } else if (st?.state === "off") {
      mark.className = "cs-m cs-m--off";
      mark.append(ICON.minus());
    } else if (st?.state === "working") {
      mark.className = "cs-m";
      mark.append(el("span", "cs-spinner"));
    } else {
      mark.className = "cs-m cs-m--todo";
      row.classList.add("cs-ck--dim");
    }
    const working = st?.state === "working";
    switch (stepName) {
      case "checked-key":
        text = [
          document.createTextNode(
            done ? C.keyDone(st?.detail) : working ? C.keyWorking : C.keyTodo,
          ),
        ];
        break;
      case "deployed": {
        if (done) {
          const code = el("code", "mono", "jarvis-relay");
          text = [document.createTextNode(C.deployDone), code];
        } else text = [document.createTextNode(working ? C.deployWorking : C.deployTodo)];
        break;
      }
      case "turn": {
        const reason = st?.detail as keyof typeof T.turnWhy | undefined;
        text = [
          document.createTextNode(
            done
              ? C.turnDone
              : st?.state === "off"
                ? `${C.turnOff}${reason !== undefined && T.turnWhy[reason] ? `: ${T.turnWhy[reason]}` : ""}`
                : working
                  ? C.turnWorking
                  : C.turnTodo,
          ),
        ];
        break;
      }
      case "tested":
        text = [
          document.createTextNode(
            done ? C.testDone(st?.detail ?? "") : working ? C.testWorking : C.testTodo,
          ),
        ];
        break;
      case "removed":
        text = [
          document.createTextNode(done ? C.removeDone : working ? C.removeWorking : C.removeTodo),
        ];
        break;
      default:
        text = [document.createTextNode(done ? C.forgetDone : C.forgetTodo)];
    }
    row.dataset["step"] = stepName;
    row.append(mark, ...text);
    return row;
  };

  const runPanel = (r: Run): HTMLElement => {
    const panel = el("div", "cs-panel");
    panel.id = r.kind === "setup" ? "cs-cf-running" : "cs-cf-removing";
    const list = el("div", "cs-checklist");
    const names = r.kind === "setup" ? SETUP_STEPS : REMOVE_STEPS;
    let finished = 0;
    for (const name of names) {
      const st = r.steps[name];
      const failed =
        r.failure !== undefined &&
        (r.failure.step === name || (r.failure.step === undefined && st?.state === "working")) &&
        st?.state !== "done";
      if (st?.state === "done" || st?.state === "off") finished++;
      list.append(ckRow(name, st, failed || st?.state === "failed"));
    }
    const bar = el("div", "cs-bar");
    bar.setAttribute("aria-hidden", "true");
    const fill = el("i");
    fill.style.width = `${Math.round((finished / names.length) * 100)}%`;
    bar.append(fill);
    panel.append(list, bar);
    if (r.accounts !== undefined && r.failure === undefined) {
      const box = el("div", "cs-accounts");
      box.id = "cs-accounts";
      box.append(el("div", "cs-accounts-t", T.chooseAccount));
      for (const a of r.accounts) {
        const b = el("button", "cs-account");
        b.type = "button";
        b.append(bdi(cleanText(a.name, MAX_NAME_CHARS)));
        b.addEventListener("click", () => {
          if (run !== undefined) run.accounts = undefined;
          render();
          api.collabCloudflareChoose({ accountId: a.id }).catch(() => undefined);
        });
        box.append(b);
      }
      const row = el("div", "cs-row");
      row.append(
        btn(
          T.cancel,
          () => {
            if (run !== undefined) run.accounts = undefined;
            render();
            api.collabCloudflareChoose({ accountId: null }).catch(() => undefined);
          },
          " cs-btn--ghost cs-btn--sm",
        ),
      );
      box.append(row);
      panel.append(box);
    }
    if (r.failure !== undefined) panel.append(failureCallout(r.failure));
    return panel;
  };

  const failureCallout = (f: NetworkFailure): HTMLElement => {
    const box = el("div", "cs-callout cs-callout--bad");
    box.setAttribute("role", "alert");
    box.id = "cs-cf-error";
    const body = el("div", "cs-grow");
    body.append(el("div", undefined, errorText(f.code)));
    if (f.partial?.scriptUploaded) body.append(el("div", undefined, T.partial));
    if (f.detail !== undefined) {
      body.append(
        el("div", "cs-callout-detail", T.cloudflareSays(cleanText(f.detail, MAX_ERROR_LENGTH))),
      );
    }
    const row = el("div", "cs-row");
    row.append(
      btn(
        T.tryAgain,
        () => {
          if (retestable(f)) {
            startRetest();
            return;
          }
          run = undefined;
          render();
        },
        " cs-btn--sm",
        { id: "cs-cf-try-again" },
      ),
    );
    body.append(row);
    box.append(ICON.warning(), body);
    return box;
  };

  const testLine = (r: TestResult | "running" | undefined): HTMLElement[] => {
    if (r === undefined) return [];
    const line = el("div", "cs-row cs-reach");
    if (r === "running") {
      const spin = el("span", "cs-spinner");
      spin.setAttribute("aria-hidden", "true");
      line.append(spin, document.createTextNode(T.testing));
    } else if (r.ok) line.append(chip("good", T.reachable(T.ms(r.latencyMs)), false, true));
    else line.append(chip("warn", T.testFailed[r.reason], false, true));
    return [line];
  };

  const whenSetUp = (at: number): string => {
    const d = new Date(at);
    const now = new Date();
    const lang: string = PRIMARY_LANGUAGE;
    const time = formatClock(d.getTime());
    return d.toDateString() === now.toDateString()
      ? T.today(time)
      : T.onDay(d.toLocaleDateString(lang, { day: "numeric", month: "short", year: "numeric" }));
  };

  const cfConnectedPanel = (): HTMLElement => {
    const i = info as CollabNetworkInfo;
    const url = i.relayUrl ?? "";
    const meta = i.cloudflare;
    const panel = el("div", "cs-panel");
    panel.id = "cs-cf-connected";
    const relay = el("div", "cs-relay");
    const dot = el("span", info?.home === "ready" ? "cs-livedot" : "cs-livedot cs-livedot--warn");
    dot.setAttribute("aria-hidden", "true");
    const mid = el("div", "cs-grow");
    const addr = el("div", "cs-addr");
    addr.append(bdi(hostOf(url)));
    mid.append(
      addr,
      el(
        "div",
        "cs-meta",
        meta === undefined
          ? T.relayOnCloudflare
          : `${T.relayOnCloudflare} · ${T.setUpAt(whenSetUp(meta.setupAt))}`,
      ),
    );
    relay.append(
      dot,
      mid,
      copyBtn("relay", () => url, T.copy, " cs-btn--sm cs-btn--ghost"),
      btn(T.test, testHome, " cs-btn--sm", {
        disabled: tests.home === "running",
        id: "cs-cf-test",
      }),
    );
    const facts = el("div", "cs-facts");
    const fact = (k: string, v: Node[], mono = false, why?: string) => {
      const f = el("div", "cs-fact");
      const val = el("div", mono ? "cs-v cs-v--mono" : "cs-v");
      val.append(...v);
      f.append(el("div", "cs-k", k), val);
      if (why !== undefined) f.append(el("div", "cs-why", why));
      return f;
    };
    const latency = meta?.latencyMs;
    const turn = meta?.turn;
    const turnOn = turn === "on";
    facts.append(
      fact(
        T.latency,
        [document.createTextNode(latency === undefined ? T.unknown : T.ms(latency))],
        true,
      ),
      fact(
        T.callFallback,
        turn === undefined
          ? [document.createTextNode(T.unknown)]
          : [
              el("span", turnOn ? "cs-dot" : "cs-dot cs-dot--off"),
              document.createTextNode(turnOn ? T.on : T.off),
            ],
        false,
        turn !== undefined && turn !== "on" ? T.turnWhy[turn.off] : undefined,
      ),
      fact(T.accessKey, [
        document.createTextNode(T.forgotten),
        svg(12, [path("M5 12l5 5L20 7")], { width: "3", className: "cs-ok-mark" }),
      ]),
    );
    const after = el("div", "cs-row cs-after");
    after.append(el("div", "cs-grow cs-dim", T.learnNew));
    if (!removeOpen) {
      after.append(
        btn(
          T.removeRelay,
          () => {
            removeOpen = true;
            render();
            removeInput.focus();
          },
          " cs-btn--sm cs-btn--danger",
          { id: "cs-cf-remove" },
        ),
      );
    }
    panel.append(
      relay,
      ...testLine(
        tests.home === undefined || tests.home === "running" || !tests.home.ok
          ? tests.home
          : undefined,
      ),
      facts,
      after,
    );
    if (removeOpen && run === undefined) {
      const box = el("div", "cs-steps cs-steps--after");
      const s = el("div", "cs-step cs-step--wide");
      const body = el("div");
      const lead = el("div", "cs-sd", T.removeNeedsKey);
      const field = el("div", "cs-field");
      field.append(
        removeInput,
        btn(T.removeRelay, startRemove, " cs-btn--danger", { id: "cs-cf-remove-go" }),
        btn(
          T.cancel,
          () => {
            removeOpen = false;
            removeInput.value = "";
            render();
          },
          " cs-btn--ghost",
        ),
      );
      const keyRow = el("div", "cs-row cs-after");
      keyRow.append(
        btn(
          T.createKey,
          () => {
            if (info !== undefined) open(info.token.url);
          },
          " cs-btn--sm",
        ),
      );
      body.append(lead, field, keyRow);
      s.append(el("span", "cs-num", "!"), body);
      box.append(s);
      panel.append(box);
    }
    return panel;
  };

  const ruleLines = (host: string, port: number): string[] => [
    // Tailscale "grants" syntax (the policy editor rejects the legacy ACL "action" form there).
    `{"src": ["autogroup:member"], "dst": ["*"], "ip": ["*"]},`,
    `{"src": ["autogroup:shared"], "dst": ["${host}"], "ip": ["tcp:${port}", "udp:*"]},`,
  ];

  const tsRunningPanel = (ts: { ip: string; port: number; hostname?: string }): HTMLElement => {
    const panel = el("div", "cs-panel");
    panel.id = "cs-ts-running";
    const relay = el("div", "cs-relay");
    const dot = el("span", "cs-livedot");
    dot.setAttribute("aria-hidden", "true");
    const mid = el("div", "cs-grow");
    const addr = el("div", "cs-addr");
    addr.append(bdi(`${ts.ip}:${ts.port}`));
    const meta = el("div", "cs-meta");
    const host = ts.hostname === undefined ? undefined : cleanText(ts.hostname, MAX_NAME_CHARS);
    const parts = T.tsRunningMeta(host);
    parts.forEach((p, i) => {
      if (i % 2 === 1) meta.append(bdi(p, "mono"));
      else meta.append(p);
    });
    mid.append(addr, meta);
    relay.append(
      dot,
      mid,
      btn(T.test, testHome, " cs-btn--sm", {
        disabled: tests.home === "running",
        id: "cs-ts-test",
      }),
    );
    const steps = el("div", "cs-steps cs-steps--after");
    steps.append(
      step(
        1,
        T.tsStep1,
        rich(T.tsStep1Note),
        btn(T.openTailscale, () => open(LINKS.tailscaleAdmin)),
      ),
    );
    // dst is always the IP (a machine name is valid there only when the policy defines it in
    // `hosts`); the Mac's name goes in the comment so the person knows which machine it is.
    const lines = ruleLines(ts.ip, ts.port);
    const comment = T.ruleComment(host);
    const s2 = el("div", "cs-step");
    const mid2 = el("div");
    const t2 = el("div", "cs-t");
    t2.append(T.tsStep2, el("span", "cs-rec cs-rec--warn", T.recommended));
    const fold = el("details", "cs-fold cs-fold--rule");
    fold.open = ruleOpen;
    fold.addEventListener("toggle", () => {
      ruleOpen = fold.open;
    });
    const sum = el("summary");
    sum.append(ICON.caret(), document.createTextNode(T.showRule));
    const pre = el("pre", "cs-rule");
    pre.id = "cs-ts-rule";
    pre.append(el("span", "cs-c", comment), `\n${lines.join("\n")}`);
    fold.append(sum, pre);
    mid2.append(t2, el("div", "cs-sd", T.tsStep2Note), fold);
    s2.append(
      el("span", "cs-num", "2"),
      mid2,
      copyBtn("rule", () => `${comment}\n${lines.join("\n")}`, T.copyRule, "", "cs-ts-copy-rule"),
    );
    steps.append(s2);
    const callout = el("div", "cs-callout cs-callout--warn");
    callout.append(ICON.warning(), el("span", undefined, T.ruleWarning));
    panel.append(relay, ...testLine(tests.home), steps, callout);
    return panel;
  };

  const tsMissingPanel = (): HTMLElement => {
    const panel = el("div", "cs-panel");
    panel.id = "cs-ts-missing";
    const row = el("div", "cs-row");
    if (tsCheck === "checking") {
      const spin = el("span", "cs-spinner");
      spin.setAttribute("aria-hidden", "true");
      row.append(spin, el("div", "cs-grow cs-muted", T.chip.checking));
      panel.append(row);
      return panel;
    }
    // Arrowed onto, not chosen yet: offer the switch rather than claim Tailscale is down.
    if (tsCheck === undefined && active() !== "tailscale") {
      row.append(
        chip("off", T.chip.notSetUp),
        el("div", "cs-grow cs-muted", T.tsUseNote),
        btn(T.tsUse, checkTailscale, " cs-btn--primary", { id: "cs-ts-use" }),
      );
      panel.append(row);
      return panel;
    }
    const busy =
      (tsCheck !== undefined && tsCheck.tailscale?.state === "port-busy"
        ? tsCheck.tailscale
        : undefined) ?? (info?.tailscale.state === "port-busy" ? info.tailscale : undefined);
    if (busy !== undefined && busy.state === "port-busy") {
      row.append(
        chip("warn", T.tsPortBusy(busy.port)),
        el("div", "cs-grow cs-muted", T.tsPortBusyNote),
        btn(T.checkAgain, checkTailscale, " cs-btn--primary", { id: "cs-ts-check" }),
      );
    } else {
      row.append(
        chip("off", T.tsNotRunning),
        el("div", "cs-grow cs-muted", T.tsNotRunningNote),
        btn(T.getTailscale, () => open(LINKS.tailscaleDownload)),
        btn(T.checkAgain, checkTailscale, " cs-btn--primary", { id: "cs-ts-check" }),
      );
    }
    panel.append(row);
    return panel;
  };

  const customPanel = (): HTMLElement => {
    const panel = el("div", "cs-panel");
    panel.id = "cs-custom";
    const field = el("div", "cs-field");
    field.append(
      customInput,
      btn(
        T.test,
        () => {
          tests.custom = "running";
          customError = undefined;
          render();
          api.collabTestRelay({ url: customInput.value }).then(
            (r) => {
              tests.custom = r;
              render();
            },
            () => {
              tests.custom = { ok: false, reason: "refused" };
              render();
            },
          );
        },
        "",
        { disabled: tests.custom === "running", id: "cs-custom-test" },
      ),
      btn(
        T.save,
        () => {
          customError = undefined;
          customSaved = false;
          void switchTo({ network: "custom", rendezvousUrl: customInput.value }).then((r) => {
            if (r.ok) {
              customSaved = true;
              customDirty = false;
            } else {
              customError = switchError ?? errorText(r.code);
              switchError = undefined;
            }
            render();
          });
        },
        " cs-btn--primary",
        { id: "cs-custom-save" },
      ),
    );
    const t = el("div", "cs-t cs-strong", T.relayAddress);
    panel.append(
      t,
      el("div", "cs-sd cs-muted", T.relayAddressNote),
      field,
      ...testLine(tests.custom),
    );
    if (customSaved) panel.append(el("div", "cs-reach", T.saved));
    if (customError !== undefined) panel.append(el("div", "cs-error", customError));
    return panel;
  };

  const panelKey = (): string => {
    const m = method();
    return JSON.stringify({
      m,
      a: active(),
      run,
      removeOpen,
      tsCheck,
      tests,
      customSaved,
      customError,
      signedIn: status?.state === "signed-in",
      // Only what the shown panel draws: a push about anything else must not redraw it (and
      // blur a half-typed key or address).
      ...(m === "cloudflare"
        ? { relayUrl: info?.relayUrl, cf: info?.cloudflare, token: info?.token }
        : {}),
      ...(m === "tailscale" ? { ts: info?.tailscale } : {}),
    });
  };

  const panel = (): Node[] => {
    if (info === undefined) return [];
    const m = method();
    if (m === "cloudflare") {
      if (run?.kind === "setup") return [runPanel(run)];
      if (run?.kind === "remove") return [runPanel(run)];
      if (active() === "cloudflare" && info.relayUrl !== undefined) return [cfConnectedPanel()];
      return [cfSetupPanel()];
    }
    if (m === "tailscale") {
      if (
        tsCheck !== "checking" &&
        active() === "tailscale" &&
        info.tailscale.state === "running"
      ) {
        return [tsRunningPanel(info.tailscale)];
      }
      return [tsMissingPanel()];
    }
    return [customPanel()];
  };

  /** Checked is the method in use; the card shown (arrow keys, or a click on one that is not
   *  ready) is only "previewing", and holds the roving tab stop. */
  const updateChoices = (): void => {
    const m = method();
    const a = active();
    for (const [k, b] of choiceButtons) {
      const on = k === a;
      b.classList.toggle("cs-choice--on", on);
      b.classList.toggle("cs-choice--previewing", k === m && !on);
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = k === m ? 0 : -1;
    }
  };

  // --- availability, blocked, advanced ----------------------------------------------------------
  const switchButton = (id: string, labelledBy: string, on: boolean, onClick: () => void) => {
    const s = el("button", "cs-switch");
    s.type = "button";
    s.id = id;
    s.setAttribute("role", "switch");
    s.setAttribute("aria-checked", String(on));
    s.setAttribute("aria-labelledby", labelledBy);
    s.addEventListener("click", onClick);
    return s;
  };

  const toggleRow = (
    labelId: string,
    title: string,
    desc: string,
    sw: HTMLElement,
    extra = "",
  ): HTMLElement => {
    const row = el("div", `cs-toggle-row${extra}`);
    const tx = el("div", "cs-grow");
    const t = el("div", "cs-t", title);
    t.id = labelId;
    tx.append(t, el("div", "cs-td", desc));
    row.append(tx, sw);
    return row;
  };

  /** My status and its message, and the same dialog the avatar menu opens. */
  const statusRow = (): HTMLElement => {
    const S = MESSAGES.statusUi(PRIMARY_LANGUAGE);
    const mine = myStatus();
    const row = el("div", "cs-toggle-row cs-status-row");
    const tx = el("div", "cs-grow");
    const t = el("div", "cs-t", S.current);
    const now = el("div", "cs-td cs-status-now");
    const shown = mine?.shown ?? "available";
    now.append(
      statusIcon(shown),
      el("span", "", S.line(statusLabel(shown), messageText(mine?.message))),
    );
    tx.append(t, now);
    row.append(
      tx,
      btn(S.change, () => openStatusDialog(), " cs-btn--sm", { id: "settings-collab-status" }),
    );
    return row;
  };

  const availability = (): Node[] => [
    statusRow(),
    toggleRow(
      "cs-dnd-label",
      T.dnd,
      T.dndNote,
      switchButton("settings-collab-dnd", "cs-dnd-label", dnd, () => {
        const on = !dnd;
        dnd = on;
        render();
        api
          .callSetDnd({ on })
          .then((s) => announceDnd(s.dnd))
          .catch(() => {
            dnd = !on;
            pageError = T.dndFailed;
            render();
          });
      }),
    ),
  ];

  const blockedList = (): Node[] => {
    const blocked = contacts.filter((c) => c.state === "blocked");
    if (blocked.length === 0) return [el("div", "cs-empty", T.noBlocked)];
    const list = el("div", "cs-people");
    for (const c of blocked) {
      const row = el("div", "cs-person");
      const who = el("div", "cs-grow");
      const n = el("div", "cs-n");
      n.append(bdi(`@${cleanText(c.displayLogin, MAX_LOGIN_CHARS)}`));
      who.append(n, el("div", "cs-s", T.historyKept));
      row.append(
        avatar(c.login, c.name === undefined ? {} : { name: c.name }),
        who,
        btn(
          T.unblock,
          () => {
            api.collabUnblock({ login: c.login }).catch(() => {
              pageError = T.unblockFailed;
              render();
            });
          },
          " cs-btn--sm",
        ),
      );
      list.append(row);
    }
    return [list];
  };

  const advanced = (): Node[] => [
    toggleRow(
      "cs-guard-label",
      T.guard,
      T.guardNote,
      switchButton("cs-guard", "cs-guard-label", info?.allowGuard === true, () => {
        const on = !(info?.allowGuard === true);
        api.collabSetGuard({ on }).then(
          (r) => {
            if (r.ok) info = r.info;
            else pageError = errorText(r.code);
            render();
          },
          () => {
            pageError = T.saveFailed;
            render();
          },
        );
      }),
      " cs-toggle-row--fold",
    ),
  ];

  /** The connected relay's dot follows the home socket without redrawing the panel. */
  const updateLiveDot = (): void => {
    const dot = root.querySelector<HTMLElement>("#cs-cf-connected .cs-livedot");
    if (dot !== null) dot.classList.toggle("cs-livedot--warn", info?.home !== "ready");
  };

  // --- render -----------------------------------------------------------------------------------
  const regions = [
    region(restartHost, () => JSON.stringify(info?.githubApp ?? null), restartBanner),
    region(
      pageErrorHost,
      () => JSON.stringify([pageError, notice]),
      () => [
        ...(notice === undefined ? [] : [el("div", "cs-callout cs-callout--warn", notice)]),
        ...(pageError === undefined ? [] : [el("div", "cs-error", pageError)]),
      ],
    ),
    region(idCard.chipHost, () => JSON.stringify(status ?? null), identityChip),
    region(idBody, () => JSON.stringify([status ?? null, identityError, appKnown()]), identityBody),
    region(
      appBox,
      () => JSON.stringify([info?.githubApp ?? null, appError]),
      () => {
        appFoldParts();
        return [appText, appField, appErrorHost];
      },
    ),
    region(
      netCard.chipHost,
      () =>
        JSON.stringify([
          active(),
          run?.kind,
          run?.failure !== undefined,
          tsCheck,
          status?.state,
          info,
        ]),
      netChip,
    ),
    region(panelHost, panelKey, panel),
    region(
      switchErrorHost,
      () => switchError ?? "",
      () => (switchError === undefined ? [] : [el("div", "cs-error", switchError)]),
    ),
    region(avCard.body, () => `${dnd}|${JSON.stringify(myStatus() ?? null)}`, availability),
    region(
      blCard.body,
      () => JSON.stringify(contacts.filter((c) => c.state === "blocked")),
      blockedList,
    ),
    region(advRowHost, () => String(info?.allowGuard === true), advanced),
  ];

  const discovery = mountDiscoverySetting(discoveryHost, api, {
    login: () => (status?.state === "signed-in" ? status.login : undefined),
    open: (url) => open(url),
    copy: (text) => copy("disc-code", text),
  });

  function render(): void {
    if (disposed) return;
    for (const r of regions) r();
    discovery.render();
    updateChoices();
    updateLiveDot();
    updatePip();
    if (!appFoldDecided && status !== undefined && info !== undefined) {
      appFoldDecided = true;
      // No app to sign in with: the field is the way forward, so it starts open.
      if (!appKnown()) {
        appFold.open = true;
      }
    }
  }

  const onRelay = (event: CollabRelayEvent): void => {
    if (disposed) return;
    if (event.type === "setup" || event.type === "remove") {
      if (run === undefined || run.kind !== event.type) run = { kind: event.type, steps: {} };
      run.steps[event.progress.step] = {
        state: event.progress.state,
        ...(event.progress.detail === undefined ? {} : { detail: event.progress.detail }),
      };
      if (event.type === "setup") selected = "cloudflare";
    } else if (event.type === "choose-account") {
      if (run !== undefined) run.accounts = event.accounts;
    } else if (event.type === "tailscale") {
      if (info !== undefined) info = { ...info, tailscale: event.status };
    } else refreshInfo();
    render();
  };

  const apply = (update: CollabUpdate): void => {
    if (disposed) return;
    if ("contacts" in update) contacts = update.contacts;
    else if ("requests" in update || "presence" in update) return;
    else {
      status = update;
      // The home socket's state rides on status pushes.
      refreshInfo();
    }
    render();
  };

  const readDnd = (): void => {
    api
      .callStatus()
      .then((s) => {
        if (disposed) return;
        dnd = s.dnd;
        render();
      })
      .catch(() => undefined);
  };
  const onDnd = (e: Event): void => {
    dnd = (e as CustomEvent<boolean>).detail === true;
    render();
  };
  document.addEventListener(DND_EVENT, onDnd);
  const stopStatus = onStatusChange(() => {
    if (!disposed) render();
  });

  api.onCollab(apply);
  api.onCollabRelay(onRelay);
  // Only a finished call can follow a DND change made elsewhere (the top bar announces its own).
  api.onCall((event) => {
    if (event.type === "ended" || event.type === "history") readDnd();
  });
  render();
  api
    .collabStatus()
    .then(apply)
    .catch(() => {
      pageError = T.statusFailed;
      render();
    });
  api
    .collabContacts()
    .then((list) => apply({ contacts: list }))
    .catch(() => undefined);
  refreshInfo();
  readDnd();

  return () => {
    disposed = true;
    discovery.dispose();
    tokenInput.value = "";
    removeInput.value = "";
    document.removeEventListener(DND_EVENT, onDnd);
    stopStatus();
    pip.remove();
  };
}
