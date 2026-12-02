// Settings → Collaboration → Your identity → "Let people find me on GitHub"
// (design/collab/beta2/github-friends.html): the switch, the published card (gist link, View,
// Update now), and the "Allow on GitHub" callout with its device-flow code.
//
// Built into a host collab-settings.ts gives it; redrawn only when what it shows changed.
import type { DiscoveryStatus } from "../src/core/collab-discovery.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { cleanText } from "./collab-text.js";

export type DiscoverySettingApi = Pick<
  RendererApi,
  | "collabDiscovery"
  | "collabSetDiscoverable"
  | "collabDiscoveryAllow"
  | "collabDiscoveryCancel"
  | "collabDiscoveryUpdate"
  | "onCollabGithub"
>;

const T = () => MESSAGES.githubFriendsUi(PRIMARY_LANGUAGE);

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

function button(label: string, onClick: () => void, variant = ""): HTMLButtonElement {
  const b = el("button", `cs-btn${variant}`, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

/** `gist.github.com/alice/abc…`: the page without its scheme. */
function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//, "");
}

export function mountDiscoverySetting(
  host: HTMLElement,
  api: DiscoverySettingApi,
  ctx: {
    /** The signed-in login, or undefined (the row is only shown signed in). */
    login(): string | undefined;
    open(url: string): void;
    copy(text: string): void;
  },
): { render(): void; dispose(): void } {
  let status: DiscoveryStatus | undefined;
  let busy = false;
  let failed = false;
  let disposed = false;
  let last: string | undefined;

  const run = (call: () => Promise<DiscoveryStatus>): void => {
    if (busy) return;
    busy = true;
    failed = false;
    render();
    call().then(
      (s) => {
        busy = false;
        if (disposed) return;
        status = s;
        render();
      },
      () => {
        busy = false;
        if (disposed) return;
        failed = true;
        render();
      },
    );
  };

  function build(login: string, s: DiscoveryStatus): Node[] {
    const t = T();
    const on = s.on;
    const row = el("div", "cs-toggle-row cs-disc");
    const text = el("div", "cs-grow");
    const title = el("div", "cs-t", t.findTitle);
    title.id = "cs-disc-label";
    text.append(title, el("div", "cs-td", t.findBody));

    if (s.state === "published" && s.gistUrl !== undefined) {
      const pub = el("div", "cs-disc-pub");
      const url = cleanText(s.gistUrl, 300);
      const code = el("code");
      const b = el("bdi", undefined, shortUrl(url));
      code.append(b);
      pub.append(
        el("span", "cs-disc-pill", t.published),
        code,
        button(
          t.view,
          () => {
            // Only our gist's page: nothing else is opened from what GitHub answered.
            if (url.startsWith("https://gist.github.com/")) ctx.open(url);
          },
          " cs-btn--sm cs-btn--ghost",
        ),
        button(
          t.updateNow,
          () => run(() => api.collabDiscoveryUpdate()),
          " cs-btn--sm cs-btn--ghost",
        ),
      );
      pub.id = "cs-disc-published";
      text.append(pub);
    } else if (s.state === "publishing") {
      const pub = el("div", "cs-disc-pub");
      const spin = el("span", "cs-spinner");
      spin.setAttribute("aria-hidden", "true");
      pub.append(spin, el("span", "cs-grow", t.publishing));
      text.append(pub);
    } else if (s.state === "needs-permission") {
      const callout = el("div", "cs-callout cs-callout--warn cs-disc-perm");
      callout.id = "cs-disc-perm";
      const allow = button(
        t.allow,
        () => run(() => api.collabDiscoveryAllow()),
        " cs-btn--primary",
      );
      allow.id = "cs-disc-allow";
      allow.disabled = busy;
      const body = el("div", "cs-grow");
      const removing = s.error === "remove-permission";
      body.append(el("div", undefined, removing ? t.permissionRemove : t.permission));
      if (s.error !== undefined && !removing)
        body.append(el("div", "cs-callout-detail", t.errors(s.error, login)));
      callout.append(el("span", "cs-disc-warn", "⚠"), body, allow);
      callout.firstElementChild?.setAttribute("aria-hidden", "true");
      text.append(callout);
    } else if (s.state === "authorizing" && s.userCode !== undefined) {
      const box = el("div", "cs-codebox cs-disc-code");
      const left = el("div");
      left.append(el("div", "cs-codebox-l", t.enterCode));
      const code = el("div", "cs-code");
      code.append(el("bdi", undefined, s.userCode));
      code.id = "cs-disc-device-code";
      left.append(code);
      const uri = s.verificationUri ?? "";
      const userCode = s.userCode;
      box.append(
        left,
        el("div", "cs-grow"),
        button(t.copyCode, () => ctx.copy(userCode), ""),
        button(
          t.openDevice(shortUrl(uri)),
          () => {
            if (/^https:\/\//.test(uri)) ctx.open(uri);
          },
          " cs-btn--primary",
        ),
      );
      const wait = el("div", "cs-row cs-wait");
      const spin = el("span", "cs-spinner");
      spin.setAttribute("aria-hidden", "true");
      wait.append(
        spin,
        el("span", "cs-grow", t.waiting),
        button(t.cancel, () => run(() => api.collabDiscoveryCancel()), " cs-btn--ghost cs-btn--sm"),
      );
      text.append(box, wait);
    } else if (s.state === "error") {
      // Shown with the switch off too: a card that could not be taken down must be said.
      const who = s.error === "other-account" && s.cardLogin !== undefined ? s.cardLogin : login;
      const err = el("div", "cs-error", t.errors(s.error ?? "github", cleanText(who, 39)));
      err.setAttribute("role", "alert");
      text.append(err);
      if (s.error !== "no-relay" && s.error !== "insecure-relay" && s.error !== "other-account") {
        text.append(
          button(
            t.updateNow,
            () => run(() => api.collabDiscoveryUpdate()),
            " cs-btn--sm cs-disc-retry",
          ),
        );
      }
    }
    if (failed) {
      const err = el("div", "cs-error", t.failed);
      err.setAttribute("role", "alert");
      text.append(err);
    }

    const sw = el("button", "cs-switch");
    sw.type = "button";
    sw.id = "cs-discoverable";
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-checked", String(on));
    sw.setAttribute("aria-labelledby", "cs-disc-label");
    sw.disabled = busy;
    sw.addEventListener("click", () => run(() => api.collabSetDiscoverable({ on: !on })));
    row.append(text, sw);
    const sep = el("div", "cs-disc-sep");
    return [sep, row];
  }

  function render(): void {
    if (disposed) return;
    const login = ctx.login();
    const sig = JSON.stringify([login ?? null, status ?? null, busy, failed]);
    if (sig === last) return;
    last = sig;
    const hadFocus = host.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).id
      : "";
    const nodes = login === undefined || status === undefined ? [] : build(login, status);
    host.replaceChildren(...nodes);
    host.hidden = nodes.length === 0;
    if (hadFocus !== "") document.getElementById(hadFocus)?.focus();
  }

  const load = (): void => {
    api
      .collabDiscovery()
      .then((s) => {
        if (disposed) return;
        status = s;
        render();
      })
      .catch(() => undefined);
  };
  api.onCollabGithub((event) => {
    if (disposed || event.type !== "discovery") return;
    status = event.status;
    render();
  });
  load();

  return {
    render() {
      // Signed in just now: the setting's own state may have moved with it.
      if (ctx.login() !== undefined && status === undefined) load();
      render();
    },
    dispose() {
      disposed = true;
    },
  };
}
