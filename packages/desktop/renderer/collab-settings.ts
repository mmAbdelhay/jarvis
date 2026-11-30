import type { Contact } from "@jarvis/core";
import type { CollabStatus, CollabUpdate } from "../src/core/collab-service.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { cleanText } from "./collab-text.js";

// The Settings "Collaboration" panel, slimmed: identity (GitHub sign-in, device key), the
// rendezvous state, Do Not Disturb and the blocked list. Contacts, invites, requests, roles,
// rooms, chat, calls and live sessions live in People, the Inbox and Workspace.
//
// No innerHTML anywhere: logins come from other people, so everything is assigned via
// textContent after cleanText.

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
>;

/** Where the "moved" note links go (showView, injected so the panel stays testable). */
export type CollabSettingsNav = { openView(name: "people" | "workspace"): void };

/** Fired on `document` when Do Not Disturb changes anywhere, so the top bar and Settings agree. */
export const DND_EVENT = "jarvis:dnd";

const MAX_ERROR_LENGTH = 300;
const MAX_LOGIN_CHARS = 64;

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

function button(label: string, onClick: () => void, extra = ""): HTMLButtonElement {
  const b = el("button", `settings-add${extra}`, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

export function renderCollabSettings(
  root: HTMLElement,
  api: Api,
  nav?: CollabSettingsNav,
): () => void {
  const T = MESSAGES.collabSettingsUi(PRIMARY_LANGUAGE);
  let disposed = false;
  let status: CollabStatus | undefined;
  let contacts: Contact[] = [];
  let dnd = false;
  let error: string | undefined;

  const fail = (what: string): void => {
    if (disposed) return;
    error = what;
    render();
  };
  const copy = (text: string): void => {
    error = undefined;
    try {
      navigator.clipboard.writeText(text).catch(() => fail(T.copyFailed));
    } catch {
      fail(T.copyFailed);
    }
  };
  const run = (action: () => Promise<unknown>, message: string): void => {
    error = undefined;
    render();
    let pending: Promise<unknown>;
    try {
      pending = action();
    } catch {
      fail(message);
      return;
    }
    pending.catch(() => fail(message));
  };

  const identityBlock = (): HTMLElement => {
    const box = el("div", "settings-rows");
    box.append(el("div", "lbl", T.identity));
    const row = el("div", "settings-row");
    const s = status;
    if (s === undefined) {
      row.append(el("span", "settings-note", T.loading));
      box.append(row);
      return box;
    }
    switch (s.state) {
      case "unconfigured":
        row.append(
          el(
            "span",
            "settings-note",
            s.error !== undefined ? cleanText(s.error, MAX_ERROR_LENGTH) : T.unconfigured,
          ),
        );
        break;
      case "signed-out":
        if (s.error !== undefined)
          row.append(el("span", "settings-note", cleanText(s.error, MAX_ERROR_LENGTH)));
        row.append(button(T.signIn, () => run(() => api.collabSignIn(), T.signInFailed)));
        break;
      case "signing-in":
        row.append(el("span", undefined, `${T.enterCode} `));
        row.append(el("code", "mono", s.userCode));
        row.append(
          el("span", undefined, ` ${T.at} ${s.verificationUri.replace(/^https?:\/\//, "")} `),
        );
        row.append(button(T.copy, () => copy(s.userCode)));
        row.append(button(T.cancel, () => run(() => api.collabCancelSignIn(), T.cancelFailed)));
        break;
      case "signed-in": {
        row.append(
          el("span", undefined, `@${cleanText(s.login, MAX_LOGIN_CHARS)}`),
          el(
            "span",
            s.keyPublished ? "settings-note" : "settings-note settings-note--warning",
            s.keyPublished ? T.verified : T.notPublished,
          ),
          button(T.signOut, () => run(() => api.collabSignOut(), T.signOutFailed)),
        );
        box.append(row);
        const key = el("div", "settings-row");
        key.append(
          el("span", "settings-note", T.deviceKey),
          el("code", "mono", cleanText(s.fp, MAX_ERROR_LENGTH)),
          button(T.copy, () => copy(s.fp)),
        );
        box.append(key);
        return box;
      }
    }
    box.append(row);
    return box;
  };

  const networkBlock = (): HTMLElement | undefined => {
    // The rendezvous URL is not exposed to the renderer; its state is.
    if (status?.state !== "signed-in") return undefined;
    const box = el("div", "settings-rows");
    box.append(el("div", "lbl", T.network));
    const row = el("div", "settings-row");
    row.append(el("span", "settings-note", T.rendezvous[status.rendezvous]));
    box.append(row);
    return box;
  };

  const dndBlock = (): HTMLElement => {
    const box = el("div", "settings-rows");
    box.append(el("div", "lbl", T.dnd));
    const row = el("div", "settings-row");
    const label = el("label");
    const input = el("input");
    input.type = "checkbox";
    input.id = "settings-collab-dnd";
    input.checked = dnd;
    input.addEventListener("change", () => {
      const on = input.checked;
      api
        .callSetDnd({ on })
        .then((s) => announceDnd(s.dnd))
        .catch(() => {
          input.checked = dnd;
          fail(T.dndFailed);
        });
    });
    label.append(input, el("span", undefined, ` ${T.dnd}`));
    row.append(label, el("span", "settings-note", T.dndNote));
    box.append(row);
    return box;
  };

  const blockedBlock = (): HTMLElement => {
    const box = el("div", "settings-rows");
    box.append(el("div", "lbl", T.blocked));
    const blocked = contacts.filter((c) => c.state === "blocked");
    if (blocked.length === 0) {
      box.append(el("div", "settings-note", T.noBlocked));
      return box;
    }
    for (const c of blocked) {
      const row = el("div", "settings-row");
      const name = el("bdi", undefined, `@${cleanText(c.displayLogin, MAX_LOGIN_CHARS)}`);
      row.append(
        name,
        button(T.unblock, () => run(() => api.collabUnblock({ login: c.login }), T.unblockFailed)),
      );
      box.append(row);
    }
    return box;
  };

  const movedBlock = (): HTMLElement => {
    const row = el("div", "settings-row");
    row.append(el("span", "settings-note", T.moved));
    if (nav !== undefined) {
      const link = (id: string, label: string, view: "people" | "workspace"): HTMLButtonElement => {
        const b = button(label, () => nav.openView(view));
        b.id = id;
        return b;
      };
      row.append(
        link("settings-collab-go-people", T.people, "people"),
        link("settings-collab-go-workspace", T.workspace, "workspace"),
      );
    }
    return row;
  };

  function render(): void {
    if (disposed) return;
    const children: HTMLElement[] = [el("div", "lbl", T.title), identityBlock()];
    const net = networkBlock();
    if (net !== undefined) children.push(net);
    if (error !== undefined)
      children.push(el("div", "settings-note settings-note--warning", error));
    children.push(dndBlock(), blockedBlock(), movedBlock());
    root.replaceChildren(...children);
  }

  const apply = (update: CollabUpdate): void => {
    if (disposed) return;
    if ("contacts" in update) contacts = update.contacts;
    else if ("requests" in update || "presence" in update) return;
    else status = update;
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

  api.onCollab(apply);
  api.onCall(readDnd);
  render();
  api
    .collabStatus()
    .then(apply)
    .catch(() => fail(T.statusFailed));
  api
    .collabContacts()
    .then((list) => apply({ contacts: list }))
    .catch(() => undefined);
  readDnd();

  return () => {
    disposed = true;
    document.removeEventListener(DND_EVENT, onDnd);
  };
}

/** Tell every Do Not Disturb view (Settings, the top bar) the new state. */
export function announceDnd(on: boolean): void {
  document.dispatchEvent(new CustomEvent(DND_EVENT, { detail: on }));
}
