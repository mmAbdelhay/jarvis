// The three collab controls in the top bar: who is online, the inbox bell, and my status
// (Available / Do Not Disturb). Mount ONCE: on* pushes cannot be unsubscribed. This is also the
// app's one presence heartbeat: asking collabPresence() is what makes the daemon dial contacts, so
// it runs every minute (not while the window is hidden); the answer feeds the stack here.
import type { Contact } from "@jarvis/core";
import type { CollabUpdate } from "../src/core/collab-service.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { avatar, setBadge } from "./collab-ui.js";
import { DND_EVENT, announceDnd } from "./dnd.js";
import { inboxCount, nextInvitationExpiry } from "./inbox-count.js";

type Api = Pick<
  RendererApi,
  | "collabContacts"
  | "collabPresence"
  | "collabRequests"
  | "workCards"
  | "coeditStatus"
  | "callStatus"
  | "callSetDnd"
  | "onCollab"
  | "onCall"
  | "onWork"
  | "onCoedit"
>;

const MAX_AVATARS = 3;
export const PRESENCE_REFRESH_MS = 60_000;

export function mountCollabTopbar(api: Api, opts: { onInbox: () => void }): void {
  const stack = document.getElementById("presence-stack");
  const inbox = document.getElementById("inbox-button");
  const inboxBadge = document.getElementById("inbox-badge");
  const status = document.getElementById("my-status");
  const statusLabel = document.getElementById("my-status-label");

  let contacts: Contact[] = [];
  let presence: Record<string, string> = {};
  let requests: readonly unknown[] = [];
  let cards: readonly { state: string }[] = [];
  let invitations: readonly { expiresAt?: number }[] = [];
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let dnd = false;
  const lang = PRIMARY_LANGUAGE;

  const renderStack = (): void => {
    if (stack === null) return;
    const online = contacts.filter((c) => c.state === "active" && presence[c.login] === "online");
    stack.hidden = online.length === 0;
    stack.replaceChildren();
    if (online.length === 0) return;
    for (const c of online.slice(0, MAX_AVATARS)) {
      stack.append(avatar(c.login, { name: c.name, size: "sm" }));
    }
    const more = online.length - MAX_AVATARS;
    if (more > 0) {
      const extra = document.createElement("span");
      extra.className = "presence-more";
      extra.textContent = `+${more}`;
      stack.append(extra);
    }
    stack.title = MESSAGES.presenceStackLabel(
      online.map((c) => `@${c.displayLogin}`).join(", "),
      lang,
    );
  };

  const renderInbox = (): void => {
    const n = inboxCount({ requests, cards, invitations });
    // An invitation lapses with no push; count again when the next one does.
    clearTimeout(expiryTimer);
    const next = nextInvitationExpiry(invitations);
    if (next !== undefined) {
      expiryTimer = setTimeout(renderInbox, Math.min(next - Date.now() + 50, 2 ** 31 - 1));
    }
    if (inboxBadge !== null) setBadge(inboxBadge, n);
    inbox?.setAttribute("aria-label", MESSAGES.inboxButtonLabel(n, lang));
  };

  const renderStatus = (): void => {
    if (status === null) return;
    const label = dnd ? MESSAGES.statusDnd(lang) : MESSAGES.statusAvailable(lang);
    if (statusLabel !== null) statusLabel.textContent = label;
    status.classList.toggle("my-status--dnd", dnd);
    status.setAttribute("aria-pressed", String(dnd));
    status.setAttribute("aria-label", MESSAGES.statusButtonLabel(label, lang));
  };

  const readCalls = (): void => {
    api
      .callStatus()
      .then((s) => {
        dnd = s.dnd;
        renderStatus();
      })
      .catch(() => undefined);
  };

  // The Settings toggle and this pill share one state; either one announces a change.
  document.addEventListener(DND_EVENT, (e) => {
    dnd = (e as CustomEvent<boolean>).detail === true;
    renderStatus();
  });
  inbox?.addEventListener("click", opts.onInbox);
  status?.addEventListener("click", () => {
    api
      .callSetDnd({ on: !dnd })
      .then((s) => announceDnd(s.dnd))
      .catch(() => undefined);
  });

  api.onCollab((update: CollabUpdate) => {
    if ("contacts" in update) contacts = update.contacts;
    else if ("requests" in update) requests = update.requests;
    else if ("presence" in update) presence = update.presence;
    else return;
    renderStack();
    renderInbox();
  });
  api.onWork((snapshot) => {
    cards = snapshot.cards;
    renderInbox();
  });
  api.onCoedit((s) => {
    invitations = s.invitations;
    renderInbox();
  });
  // A call push carries no DND flag; re-read the status unless it is media plumbing. Pairing and
  // signalling are media plumbing and arrive in bursts.
  api.onCall((event) => {
    if (event.type !== "pair" && event.type !== "signal") readCalls();
  });

  renderStack();
  renderInbox();
  renderStatus();

  api
    .collabContacts()
    .then((list) => {
      contacts = list;
      renderStack();
    })
    .catch(() => undefined);
  const refreshPresence = (): void => {
    if (document.hidden) return;
    api
      .collabPresence()
      .then((p) => {
        presence = p;
        renderStack();
      })
      .catch(() => undefined);
  };
  refreshPresence();
  setInterval(refreshPresence, PRESENCE_REFRESH_MS);
  api
    .collabRequests()
    .then((list) => {
      requests = list;
      renderInbox();
    })
    .catch(() => undefined);
  api
    .workCards()
    .then((s) => {
      cards = s.cards;
      renderInbox();
    })
    .catch(() => undefined);
  api
    .coeditStatus()
    .then((s) => {
      invitations = s.invitations;
      renderInbox();
    })
    .catch(() => undefined);
  readCalls();
}
