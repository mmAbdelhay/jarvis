import type { CollabProject, Contact } from "@jarvis/core";
import type { CoeditStatus } from "../src/core/collab-coedit.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { avatar, bdi } from "./collab-ui.js";
import { alsoHere, cleanText } from "./collab-text.js";
import { el, pathBdi } from "./people-shared.js";
import { currentView, onViewChange } from "./views.js";

// The Editor tab's live-session strip (design/collab/Editor-Owner.dc.html and
// Editor-Participant.dc.html). It sits in normal flow above #workspace-stage, so the native
// Editor view (which paints over any DOM) shrinks below it; every time it appears, disappears
// or changes height the host's layout callback (reportWorkspaceBounds) runs.
//
// Mounted once: onCoedit / onCollab cannot be unsubscribed, so tab switches only call show().
// Everything from another person (logins, project keys, paths) is assigned via textContent
// after cleanText; the data logic (start / invite / join / alsoHere) is the Settings panel's.

export type CoeditStripApi = Pick<
  RendererApi,
  | "coeditStatus"
  | "coeditStart"
  | "coeditInvite"
  | "coeditKick"
  | "coeditEnd"
  | "coeditJoin"
  | "coeditLeave"
  | "coeditOpen"
  | "collabProjects"
  | "collabContacts"
  | "collabStatus"
  | "onCoedit"
  | "onCollab"
>;

export type CoeditStripHandle = {
  /** The Jarvis project whose Editor tab is on screen, or undefined when none is. */
  show(project: string | undefined): void;
  dispose(): void;
};

const T = () => MESSAGES.coeditUi(PRIMARY_LANGUAGE);
const LOGIN_MAX = 64;
const PATH_MAX = 200;
const MAX_LISTED_FILES = 6;
const MAX_START_FILES = 64;
const LIVE_EDIT = "live-edit";

const who = (login: string): string => `@${cleanText(login, LOGIN_MAX)}`;
const lc = (s: string): string => s.toLowerCase();

export function mountCoeditStrip(
  host: HTMLElement,
  api: CoeditStripApi,
  onLayout: () => void,
): CoeditStripHandle {
  let disposed = false;
  let shown: string | undefined;
  let status: CoeditStatus = { owned: [], joined: [], invitations: [] };
  let projects: CollabProject[] = [];
  let contacts: Contact[] = [];
  let signedIn = false;
  let error: string | undefined;
  let visible = false;
  let picking = false;
  let pick = "";
  let choosing = false;
  let paths = "";

  const fail = (what: string): void => {
    if (disposed) return;
    error = what;
    render();
  };
  const run = (action: () => Promise<string | undefined>, message: string): void => {
    error = undefined;
    render();
    let pending: Promise<string | undefined>;
    try {
      pending = action();
    } catch {
      fail(message);
      return;
    }
    pending.then(
      (problem) => {
        if (problem !== undefined) fail(problem);
      },
      () => fail(message),
    );
  };

  const keyOf = (name: string): string | undefined => projects.find((p) => p.name === name)?.key;

  const sep = (): HTMLElement => el("span", "coedit-sep");
  const lbl = (text: string): HTMLElement => el("span", "coedit-lbl", text);
  const small = (
    text: string,
    onClick: () => void,
    cls = "people-btn coedit-btn",
  ): HTMLButtonElement => {
    const b = el("button", cls, text);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  };

  const fileChips = (sid: string, files: readonly string[]): HTMLElement[] => {
    const out: HTMLElement[] = [];
    for (const file of files.slice(0, MAX_LISTED_FILES)) {
      const chip = el("button", "coedit-file");
      chip.type = "button";
      chip.append(pathBdi(file, PATH_MAX));
      chip.title = T().openFileTip(cleanText(file, PATH_MAX));
      chip.addEventListener("click", () =>
        run(async () => {
          const r = await api.coeditOpen({ sid, file });
          return r.ok ? undefined : T().openHint;
        }, T().openHint),
      );
      out.push(chip);
    }
    const more = files.length - MAX_LISTED_FILES;
    if (more > 0) out.push(el("span", "coedit-note", T().moreFiles(more)));
    return out;
  };

  const ownedStrip = (o: CoeditStatus["owned"][number]): HTMLElement => {
    const t = T();
    const sec = el("section", "coedit-row");
    sec.setAttribute("aria-label", t.aria);
    const head = el("span", "coedit-title");
    head.append(el("span", "coedit-live"), t.label);
    sec.append(head);
    for (const p of o.participants) {
      const chip = el("div", "coedit-person");
      chip.append(avatar(cleanText(p.login, LOGIN_MAX), { size: "sm" }));
      const text = el("span", "coedit-person-text");
      const name = el("b");
      name.append(bdi(who(p.login)));
      text.append(
        name,
        " ",
        el(
          "span",
          "coedit-note",
          p.state === "joined"
            ? t.editing
            : p.unanswered === true
              ? t.invitedUnanswered
              : t.invited,
        ),
      );
      chip.append(text);
      const kick = small(
        t.kick,
        () => {
          if (!window.confirm(t.confirmKick(who(p.login)))) return;
          run(async () => {
            const r = await api.coeditKick({ sid: o.sid, login: p.login });
            return r.ok ? undefined : t.kickFailed;
          }, t.kickFailed);
        },
        "people-btn people-btn--danger coedit-btn",
      );
      kick.setAttribute("aria-label", t.kickAria(who(p.login)));
      chip.append(kick);
      sec.append(sep(), chip);
    }
    sec.append(sep(), lbl(t.shared), ...fileChips(o.sid, o.files));
    sec.append(el("span", "coedit-grow"));
    sec.append(
      small(t.invite, () => {
        picking = !picking;
        render();
      }),
    );
    sec.append(
      small(
        t.stop,
        () => {
          if (!window.confirm(t.confirmStop)) return;
          run(async () => {
            const r = await api.coeditEnd({ sid: o.sid });
            return r.ok ? undefined : t.endFailed;
          }, t.endFailed);
        },
        "people-btn people-btn--danger coedit-btn",
      ),
    );
    return sec;
  };

  const invitePicker = (o: CoeditStatus["owned"][number]): HTMLElement => {
    const t = T();
    const key = o.projectKey;
    const taken = new Set(o.participants.map((p) => lc(p.login)));
    const eligible = contacts.filter(
      (c) => c.state === "active" && c.roles[key] === LIVE_EDIT && !taken.has(lc(c.login)),
    );
    const row = el("div", "coedit-row coedit-pick");
    if (eligible.length === 0) {
      row.append(el("span", "coedit-note", t.noInvitable));
      return row;
    }
    if (!eligible.some((c) => c.login === pick)) pick = eligible[0]?.login ?? "";
    const select = el("select", "coedit-select");
    select.setAttribute("aria-label", t.pickContact);
    for (const c of eligible) {
      const opt = el("option", undefined, `@${cleanText(c.displayLogin, LOGIN_MAX)}`);
      opt.value = c.login;
      select.append(opt);
    }
    select.value = pick;
    select.addEventListener("change", () => {
      pick = select.value;
    });
    row.append(select);
    row.append(
      small(
        t.sendInvite,
        () => {
          const login = select.value;
          if (login === "") return;
          run(async () => {
            const r = await api.coeditInvite({ sid: o.sid, login });
            if (r.ok) {
              picking = false;
              return undefined;
            }
            return (t.inviteReason as Record<string, string>)[r.reason] ?? t.inviteFailed;
          }, t.inviteFailed);
        },
        "people-btn people-btn--pri coedit-btn",
      ),
    );
    return row;
  };

  const startStrip = (name: string): HTMLElement => {
    const t = T();
    const wrap = el("div", "coedit-start");
    const sec = el("section", "coedit-row");
    sec.setAttribute("aria-label", t.aria);
    sec.append(lbl(t.share), el("span", "coedit-grow"));
    const start = (files: string[] | "open"): void =>
      run(async () => {
        const r = await api.coeditStart({ project: name, files });
        if (r.ok) {
          paths = "";
          choosing = false;
          return undefined;
        }
        const base = (t.startReason as Record<string, string>)[r.reason] ?? t.startFailed;
        return r.file !== undefined ? `${base}: ${cleanText(r.file, PATH_MAX)}` : base;
      }, t.startFailed);
    sec.append(small(t.shareOpen, () => start("open"), "people-btn people-btn--pri coedit-btn"));
    sec.append(
      small(t.sharePaths, () => {
        choosing = !choosing;
        render();
      }),
    );
    wrap.append(sec);
    if (choosing) {
      const row = el("div", "coedit-row coedit-pick");
      const area = el("textarea", "coedit-paths mono");
      area.rows = 2;
      area.placeholder = t.pathsPlaceholder;
      area.dir = "ltr";
      area.value = paths;
      area.addEventListener("input", () => {
        paths = area.value;
      });
      row.append(area);
      row.append(
        small(
          t.shareChosen,
          () => {
            const list = paths
              .split("\n")
              .map((l) => l.trim())
              .filter((l) => l !== "");
            if (list.length > MAX_START_FILES) {
              fail(t.tooMany(MAX_START_FILES));
              return;
            }
            start(list.length > 0 ? list : "open");
          },
          "people-btn people-btn--pri coedit-btn",
        ),
      );
      wrap.append(row);
    }
    return wrap;
  };

  const joinedStrip = (j: CoeditStatus["joined"][number]): HTMLElement => {
    const t = T();
    const sec = el("section", "coedit-row");
    sec.setAttribute("aria-label", t.aria);
    const head = el("span", "coedit-title");
    head.append(el("span", "coedit-live"), avatar(cleanText(j.owner, LOGIN_MAX), { size: "sm" }));
    const text = el("span");
    text.append(t.editingWith, bdi(who(j.owner)));
    head.append(text);
    sec.append(head);
    if (!j.ready) sec.append(el("span", "coedit-note", t.syncing));
    sec.append(sep(), lbl(t.sharedFiles), ...fileChips(j.sid, j.files));
    const others = alsoHere(j).filter((l) => lc(l) !== lc(j.owner));
    if (others.length > 0) {
      sec.append(sep(), lbl(t.alsoHere));
      for (const login of others) {
        const a = avatar(cleanText(login, LOGIN_MAX), { size: "sm" });
        a.title = who(login);
        a.setAttribute("aria-label", who(login));
        sec.append(a);
      }
    }
    sec.append(el("span", "coedit-grow"), el("span", "coedit-note", t.untouched));
    sec.append(
      small(t.leave, () =>
        run(async () => {
          await api.coeditLeave({ sid: j.sid });
          return undefined;
        }, t.leaveFailed),
      ),
    );
    return sec;
  };

  const invitationStrip = (i: CoeditStatus["invitations"][number]): HTMLElement => {
    const t = T();
    const sec = el("section", "coedit-row");
    sec.setAttribute("aria-label", t.aria);
    const head = el("span", "coedit-title");
    head.append(el("span", "coedit-live"), avatar(cleanText(i.owner, LOGIN_MAX), { size: "sm" }));
    const text = el("span");
    text.append(bdi(who(i.owner)), t.invitesYou);
    head.append(text, el("span", "coedit-note", ` · ${t.files(i.files.length)}`));
    sec.append(head, el("span", "coedit-grow"));
    sec.append(
      small(
        t.join,
        () =>
          run(async () => {
            const r = await api.coeditJoin({ sid: i.sid });
            return r.ok
              ? undefined
              : ((t.joinReason as Record<string, string>)[r.reason] ?? t.joinFailed);
          }, t.joinFailed),
        "people-btn people-btn--pri coedit-btn",
      ),
    );
    return sec;
  };

  const pathList = (prefix: string, files: readonly string[]): HTMLElement => {
    const box = el("div", "coedit-warn");
    box.append(prefix);
    files.slice(0, MAX_LISTED_FILES).forEach((f, n) => {
      if (n > 0) box.append(", ");
      box.append(pathBdi(f, PATH_MAX));
    });
    return box;
  };

  const notes = (o: CoeditStatus["owned"][number]): HTMLElement[] => {
    const t = T();
    const out: HTMLElement[] = [];
    if (o.conflicts.length > 0) out.push(pathList(t.changedOnDisk, o.conflicts));
    if (o.problems.length > 0)
      out.push(
        pathList(
          t.notShared,
          o.problems.map((p) => p.file),
        ),
      );
    return out;
  };

  function render(): void {
    if (disposed) return;
    const children: HTMLElement[] = [];
    const project = currentView() === "workspace" ? shown : undefined;
    if (project !== undefined) {
      const key = keyOf(project);
      const owned = status.owned.filter((o) =>
        key !== undefined ? lc(o.projectKey) === lc(key) : o.project === project,
      );
      for (const o of owned) {
        children.push(ownedStrip(o), ...notes(o));
        if (picking) children.push(invitePicker(o));
      }
      const mine = (k: string): boolean => key !== undefined && lc(k) === lc(key);
      // Someone else's session (joined or invited) for this project: show only that row.
      const takingPart =
        status.joined.some((j) => mine(j.projectKey)) ||
        status.invitations.some((i) => mine(i.projectKey));
      if (owned.length === 0 && signedIn && key !== undefined && !takingPart)
        children.push(startStrip(project));
      if (key !== undefined) {
        for (const j of status.joined) if (mine(j.projectKey)) children.push(joinedStrip(j));
        for (const i of status.invitations)
          if (mine(i.projectKey)) children.push(invitationStrip(i));
      }
      // The start control alone is not worth showing a participant-only error under.
      if (children.length > 0 && error !== undefined)
        children.push(el("div", "coedit-warn", error));
    }
    const focused = document.activeElement;
    const keep =
      focused !== null &&
      host.contains(focused) &&
      (focused.tagName === "TEXTAREA" || focused.tagName === "SELECT")
        ? focused.tagName.toLowerCase()
        : undefined;
    host.replaceChildren(...children);
    if (keep !== undefined) (host.querySelector(keep) as HTMLElement | null)?.focus();
    const next = children.length > 0;
    host.hidden = !next;
    if (next !== visible) {
      visible = next;
      onLayout();
    }
  }

  const loadStatus = (): void => {
    api
      .coeditStatus()
      .then((s) => {
        if (disposed) return;
        status = s;
        render();
      })
      .catch(() => undefined);
  };
  const loadCollab = (): void => {
    api
      .collabStatus()
      .then((s) => {
        if (disposed) return;
        signedIn = s.state === "signed-in";
        render();
      })
      .catch(() => undefined);
    api
      .collabContacts()
      .then((list) => {
        if (disposed) return;
        contacts = list;
        render();
      })
      .catch(() => undefined);
    api
      .collabProjects()
      .then((list) => {
        if (disposed) return;
        projects = list;
        render();
      })
      .catch(() => undefined);
  };

  api.onCoedit((next) => {
    if (disposed) return;
    status = next;
    render();
  });
  api.onCollab((update) => {
    if (disposed) return;
    // A contacts push carries the list itself: use it rather than racing a re-read.
    if ("contacts" in update) {
      contacts = update.contacts;
      render();
    }
    loadCollab();
  });
  loadStatus();
  loadCollab();

  // Wrapping changes the strip's height with no show/hide; the native view must follow.
  let observer: ResizeObserver | undefined;
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(() => {
      if (!disposed && visible) onLayout();
    });
    observer.observe(host);
  }

  return {
    show(project) {
      if (disposed) return;
      if (project !== shown) {
        picking = false;
        choosing = false;
        error = undefined;
      }
      shown = project;
      render();
    },
    dispose() {
      disposed = true;
      observer?.disconnect();
    },
  };
}

// The workspace owns when the strip is wanted; this module-level pair (like room-view's) lets
// renderWorkspace say so without importing a handle, and views.ts changes re-apply it.
let mounted: CoeditStripHandle | undefined;
let wanted: string | undefined;

export function installCoeditStrip(handle: CoeditStripHandle): void {
  mounted = handle;
  handle.show(wanted);
}

/** `project` when the selected project's active tab is an Editor tab, else undefined. */
export function showCoeditStrip(project: string | undefined): void {
  wanted = project;
  syncCoeditStrip();
}

export function syncCoeditStrip(): void {
  mounted?.show(currentView() === "workspace" ? wanted : undefined);
}

onViewChange(syncCoeditStrip);
