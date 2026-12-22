// The collab controls in the top bar: who is online and the inbox bell. My status (Available / Do
// Not Disturb) lives on my avatar now (account-menu.ts). Mount ONCE: on* pushes cannot be unsubscribed. This is also the
// app's one presence heartbeat: asking collabPresence() is what makes the daemon dial contacts, so
// it runs every minute (not while the window is hidden); the answer feeds the stack here.
import type { Contact } from "@jarvis/core";
import type { CollabUpdate } from "../src/core/collab-service.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { avatar, setBadge } from "./collab-ui.js";
import { contactDisplay, onStatusChange } from "./status-ui.js";
import { onUnreadChange, unreadOutsidePeople } from "./chat-unread.js";
import { onViewChange } from "./views.js";
import { inboxCount, nextInvitationExpiry } from "./inbox-count.js";

type Api = Pick<
  RendererApi,
  | "collabContacts"
  | "collabPresence"
  | "collabRequests"
  | "workCards"
  | "coeditStatus"
  | "onCollab"
  | "onWork"
  | "onCoedit"
  | "fixroomPending"
  | "onFixroom"
>;

const MAX_AVATARS = 3;
export const PRESENCE_REFRESH_MS = 60_000;

export function mountCollabTopbar(api: Api, opts: { onInbox: () => void }): void {
  const stack = document.getElementById("presence-stack");
  const inbox = document.getElementById("inbox-button");
  const inboxBadge = document.getElementById("inbox-badge");

  let contacts: Contact[] = [];
  let presence: Record<string, string> = {};
  let requests: readonly unknown[] = [];
  let cards: readonly { state: string }[] = [];
  let invitations: readonly { expiresAt?: number }[] = [];
  let pushes: readonly unknown[] = [];
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const lang = PRIMARY_LANGUAGE;

  const renderStack = (): void => {
    if (stack === null) return;
    const online = contacts.filter((c) => c.state === "active" && presence[c.login] === "online");
    // Unread chat messages ride on the stack while People is not the active tab.
    const unread = unreadOutsidePeople();
    stack.hidden = online.length === 0 && unread === 0;
    stack.replaceChildren();
    if (online.length === 0 && unread === 0) return;
    for (const c of online.slice(0, MAX_AVATARS)) {
      stack.append(
        avatar(c.login, { name: c.name, size: "sm", status: contactDisplay(c.login, true) }),
      );
    }
    // The design's "2 online": the count of everyone online, beside the first three faces.
    const count = document.createElement("span");
    count.className = "presence-more";
    count.textContent = MESSAGES.presenceCount(online.length, lang);
    if (online.length > 0) stack.append(count);
    if (unread > 0) {
      const pill = document.createElement("span");
      pill.className = "collab-badge presence-unread";
      pill.setAttribute("aria-label", MESSAGES.peopleUi(lang).unreadAria(unread));
      setBadge(pill, unread);
      stack.append(pill);
    }
    stack.title =
      online.length > 0
        ? MESSAGES.presenceStackLabel(online.map((c) => `@${c.displayLogin}`).join(", "), lang)
        : MESSAGES.peopleUi(lang).unreadAria(unread);
  };

  const renderInbox = (): void => {
    const n = inboxCount({ requests, cards, invitations, pushes });
    // An invitation lapses with no push; count again when the next one does.
    clearTimeout(expiryTimer);
    const next = nextInvitationExpiry(invitations);
    if (next !== undefined) {
      expiryTimer = setTimeout(renderInbox, Math.min(next - Date.now() + 50, 2 ** 31 - 1));
    }
    if (inboxBadge !== null) setBadge(inboxBadge, n);
    inbox?.setAttribute("aria-label", MESSAGES.inboxButtonLabel(n, lang));
  };

  inbox?.addEventListener("click", opts.onInbox);
  // A contact's status changed: the stack's dots follow.
  onStatusChange(renderStack);
  onUnreadChange(renderStack);
  onViewChange(renderStack);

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
  api.onFixroom?.((u) => {
    pushes = u.pending;
    renderInbox();
  });
  renderStack();
  renderInbox();

  api
    .fixroomPending?.()
    .then((list) => {
      pushes = list;
      renderInbox();
    })
    .catch(() => undefined);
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
}
