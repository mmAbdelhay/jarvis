// Me, at the end of the top bar (design/collab/beta2/collab-settings.html, statuses.html): my
// avatar with my status dot, and the account menu it opens — my status message, the statuses
// (Available … Out of office), Set status message…, Reset status, my device key, Add person,
// Collaboration settings, View on GitHub and Sign out. Signed out, a "Sign in" chip stands in its
// place. Statuses go through status-ui.ts (status:set); Do not disturb is the same preference the
// Settings switch flips, and status-ui announces DND_EVENT when it changes.
//
// Mount ONCE: on* pushes cannot be unsubscribed. The menu sits outside the topbar (which clips
// overflow) and holds the hosted page off screen while open, since a native view paints over DOM.
// Logins, names and keys come from GitHub: textContent only, through cleanText, in <bdi>.
import type { CollabStatus, CollabUpdate } from "../src/core/collab-service.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { cleanText } from "./collab-text.js";
import { avatar, bdi } from "./collab-ui.js";
import type { ChosenStatus } from "../src/core/collab-status.js";
import { DND_EVENT } from "./dnd.js";
import { holdMachineView } from "./machine-switcher.js";
import { openStatusDialog } from "./status-dialog.js";
import {
  choiceLabel,
  initStatusStore,
  messageText,
  myStatus,
  onStatusChange,
  paintDot,
  refreshStatus,
  setStatus,
  statusIcon,
  statusLabel,
} from "./status-ui.js";
import { setHostedOverlay } from "./views.js";

type Api = Pick<
  RendererApi,
  | "collabStatus"
  | "collabSignIn"
  | "collabSignOut"
  | "onCollab"
  | "plansOpenLink"
  | "collabMyAvatar"
  | "statusGet"
  | "statusSet"
  | "onStatus"
>;

/** The menu's statuses, in the design's order, with their hints. */
const MENU_STATUSES: readonly ChosenStatus[] = [
  "available",
  "busy",
  "dnd",
  "brb",
  "away",
  "offline",
  "ooo",
];

export type AccountMenuOptions = {
  /** Opens the existing Add person dialog. */
  onAddPerson(): void;
  /** Shows Settings → Collaboration. */
  onOpenSettings(): void;
  language?: "ar" | "en";
};

export type AccountMenu = { isOpen(): boolean; close(): void };

/** The overlay hold name in views.ts. */
export const ACCOUNT_MENU_HOLD = "account-menu";

const MAX_LOGIN_CHARS = 64;
const MAX_NAME_CHARS = 80;
const MAX_FP_CHARS = 300;
const COPIED_MS = 1500;

/** "SHA256:Xk3fAbCd…pL9Q": enough to recognise, the whole value is in the title and on Copy. */
export function shortFingerprint(fp: string): string {
  if (fp.length <= 20) return fp;
  const colon = fp.indexOf(":");
  const head = colon >= 0 && colon < 12 ? colon + 5 : 8;
  return `${fp.slice(0, head)}…${fp.slice(-4)}`;
}

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** The profile page, or undefined for anything that is not a GitHub login. */
export function githubProfileUrl(login: string): string | undefined {
  return GITHUB_LOGIN.test(login) ? `https://github.com/${login}` : undefined;
}

export function mountAccountMenu(api: Api, opts: AccountMenuOptions): AccountMenu | undefined {
  const $ = (id: string): HTMLElement | null => document.getElementById(id);
  const button = $("account-button");
  const menu = $("account-menu");
  const chip = $("signin-chip");
  if (button === null || menu === null || chip === null) return undefined;
  const T = MESSAGES.accountMenuUi(opts.language ?? PRIMARY_LANGUAGE);
  const avatarSlot = $("account-avatar");
  const dot = $("account-dot");
  const menuAvatar = $("account-menu-avatar");
  const name = $("account-name");
  const loginEl = $("account-login");
  const verified = $("account-verified");
  const fpEl = $("account-fp");
  const copyBtn = $("account-copy-key");
  const group = $("account-status-group");
  const msgChip = $("account-msg");
  const msgText = $("account-msg-text");
  const msgClear = $("account-msg-clear");
  const setMessage = $("account-set-message");
  const resetStatus = $("account-reset-status");
  const S = MESSAGES.statusUi(opts.language ?? PRIMARY_LANGUAGE);
  const addPerson = $("account-add-person");
  const settings = $("account-settings");
  const github = $("account-github");
  const signOut = $("account-sign-out");
  const copyStatus = $("account-copy-status");

  let status: CollabStatus | undefined;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  /** My GitHub photo (a data: URL from main), and which avatarUrl it was asked for. */
  let photo: string | undefined;
  let photoFor: string | undefined;

  // Static copy: index.html carries the English defaults.
  const setText = (id: string, text: string): void => {
    const node = $(id);
    if (node !== null) node.textContent = text;
  };
  menu.setAttribute("aria-label", T.menu);
  setText("account-status-label", T.status);
  setText("account-set-message-label", S.setMessage);
  setText("account-reset-status-label", S.reset);
  msgClear?.setAttribute("aria-label", S.clearMessage);
  if (msgClear !== null) msgClear.title = S.clearMessage;
  // The status rows: one menuitemradio each, its icon and its hint (Busy, Do not disturb).
  const rows = new Map<ChosenStatus, HTMLButtonElement>();
  for (const st of MENU_STATUSES) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "account-mi";
    row.id = `account-status-${st}`;
    row.setAttribute("role", "menuitemradio");
    row.setAttribute("aria-checked", "false");
    row.tabIndex = -1;
    const label = document.createElement("span");
    label.textContent = choiceLabel(st);
    row.append(statusIcon(st), label);
    const hint = st === "busy" ? S.busyHint : st === "dnd" ? S.dndHint : undefined;
    if (hint !== undefined) {
      const k = document.createElement("span");
      k.className = "account-k";
      k.textContent = hint;
      row.append(k);
    }
    row.append(checkIcon(14, 2.6, "account-check"));
    row.addEventListener("click", () => pick(st));
    rows.set(st, row);
    group?.append(row);
  }
  setText("account-key-label", T.deviceKey);
  setText("account-add-person-label", T.addPerson);
  setText("account-settings-label", T.settings);
  setText("account-github-label", T.github);
  setText("account-sign-out-label", T.signOut);
  setText("signin-chip-label", T.signIn);
  chip.setAttribute("aria-label", T.signInLabel);
  chip.title = T.signInLabel;
  if (copyBtn !== null) {
    copyBtn.textContent = T.copy;
    copyBtn.setAttribute("aria-label", T.copyKey);
  }
  const statusbar = $("statusbar");
  statusbar?.setAttribute("aria-label", T.statusBar);

  const items = (): HTMLElement[] =>
    [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')].filter(
      (item) =>
        !item.hidden &&
        // The message chip's ✕ hides with its chip.
        (item.parentElement?.closest("[hidden]") ?? menu) === menu &&
        !(item as HTMLButtonElement).disabled,
    );

  const isOpen = (): boolean => !menu.hidden;

  const place = (): void => {
    const rect = button.getBoundingClientRect();
    const rtl = document.documentElement.dir === "rtl";
    menu.style.top = `${Math.round(rect.bottom)}px`;
    if (rtl) {
      menu.style.left = `${Math.round(rect.left)}px`;
      menu.style.right = "auto";
    } else {
      menu.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;
      menu.style.left = "auto";
    }
  };

  const focusItem = (index: number): void => {
    const list = items();
    if (list.length === 0) return;
    list[(index + list.length) % list.length]?.focus();
  };

  const open = (focus: "first" | "last"): void => {
    if (isOpen() || status?.state !== "signed-in") return;
    render();
    place();
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    setHostedOverlay(ACCOUNT_MENU_HOLD, true);
    holdMachineView(ACCOUNT_MENU_HOLD, true);
    focusItem(focus === "first" ? 0 : -1);
  };

  const close = (returnFocus: boolean): void => {
    if (!isOpen()) return;
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    setHostedOverlay(ACCOUNT_MENU_HOLD, false);
    holdMachineView(ACCOUNT_MENU_HOLD, false);
    if (returnFocus && !button.hidden) button.focus();
  };

  /** The shown status, said aloud ("Away, automatically, after 10 minutes idle"). */
  const spokenStatus = (): string => {
    const mine = myStatus();
    if (mine === undefined) return S.available;
    const auto =
      mine.auto === "idle" ? `, ${S.autoIdle}` : mine.auto === "call" ? `, ${S.autoCall}` : "";
    return `${statusLabel(mine.shown)}${auto}`;
  };

  const render = (): void => {
    const s = status;
    const signedIn = s?.state === "signed-in";
    button.hidden = !signedIn;
    // Nothing until the first answer: a chip that flips to an avatar a moment later is noise.
    chip.hidden = s === undefined || signedIn;
    const mine = myStatus();
    if (dot !== null) paintDot(dot, mine?.shown ?? "available", "account-dot");
    for (const [st, row] of rows) {
      row.setAttribute("aria-checked", String((mine?.chosen ?? "available") === st));
    }
    const msg = messageText(mine?.message);
    if (msgChip !== null) msgChip.hidden = msg === "";
    if (msgText !== null) msgText.textContent = msg;
    if (s?.state !== "signed-in") {
      close(false);
      button.removeAttribute("title");
      return;
    }
    const login = cleanText(s.login, MAX_LOGIN_CHARS);
    const display = s.name !== undefined ? cleanText(s.name, MAX_NAME_CHARS) : "";
    const art = (): HTMLElement =>
      withPhoto(avatar(login, display === "" ? {} : { name: display }), photo);
    avatarSlot?.replaceChildren(art());
    menuAvatar?.replaceChildren(art());
    button.setAttribute("aria-label", T.button(login, spokenStatus()));
    if (name !== null) name.replaceChildren(bdi(display === "" ? `@${login}` : display));
    loginEl?.replaceChildren(bdi(`@${login}`));
    if (loginEl !== null) loginEl.hidden = display === "";
    if (verified !== null) {
      verified.classList.toggle("account-verified--warn", !s.keyPublished);
      verified.replaceChildren();
      if (s.keyPublished) verified.append(checkIcon(12, 3));
      verified.append(document.createTextNode(s.keyPublished ? T.verified : T.notPublished));
    }
    if (fpEl !== null) {
      const fp = cleanText(s.fp, MAX_FP_CHARS);
      fpEl.replaceChildren(bdi(shortFingerprint(fp)));
      fpEl.title = fp;
    }
    if (github !== null) github.hidden = githubProfileUrl(s.login) === undefined;
  };

  // Asked once per avatarUrl; main caches it (memory and disk), so this is cheap and works offline.
  const loadPhoto = (): void => {
    const s = status;
    if (s?.state !== "signed-in") {
      photo = undefined;
      photoFor = undefined;
      return;
    }
    if (photoFor === s.avatarUrl) return;
    photoFor = s.avatarUrl;
    photo = undefined;
    const asked = s.avatarUrl;
    api
      .collabMyAvatar()
      .then((url) => {
        if (photoFor !== asked) return;
        photo = typeof url === "string" && isImageDataUrl(url) ? url : undefined;
        render();
      })
      .catch(() => undefined);
  };

  /** A status row: Out of office opens the dialog (its end date and reply); the others apply
   *  at once and keep the menu open, so the check visibly moves. */
  const pick = (st: ChosenStatus): void => {
    if (st === "ooo") {
      close(false);
      openStatusDialog("ooo");
      return;
    }
    if (myStatus()?.chosen === st) return;
    setStatus({ status: st }).catch(() => undefined);
  };

  // --- the avatar and the chip ---
  button.addEventListener("click", () => {
    if (isOpen()) close(true);
    else open("first");
  });
  button.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    open(event.key === "ArrowDown" ? "first" : "last");
  });
  chip.addEventListener("click", () => {
    // The device code and anything that stops sign-in (no client id) show on the settings page.
    opts.onOpenSettings();
    if (status?.state === "signed-out") {
      api
        .collabSignIn()
        .then((next) => {
          status = next;
          loadPhoto();
          render();
        })
        .catch(() => undefined);
    }
  });

  // --- the menu ---
  menu.addEventListener("keydown", (event) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusItem(at + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        focusItem(at < 0 ? -1 : at - 1);
        break;
      case "Home":
        event.preventDefault();
        focusItem(0);
        break;
      case "End":
        event.preventDefault();
        focusItem(-1);
        break;
      case "Tab":
        // Focus goes back to the avatar first, so Tab carries on from there.
        close(true);
        break;
    }
  });
  // Esc anywhere while it is open (focus may have left the menu without closing it).
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !isOpen() || !menu.isConnected) return;
    event.preventDefault();
    close(true);
  });
  document.addEventListener("pointerdown", (event) => {
    if (!isOpen()) return;
    const target = event.target as Node | null;
    if (target !== null && (menu.contains(target) || button.contains(target))) return;
    close(false);
  });
  window.addEventListener("blur", () => close(false));
  window.addEventListener("resize", () => close(false));

  setMessage?.addEventListener("click", () => {
    close(false);
    openStatusDialog();
  });
  resetStatus?.addEventListener("click", () => {
    setStatus({ reset: true }).catch(() => undefined);
  });
  msgClear?.addEventListener("click", () => {
    const mine = myStatus();
    if (mine === undefined) return;
    setStatus({ status: mine.chosen, message: null, until: null }).catch(() => undefined);
    // The chip goes; focus moves to the first status row.
    focusItem(0);
  });
  copyBtn?.addEventListener("click", () => {
    if (status?.state !== "signed-in") return;
    const done = (): void => {
      copyBtn.textContent = T.copied;
      // Said aloud too: the button's own text change is not announced.
      if (copyStatus !== null) copyStatus.textContent = T.copied;
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => {
        copyBtn.textContent = T.copy;
        if (copyStatus !== null) copyStatus.textContent = "";
      }, COPIED_MS);
    };
    try {
      navigator.clipboard.writeText(status.fp).then(done, () => undefined);
    } catch {
      // No clipboard in this context; the full key is still in the row's title.
    }
  });
  addPerson?.addEventListener("click", () => {
    close(false);
    opts.onAddPerson();
  });
  settings?.addEventListener("click", () => {
    close(false);
    opts.onOpenSettings();
  });
  github?.addEventListener("click", () => {
    const url = status?.state === "signed-in" ? githubProfileUrl(status.login) : undefined;
    close(true);
    if (url !== undefined) void Promise.resolve(api.plansOpenLink(url)).catch(() => undefined);
  });
  signOut?.addEventListener("click", () => {
    close(true);
    api.collabSignOut().catch(() => undefined);
  });

  // --- state ---
  // The Settings switch flips Do not disturb: read the status again (its push follows too).
  document.addEventListener(DND_EVENT, () => refreshStatus());
  initStatusStore(api);
  onStatusChange(render);
  api.onCollab((update: CollabUpdate) => {
    if (!("state" in update)) return;
    const was = status?.state;
    status = update;
    if (was !== update.state) refreshStatus();
    loadPhoto();
    render();
  });

  render();
  api
    .collabStatus()
    .then((s) => {
      status = s;
      loadPhoto();
      render();
    })
    .catch(() => undefined);

  return { isOpen, close: () => close(false) };
}

/** Only a data: image is ever put in an <img> here (the CSP allows nothing else anyway). */
export function isImageDataUrl(url: string): boolean {
  return /^data:image\/(?:png|jpeg|webp);base64,/.test(url);
}

/** The photo over the tinted initials, which stay underneath as the fallback: an image that
 *  fails to decode removes itself. */
export function withPhoto(art: HTMLElement, photo: string | undefined): HTMLElement {
  if (photo === undefined) return art;
  const img = document.createElement("img");
  img.className = "collab-av-img";
  img.alt = "";
  img.decoding = "async";
  img.addEventListener("error", () => img.remove());
  img.src = photo;
  art.append(img);
  return art;
}

function checkIcon(size: number, stroke: number, className?: string): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  if (className !== undefined) svg.setAttribute("class", className);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", String(stroke));
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M5 12l5 5L20 7");
  svg.append(path);
  return svg;
}
