// The People route: a 272px list | the conversation | a 320px profile (design/collab/Main.dc.html,
// People-Group.dc.html, Empty-States.dc.html). Mounted ONCE into #people-root: the on* pushes
// cannot be unsubscribed, so the view re-renders inside itself and is only hidden by the route.
// The columns live in people-list / people-thread / people-profile and share one small state.
//
// Everything a contact wrote (names, logins, message text, file names, project and room titles)
// is untrusted: textContent only, bidi/invisible marks dropped (cleanText), logins in <bdi>,
// bubbles dir="auto".
import type { Grant } from "@jarvis/core";
import type { ChatUpdate } from "../src/core/collab-chat.js";
import type { WorkOutgoing, WorkShare, WorkViewing } from "../src/core/collab-work.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { icon } from "./collab-icons.js";
import { formatClock, onChatPrefsChange } from "./chat-prefs.js";
import { watchContacts } from "./collab-contacts.js";
import { noteFixConnect } from "./fix-room-dialogs.js";
import { createList } from "./people-list.js";
import { createProfile } from "./people-profile.js";
import {
  type Ctx,
  type PeopleApi,
  type PeopleOpts,
  type Selection,
  T,
  btn,
  contactOf,
  el,
  isSelf,
  lc,
  newState,
  selKey,
  selectedConv,
} from "./people-shared.js";
import { createPresenceCache } from "./collab-presence.js";
import { onStatusChange } from "./status-ui.js";
import { hasOpenModal, onModalClosed } from "./collab-modal.js";
import { type PeopleOutgoing, createOutgoing } from "./people-outgoing.js";
import { type PeopleShares, createShares } from "./people-share.js";
import { createThread } from "./people-thread.js";
import { createThreadsView } from "./people-threads.js";
import { matchChord, hostPlatform } from "./keys.js";
import { type PeopleCalls, createCalls } from "./people-calls.js";

export type { PeopleApi, PeopleOpts } from "./people-shared.js";

export function mountPeopleView(
  root: HTMLElement,
  api: PeopleApi,
  opts: PeopleOpts,
): {
  /** `draft`: put in the composer (a request quoted, to answer it in the chat). */
  openDirect(login: string, draft?: string): void;
  /** A notification was clicked: that conversation, or that person's 1:1, and a thread's panel. */
  open(target: { conv?: string; login?: string; thread?: string }): void;
  /** That conversation, scrolled to the message and flashing it (the Todos "From chat" link). */
  openMessage(conv: string, messageId: string): void;
  /** That conversation with the thread's panel open (Reviews → Open PR thread). */
  openThread(conv: string, root: string): void;
  /** That conversation's PR thread, with its fix room pane shown (Reviews → Open fix room). */
  openFixRoom(conv: string, root: string): void;
  /** The Activity log, as its bell opens it. */
  openActivity(): void;
  /** The conversation shown now, when the view is in sight. */
  viewing(): string | undefined;
  /** The thread whose panel is open in that conversation, when it is in sight. */
  viewingThread(): string | undefined;
} {
  const s = newState();
  /** Runs after every render (set once mounted: tells main which conversation is in sight). */
  let afterRender = (): void => {};
  const drafts = new Map<string, string>();
  let reloading = false;
  // Messages count as read only while they can be seen: not behind the Inbox, not in a hidden window.
  const visible = (): boolean =>
    root.closest("[hidden]") === null && !document.hidden && !hasOpenModal() && !s.threadsOpen;

  const presenceCache = createPresenceCache(() => api.collabPresence());
  const applyPresence = (v: Record<string, string>): void => {
    s.presence = Object.fromEntries(Object.entries(v).map(([k, st]) => [lc(k), st]));
  };

  const guard = async <V>(p: Promise<V>, apply: (v: V) => void): Promise<void> => {
    try {
      apply(await p);
    } catch {
      // Keep what we had; the next push retries.
    }
  };

  let shares!: PeopleShares;
  let outgoing!: PeopleOutgoing;
  let list!: ReturnType<typeof createList>;
  let thread!: ReturnType<typeof createThread>;
  let threads!: ReturnType<typeof createThreadsView>;
  let profile!: ReturnType<typeof createProfile>;
  let calls!: PeopleCalls;
  const shell = el("div", "people-shell");
  const empty = el("div", "people-empty");
  empty.hidden = true;

  let threadGen = 0;
  const ctx: Ctx = {
    get shares() {
      return shares;
    },
    get outgoing() {
      return outgoing;
    },
    api,
    opts,
    s,
    render: () => render(),
    select(next: Selection) {
      drafts.set(selKey(s.selection), thread.getDraft());
      // A recording belongs to the conversation it started in: switching drops it.
      if (selKey(next) !== selKey(s.selection)) thread.cancelRecording();
      s.selection = next;
      s.threadsOpen = false;
      s.error = undefined;
      s.profileError = undefined;
      delete s.holdRead;
      delete s.offlineCall;
      if (s.tab === "calls") s.tab = next.kind === "group" ? "groups" : "chats";
      thread.setDraft(drafts.get(selKey(next)) ?? "");
      s.messages = [];
      s.transfers = [];
      render();
      void ctx.loadThread();
    },
    openThread(conv, root) {
      const c = s.convs.find((x) => x.id === conv);
      if (c === undefined) {
        // Not loaded yet (a conversation made since the list was read): read the list, once.
        if (!reloading) {
          reloading = true;
          void ctx.refreshConvs().then(() => {
            reloading = false;
            if (s.convs.some((x) => x.id === conv)) ctx.openThread(conv, root);
            else delete s.pendingFixRoom;
          });
        }
        return;
      }
      s.pendingThread = { conv, root };
      if (c.kind === "group") ctx.select({ kind: "group", conv });
      else {
        const other = c.members.find((m) => !isSelf(s, m));
        if (other === undefined) {
          delete s.pendingFixRoom;
          return;
        }
        ctx.select({ kind: "direct", login: lc(other) });
      }
    },
    openMessage(conv, id) {
      s.pendingMessage = { conv, id };
      ctx.open({ conv });
    },
    showThreads() {
      s.threadsOpen = true;
      if (s.tab === "calls") s.tab = "chats";
      render();
      void threads.refresh();
    },
    open: (target) => openTarget(target),
    viewingChanged: () => afterRender(),
    async loadThread() {
      const gen = ++threadGen;
      const summary = selectedConv(s);
      if (summary === undefined) {
        s.messages = [];
        s.transfers = [];
        render();
        return;
      }
      try {
        // An open (or just requested) thread is loaded even when it is older than the window.
        const want =
          s.pendingThread?.conv === summary.id ? s.pendingThread.root : thread.openThreadId();
        const [m, t] = await Promise.all([
          api.chatMessages({ conv: summary.id, ...(want === undefined ? {} : { thread: want }) }),
          api.filesList({ conv: summary.id }),
        ]);
        if (gen !== threadGen) return;
        s.messages = m;
        s.transfers = t;
        // The main feed is read by being seen; thread replies only by opening their thread.
        const mainUnread = summary.unread - (summary.threadUnread ?? 0);
        if (mainUnread > 0 && visible() && s.holdRead !== summary.id) {
          summary.unread = summary.threadUnread ?? 0;
          await api.chatMarkRead({ conv: summary.id, scope: "main" });
        }
      } catch {
        // A stale thread beats a blank one.
      }
      if (gen === threadGen) {
        render();
        const pending = s.pendingThread;
        if (pending?.conv === summary.id) {
          delete s.pendingThread;
          thread.openThread(pending.root);
          const room = s.pendingFixRoom;
          if (room?.conv === summary.id && room.root === pending.root) {
            delete s.pendingFixRoom;
            thread.openFixRoom(pending.root);
          }
        }
        const want2 = s.pendingMessage;
        if (want2?.conv === summary.id) {
          delete s.pendingMessage;
          thread.jump(want2.id);
        }
      }
    },
    reloadContacts: () =>
      guard(api.collabContacts(), (v) => {
        s.contacts = v;
        render();
      }),
    refreshConvs: () =>
      guard(api.chatList(), (v) => {
        s.convs = v;
      }),
    showCalls(login) {
      s.tab = "calls";
      calls.showPeer(login);
      render();
    },
    fail(message, scope = "main") {
      if (scope === "profile") s.profileError = message;
      else s.error = message;
      render();
    },
  };

  shares = createShares(ctx);
  outgoing = createOutgoing(ctx);
  list = createList(ctx);
  thread = createThread(ctx);
  threads = createThreadsView(ctx);
  profile = createProfile(ctx);
  calls = createCalls(ctx);
  list.callsHost.append(calls.left);
  calls.mid.hidden = true;
  calls.right.hidden = true;
  shell.append(list.el, thread.el, profile.el, calls.mid, calls.right, threads.el);
  root.replaceChildren(shell, empty);

  const loadMeta = async (): Promise<void> => {
    await Promise.all([
      guard(api.collabStatus(), (v) => {
        s.status = v;
      }),
      guard(presenceCache.get(), applyPresence),
      guard(api.collabRequests(), (v) => {
        s.requestCount = v.length;
      }),
      ctx.refreshConvs(),
      guard(api.callStatus(), (v) => {
        s.history = v.history;
      }),
      guard(api.coeditStatus(), (v) => {
        s.owned = v.owned;
      }),
    ]);
  };
  const loadRooms = (): Promise<void> =>
    guard(api.roomsList(), (v) => {
      s.rooms = v.rooms;
    });
  const loadProjects = (): Promise<void> =>
    guard(api.collabProjects(), (v) => {
      s.projects = v.flatMap((p) => (p.key === undefined ? [] : [{ name: p.name, key: p.key }]));
    });

  let signInError: string | undefined;
  const emptyCard = (title: string, body: string, actions: HTMLElement[], error?: string): void => {
    const box = el("div", "people-empty-card");
    const ico = el("span", "people-empty-ico");
    ico.append(icon("users", 22));
    const row = el("div", "people-empty-actions");
    row.append(...actions);
    box.append(ico, el("h2", "people-empty-title", title), el("p", "people-muted", body));
    if (error !== undefined) {
      const err = el("div", "people-error", error);
      err.setAttribute("role", "alert");
      box.append(err);
    }
    box.append(row);
    const foot = list.requestsFooter();
    empty.replaceChildren(box, ...(foot ? [foot] : []));
  };

  function render(): void {
    const signedIn = s.status?.state === "signed-in";
    const noPeople =
      s.contacts.filter((c) => c.state === "active" || c.state === "blocked").length === 0 &&
      s.convs.length === 0;
    if (s.status !== undefined && !signedIn) {
      shell.hidden = true;
      empty.hidden = false;
      emptyCard(
        T().signedOutTitle,
        T().signedOutBody,
        [
          btn(
            T().signIn,
            () => {
              signInError = undefined;
              // No GitHub app configured: sign-in cannot start; Settings is where it is set up.
              if (s.status?.state === "unconfigured" && opts.onOpenCollabSettings !== undefined) {
                opts.onOpenCollabSettings();
                return;
              }
              api.collabSignIn().then(
                () => {
                  void loadMeta().then(render);
                },
                () => {
                  signInError = T().failed;
                  render();
                },
              );
            },
            "people-btn people-btn--pri",
          ),
        ],
        signInError ?? ("error" in s.status ? s.status.error : undefined),
      );
      return;
    }
    if (signedIn && noPeople) {
      shell.hidden = true;
      empty.hidden = false;
      emptyCard(T().noContactsTitle, T().noContactsBody, [
        btn(T().createInvite, () => opts.onAddPerson("create"), "people-btn people-btn--pri"),
        btn(T().pasteInvite, () => opts.onAddPerson("paste")),
      ]);
      return;
    }
    shell.hidden = false;
    empty.hidden = true;
    const sel = s.selection;
    const has =
      sel !== undefined &&
      (sel.kind === "group"
        ? selectedConv(s) !== undefined
        : contactOf(s, sel.login) !== undefined);
    const onCalls = s.tab === "calls";
    const onThreads = s.threadsOpen && !onCalls;
    const wasOnCalls = thread.el.hidden;
    shell.classList.toggle("people-shell--calls", onCalls);
    shell.classList.toggle(
      "people-shell--no-profile",
      !onCalls && (onThreads || !s.profileOpen || !has),
    );
    list.render();
    thread.el.hidden = onCalls || onThreads;
    threads.el.hidden = !onThreads;
    calls.mid.hidden = !onCalls;
    calls.right.hidden = !onCalls;
    if (onThreads) {
      profile.el.hidden = true;
      calls.stop();
      threads.render();
    } else if (onCalls) {
      profile.el.hidden = true;
      calls.render();
    } else {
      calls.stop();
      thread.render();
      // Back from the Calls tab: the feed was display:none, so it lost its place.
      if (wasOnCalls) thread.onShown();
      profile.render();
    }
    afterRender();
  }

  api.onChat((update: ChatUpdate) => {
    if (s.threadsOpen) void threads.refresh();
    void ctx.refreshConvs().then(() => {
      const open = selectedConv(s);
      if ("list" in update || open === undefined || update.conv === open.id)
        return ctx.loadThread();
      render();
      return undefined;
    });
  });
  api.onCollabActivity(() => thread.activityChanged());
  api.onRooms(() => {
    void loadRooms().then(render);
  });
  // A fix room's pending push or a finished restart-into-room connect: the thread reads again
  // (its push line and the room's header come from the thread), and a failed connect says why.
  api.onFixroom?.((update) => {
    void ctx.loadThread();
    const c = update.connect;
    if (c === undefined) return;
    // A picker still waiting on this session shows the result itself; otherwise say it here.
    if (!noteFixConnect(c) && c.error !== undefined) {
      ctx.fail(MESSAGES.fixRoomUi(PRIMARY_LANGUAGE).connectError(c.error));
    }
  });
  // Read-only shares: subscribed once; open viewers re-read their text on every push.
  const applyWork = (next: {
    shares?: WorkShare[];
    viewing?: WorkViewing[];
    outgoing?: WorkOutgoing[];
    grants?: Record<string, Grant[]>;
  }): void => {
    if (next.grants !== undefined) s.grants = next.grants;
    shares.set(next);
    if (next.outgoing !== undefined) outgoing.set(next.outgoing);
    render();
    void shares.refresh();
  };
  api.onWork((snap) =>
    applyWork({
      shares: snap.shares,
      viewing: snap.viewing,
      outgoing: snap.outgoing,
      ...(snap.grants === undefined ? {} : { grants: snap.grants }),
    }),
  );
  api.onWorkViewing((u) => applyWork({ viewing: u.viewing }));
  void guard(api.workCards(), (snap) =>
    applyWork({
      shares: snap.shares,
      viewing: snap.viewing,
      outgoing: snap.outgoing,
      ...(snap.grants === undefined ? {} : { grants: snap.grants }),
    }),
  );
  api.onCall((event) => {
    // Only a finished call changes the history; signals and pairing are media plumbing.
    if (event.type !== "ended" && event.type !== "history") return;
    void guard(api.callStatus(), (v) => {
      s.history = v.history;
    }).then(render);
  });
  // One onCollab (watchContacts owns it). A push or the view coming back into sight refetches
  // contacts; presence, requests and chats ride along.
  watchContacts(
    root,
    api,
    (contacts) => {
      s.contacts = contacts;
      void Promise.all([loadMeta(), loadProjects()]).then(() => {
        render();
        if (s.selection !== undefined) void ctx.loadThread();
      });
    },
    (update) => {
      // A presence push carries the map: use it, no contacts or presence read.
      if ("presence" in update) {
        presenceCache.note(update.presence);
        applyPresence(update.presence);
        render();
      } else if (!("contacts" in update) && !("requests" in update)) presenceCache.invalidate();
    },
  );

  // Coming back into sight (window shown, Inbox closed) reads the open thread, which marks it read.
  const reread = (): void => {
    if (s.selection !== undefined && visible()) void ctx.loadThread();
  };
  document.addEventListener("visibilitychange", reread);
  onModalClosed(reread);

  // Presence statuses (status-ui.ts): dots, lines and the out-of-office banner follow.
  onStatusChange(render);
  // The time format changed in Settings: every clock time is drawn again.
  // (the volume slider also fires this: only a change in how a time reads redraws).
  const clockSig = (): string => formatClock(Date.UTC(2000, 0, 1, 15, 7));
  let lastClockSig = clockSig();
  onChatPrefsChange(() => {
    const now = clockSig();
    if (now === lastClockSig) return;
    lastClockSig = now;
    render();
  });
  render();
  void Promise.all([loadMeta(), loadRooms(), loadProjects()]).then(render);
  // Which conversation is in sight, told to main (a message alert for it is skipped while the
  // window has focus); sent only when it changes.
  let reportedViewing: string | undefined;
  // (The Calls page and the Threads view hide the conversation: none is in sight behind them.)
  const viewingNow = (): string | undefined =>
    root.closest("[hidden]") === null && !s.threadsOpen && s.tab !== "calls"
      ? selectedConv(s)?.id
      : undefined;
  const viewingThreadNow = (): string | undefined =>
    viewingNow() === undefined ? undefined : thread.openThreadId();
  const reportViewing = (): void => {
    const conv = viewingNow() ?? null;
    const openRoot = viewingThreadNow();
    const key = `${conv ?? ""}\n${openRoot ?? ""}`;
    if (key === reportedViewing) return;
    reportedViewing = key;
    api
      .chatViewing?.({ conv, ...(openRoot === undefined ? {} : { thread: openRoot }) })
      .catch(() => undefined);
  };
  // Back in sight (route shown, window focused again): a scroll to the newest message that
  // could not happen while hidden is done now.
  let wasShown = root.closest("[hidden]") === null;
  const noteShown = (): void => {
    const now = root.closest("[hidden]") === null;
    if (now && !wasShown) thread.onShown();
    wasShown = now;
  };
  window.addEventListener("focus", () => thread.onShown());
  document.addEventListener("visibilitychange", () => thread.onShown());
  const observer =
    typeof MutationObserver === "function"
      ? new MutationObserver(() => {
          reportViewing();
          noteShown();
        })
      : undefined;
  for (let n: HTMLElement | null = root; n !== null; n = n.parentElement) {
    observer?.observe(n, { attributes: true, attributeFilter: ["hidden"] });
  }
  afterRender = reportViewing;
  reportViewing();

  // Chat zoom: ⌘+ ⌘− ⌘0 (Ctrl+Shift+= - 0 elsewhere) while focus is inside People scale the chat
  // only. Taken here, so nothing else (the terminal's font zoom, the window) also reacts.
  root.addEventListener("keydown", (e) => {
    const action = matchChord(e, hostPlatform());
    const dir =
      action === "fontBigger"
        ? 1
        : action === "fontSmaller"
          ? -1
          : action === "fontReset"
            ? 0
            : undefined;
    if (dir === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    thread.zoomBy(dir);
  });

  function openTarget(target: { conv?: string; login?: string; thread?: string }): void {
    const conv = target.conv === undefined ? undefined : s.convs.find((c) => c.id === target.conv);
    // A reply's notification opens its thread's panel.
    if (conv !== undefined && target.thread !== undefined) {
      ctx.openThread(conv.id, target.thread);
      return;
    }
    if (conv?.kind === "group") ctx.select({ kind: "group", conv: conv.id });
    else if (conv !== undefined) {
      const other = conv.members.find((m) => !isSelf(s, m));
      if (other !== undefined) ctx.select({ kind: "direct", login: lc(other) });
    } else if (target.login !== undefined) ctx.select({ kind: "direct", login: lc(target.login) });
  }

  // Add person → From GitHub → Message: the direct conversation with that contact.
  return {
    openDirect: (login, draft) => {
      ctx.select({ kind: "direct", login: lc(login) });
      if (draft !== undefined) thread.setDraft(draft);
    },
    open: openTarget,
    openMessage: (conv, id) => ctx.openMessage(conv, id),
    openThread: (conv, root) => ctx.openThread(conv, root),
    openFixRoom: (conv, root) => {
      // Selecting a conversation always reloads it, and that load carries this request.
      s.pendingFixRoom = { conv, root };
      ctx.openThread(conv, root);
    },
    openActivity: () => list.openActivity(),
    viewing: viewingNow,
    viewingThread: viewingThreadNow,
  };
}
