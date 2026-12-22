// The People view's left column: search, Direct / Groups / Rooms, the New group picker and the
// "N connect requests waiting" footer. The search box and the group picker are created once
// (the picker once per open) so a push never drops what is being typed or ticked.
import type { Contact } from "@jarvis/core";
import type { ChatSummary } from "../src/core/collab-chat.js";
import { cleanText } from "./collab-text.js";
import { icon } from "./collab-icons.js";
import { avatar, badge, bdi } from "./collab-ui.js";
import { contactDisplay, contactLine } from "./status-ui.js";
import { createActivity } from "./people-activity.js";
import {
  type Ctx,
  T,
  at,
  btn,
  displayName,
  el,
  groupName,
  iconBtn,
  isSelf,
  lc,
  online,
  projectName,
  threadPart,
} from "./people-shared.js";

export type PeopleList = {
  el: HTMLElement;
  /** Where the Calls page puts its left part (search, Call button, devices). */
  callsHost: HTMLElement;
  render(): void;
  /** Opens the Activity log, as its bell does. */
  openActivity(): void;
  /** The requests footer for the empty states; undefined with nothing waiting. */
  requestsFooter(): HTMLElement | undefined;
};

export function createList(ctx: Ctx): PeopleList {
  const { s } = ctx;
  const root = el("aside", "people-list");
  const searchRow = el("div", "people-search-row");
  const searchLabel = el("label", "people-search");
  const search = el("input", "people-search-input");
  search.type = "search";
  search.placeholder = T().search;
  search.setAttribute("aria-label", T().search);
  search.autocomplete = "off";
  searchLabel.append(icon("search", 15), search);
  // The bell opens the Activity log (a popover over the view); its count follows pushes.
  const activity = createActivity(ctx);
  searchRow.append(
    searchLabel,
    activity.button,
    iconBtn(T().addPerson, "plus", () => ctx.opts.onAddPerson()),
  );
  const groupHost = el("div", "people-group-host");
  const body = el("div", "people-list-body");
  const foot = el("div", "people-requests-host");
  foot.hidden = true;
  // Chats · Calls · Groups (design/collab/beta2/calls-page.html).
  const tabs = el("div", "people-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", T().peopleTabs);
  const order = ["chats", "calls", "groups"] as const;
  const tabButtons = order.map((k) => {
    const b = el(
      "button",
      "people-tab",
      k === "chats" ? T().tabChats : k === "calls" ? T().tabCalls : T().tabGroups,
    );
    b.type = "button";
    b.setAttribute("role", "tab");
    b.dataset["tab"] = k;
    b.addEventListener("click", () => {
      s.tab = k;
      ctx.render();
    });
    b.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (step === 0) return;
      e.preventDefault();
      const rtl = getComputedStyle(root).direction === "rtl" ? -1 : 1;
      const next = order[(order.indexOf(k) + step * rtl + 3) % 3] as (typeof order)[number];
      s.tab = next;
      ctx.render();
      (tabs.querySelector(`[data-tab="${next}"]`) as HTMLButtonElement | null)?.focus();
    });
    return b;
  });
  tabs.append(...tabButtons);
  const callsHost = el("div", "people-calls-host");
  callsHost.hidden = true;
  root.append(tabs, searchRow, groupHost, body, callsHost, foot, activity.popover);

  search.addEventListener("input", () => {
    s.query = search.value;
    render();
  });

  const matches = (...fields: Array<string | undefined>): boolean => {
    const q = lc(s.query.trim());
    return q === "" || fields.some((f) => f !== undefined && lc(f).includes(q));
  };

  const rowShell = (selected: boolean, onClick: () => void): HTMLButtonElement => {
    const row = el("button", `people-row${selected ? " is-selected" : ""}`);
    row.type = "button";
    if (selected) row.setAttribute("aria-current", "true");
    row.addEventListener("click", onClick);
    return row;
  };

  const rowText = (title: Node | string, sub: Array<Node | string>): HTMLElement => {
    const box = el("span", "people-row-text");
    const t = el("span", "people-row-title");
    t.append(title);
    const sb = el("span", "people-row-sub");
    sb.append(...sub);
    box.append(t, sb);
    return box;
  };

  const unreadPill = (n: number): HTMLElement => {
    const pill = badge(n);
    pill.classList.add("people-unread");
    pill.setAttribute("aria-label", T().unreadAria(n));
    return pill;
  };

  /** What a conversation's pill shows: its main feed. The thread replies are on "Threads". */
  const mainUnread = (c: ChatSummary | undefined): number =>
    c === undefined ? 0 : Math.max(0, c.unread - threadPart(c));

  /** "Threads" at the top of the list: its pill is every unread reply in a thread I am in. */
  const threadsRow = (): HTMLElement => {
    const n = s.convs.reduce((sum, c) => sum + threadPart(c), 0);
    const row = rowShell(s.threadsOpen, () => ctx.showThreads());
    row.dataset["threads"] = "1";
    const glyph = el("span", "people-ibtn");
    glyph.append(icon("threads", 15));
    row.append(glyph, rowText(T().threadsTitle, [T().threadsHint]));
    if (n > 0) row.append(unreadPill(n));
    return row;
  };

  const directConv = (c: Contact): ChatSummary | undefined =>
    s.convs.find((v) => v.kind === "direct" && v.members.some((m) => lc(m) === c.login));

  const contactSub = (c: Contact): Array<Node | string> => {
    if (c.state === "blocked") return [T().blocked];
    // Presence is only online/offline: there is no last-seen time to show.
    if (!online(s, c.login)) return [T().offlineNever];
    // A presence status: "Busy · In a meeting until 15:00" (status-ui.ts).
    const line = contactLine(c.login, true);
    if (line !== undefined) return [bdi(line)];
    const first = Object.keys(c.roles)[0];
    if (first === undefined) return [T().online];
    return [`${T().online} · ${T().on} `, el("span", "mono", cleanText(projectName(s, first), 40))];
  };

  const roomRow = (title: string, project: string, hostedBy: Array<Node | string>): HTMLElement => {
    const row = rowShell(false, () => ctx.opts.onOpenRoom?.(project));
    const glyph = el("span", "people-ibtn");
    glyph.append(icon("hash", 15));
    row.append(
      glyph,
      rowText(bdi(cleanText(title, 60)), [
        el("span", "mono", cleanText(project, 40)),
        " · ",
        ...hostedBy,
      ]),
    );
    return row;
  };

  const render = (): void => {
    for (const b of tabButtons) {
      const on = b.dataset["tab"] === s.tab;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    }
    const calls = s.tab === "calls";
    searchRow.hidden = calls;
    groupHost.hidden = calls;
    body.hidden = calls;
    callsHost.hidden = !calls;
    const nodes: HTMLElement[] = [];
    if (!calls && matches(T().threadsTitle)) {
      const sec = el("div", "people-section");
      sec.append(threadsRow());
      nodes.push(sec);
    }
    const showChats = s.tab === "chats";
    const showGroups = s.tab !== "calls";
    const direct = s.contacts.filter(
      (c) =>
        (c.state === "active" || c.state === "blocked") && matches(c.login, c.displayLogin, c.name),
    );
    if (direct.length > 0 && showChats) {
      const sec = el("div", "people-section");
      sec.append(el("div", "people-lbl", T().direct));
      for (const c of direct) {
        const selected =
          !s.threadsOpen && s.selection?.kind === "direct" && s.selection.login === c.login;
        const row = rowShell(selected, () => ctx.select({ kind: "direct", login: c.login }));
        row.append(
          avatar(c.login, { name: c.name, status: contactDisplay(c.login, online(s, c.login)) }),
          rowText(bdi(displayName(c)), contactSub(c)),
        );
        const n = mainUnread(directConv(c));
        if (n > 0) row.append(unreadPill(n));
        sec.append(row);
      }
      nodes.push(sec);
    }

    const groupSec = el("div", "people-section");
    groupSec.append(el("div", "people-lbl", T().groups));
    for (const g of s.convs.filter((c) => c.kind === "group" && matches(c.title, ...c.members))) {
      const selected = !s.threadsOpen && s.selection?.kind === "group" && s.selection.conv === g.id;
      const row = rowShell(selected, () => ctx.select({ kind: "group", conv: g.id }));
      const stack = el("span", "people-stack");
      for (const m of g.members.filter((x) => !isSelf(s, x)).slice(0, 2)) {
        stack.append(avatar(m, { size: "sm" }));
      }
      const onlineN = g.members.filter((m) => !isSelf(s, m) && online(s, m)).length;
      row.append(stack, rowText(bdi(groupName(s, g)), [T().people(g.members.length, onlineN)]));
      if (mainUnread(g) > 0) row.append(unreadPill(mainUnread(g)));
      groupSec.append(row);
    }
    if (matches(T().newGroup)) {
      const open = groupHost.childElementCount > 0;
      const newGroup = rowShell(open, toggleGroup);
      const plus = el("span", "people-ibtn");
      plus.append(icon("plus", 15));
      newGroup.append(plus, rowText(T().newGroup, [T().newGroupHint]));
      groupSec.append(newGroup);
    }
    if (groupSec.childElementCount > 1 && showGroups) nodes.push(groupSec);

    const roomRows: HTMLElement[] = [];
    for (const entry of s.rooms) {
      for (const r of entry.hosted?.rooms ?? []) {
        if (matches(r.title, entry.project)) {
          roomRows.push(roomRow(r.title || entry.project, entry.project, [T().hostedByYou]));
        }
      }
      for (const remote of entry.remote) {
        for (const r of remote.rooms) {
          if (!matches(r.title, entry.project, remote.host)) continue;
          roomRows.push(
            roomRow(r.title || entry.project, entry.project, [
              `${T().hostedByPre} `,
              bdi(at(remote.host)),
            ]),
          );
        }
      }
    }
    if (roomRows.length > 0 && showChats) {
      const sec = el("div", "people-section");
      sec.append(el("div", "people-lbl", T().rooms), ...roomRows);
      nodes.push(sec);
    }
    if (s.query !== "" && nodes.length === 0)
      nodes.push(el("div", "people-note", T().nothingFound));
    body.replaceChildren(...nodes);

    const f = requestsFooter();
    foot.hidden = f === undefined;
    foot.replaceChildren(...(f ? [f] : []));
  };

  const requestsFooter = (): HTMLElement | undefined => {
    if (s.requestCount === 0) return undefined;
    const box = el("div", "people-requests");
    box.append(
      el("span", undefined, T().requestsWaiting(s.requestCount)),
      btn(T().openInbox, () => ctx.opts.onOpenInbox(), "people-link"),
    );
    return box;
  };

  // The picker is built once per open and only its own state changes afterwards.
  function toggleGroup(): void {
    if (groupHost.childElementCount > 0) {
      groupHost.replaceChildren();
      render();
      return;
    }
    const picked = new Set<string>();
    const box = el("div", "people-group-pick");
    const title = el("input", "people-control");
    title.placeholder = T().groupTitle;
    title.maxLength = 80;
    title.dir = "auto";
    const err = el("div", "people-error");
    err.hidden = true;
    const create = btn(
      T().createGroup,
      () => {
        const t = title.value.trim();
        err.hidden = true;
        ctx.api
          .chatCreateGroup({ members: [...picked], ...(t === "" ? {} : { title: t }) })
          .then(async ({ conv }) => {
            groupHost.replaceChildren();
            await ctx.refreshConvs();
            ctx.select({ kind: "group", conv });
          })
          .catch(() => {
            err.textContent = T().failed;
            err.hidden = false;
          });
      },
      "people-btn people-btn--pri",
    );
    create.disabled = true;
    const checks: HTMLInputElement[] = [];
    const sync = (): void => {
      create.disabled = picked.size < 1;
      for (const cb of checks) cb.disabled = !cb.checked && picked.size >= 3;
    };
    box.append(
      el("div", "people-lbl", T().newGroup),
      el("div", "people-muted", T().groupPick),
      title,
    );
    for (const c of s.contacts.filter((x) => x.state === "active")) {
      const label = el("label", "people-check");
      const cb = el("input");
      cb.type = "checkbox";
      cb.addEventListener("change", () => {
        if (cb.checked) picked.add(c.login);
        else picked.delete(c.login);
        sync();
      });
      checks.push(cb);
      label.append(cb, bdi(at(c.displayLogin)));
      box.append(label);
    }
    box.append(err, el("div", "people-actions-row"));
    const actions = box.lastElementChild as HTMLElement;
    actions.append(
      create,
      btn(
        T().cancel,
        () => {
          groupHost.replaceChildren();
          render();
        },
        "people-link",
      ),
    );
    groupHost.append(box);
    render();
  }

  return { el: root, callsHost, render, openActivity: activity.open, requestsFooter };
}
