// The People view's middle column: header, thread, the Ask agent / Propose edit popovers, the
// error slot and the composer. The composer and each open popover are built once and kept, so a
// push (or any re-render) never drops typed text; only the thread and header are rebuilt.
import type { Contact } from "@jarvis/core";
import type { ChatMessageView } from "../src/core/collab-chat.js";
import type { TransferView } from "../src/core/collab-files.js";
import { PRIMARY_LANGUAGE } from "../src/messages.js";
import { REASONS, cleanText, formatSize } from "./collab-text.js";
import { icon } from "./collab-icons.js";
import { avatar, bdi } from "./collab-ui.js";
import { contactDisplay, contactLine, renderOooBanner } from "./status-ui.js";
import {
  type Ctx,
  T,
  at,
  btn,
  clock,
  contactOf,
  dayLabel,
  displayName,
  el,
  groupName,
  iconBtn,
  isSelf,
  isolate,
  labelBtn,
  lc,
  online,
  pathBdi,
  projectName,
  selKey,
  selectedConv,
} from "./people-shared.js";

const MAX_TEXT_BYTES = 16 * 1024;
const MAX_SNIPPET_LINES = 200;
const NEAR_BOTTOM_PX = 80;
const FENCE = /^```([^\n]*)\n([\s\S]*?)\n?```$/;

type Item =
  | { at: number; kind: "msg"; m: ChatMessageView }
  | { at: number; kind: "file"; t: TransferView };

type Pop = { kind: "agent" | "edit" | "share"; key: string; el: HTMLElement; refresh(): void };

export type PeopleThread = {
  el: HTMLElement;
  render(): void;
  getDraft(): string;
  setDraft(text: string): void;
};

/** "Sent" / "Delivered" / "Read": the English words are shared with mobile and the tests. */
function receiptWord(m: ChatMessageView, members: number): string {
  const others = Math.max(1, members - 1);
  if (m.read.length >= others) return T().receiptRead;
  if (m.delivered.length >= others) return T().receiptDelivered;
  return T().receiptSent;
}

const reasonText = (reason: string): string =>
  T().reasons[reason] ?? (PRIMARY_LANGUAGE === "en" ? REASONS[reason] : undefined) ?? T().failed;

export function createThread(ctx: Ctx): PeopleThread {
  const { s } = ctx;
  const root = el("main", "people-main");
  const head = el("div", "people-head");
  const thread = el("div", "people-thread");
  const popHost = el("div", "people-pop-host");
  popHost.hidden = true;
  const errorSlot = el("div", "people-error people-error--slot");
  errorSlot.setAttribute("role", "alert");
  errorSlot.hidden = true;
  const offlineNote = el("div", "people-note people-note--bar");
  offlineNote.hidden = true;
  const composer = el("div", "people-composer");
  const attach = iconBtn(T().attach, "paperclip", () => sendFile(), 17);
  const snippet = iconBtn(T().insertSnippet, "code", () => insertFence(), 17);
  const input = el("textarea", "people-input");
  input.rows = 1;
  input.dir = "auto";
  const hint = el("span", "people-hint", T().composerHint);
  const sendBtn = btn("", () => sendText(), "people-btn people-btn--pri");
  sendBtn.append(icon("send", 15), T().send);
  composer.append(attach, snippet, input, hint, sendBtn);
  // Out of office: a banner at the top of the chat with that person (status-ui.ts).
  const oooBanner = el("div", "status-ooo-banner");
  oooBanner.hidden = true;
  root.append(head, oooBanner, thread, popHost, errorSlot, offlineNote, composer);

  let pop: Pop | undefined;
  let lastKey = "";
  let lastCount = 0;

  const growInput = (): void => {
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight}px`;
  };
  input.addEventListener("input", growInput);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendText();
    }
  });

  function insertFence(): void {
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const fence = "```\n\n```";
    input.setRangeText(fence, start, end, "end");
    const caret = start + 4;
    input.setSelectionRange(caret, caret);
    input.focus();
    growInput();
  }

  function sendText(): void {
    const text = input.value;
    const sel = s.selection;
    if (sel === undefined || text.trim() === "") return;
    if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
      ctx.fail(T().limit16k);
      return;
    }
    const summary = selectedConv(s);
    const target =
      summary !== undefined
        ? { conv: summary.id }
        : sel.kind === "direct"
          ? { to: sel.login }
          : undefined;
    if (target === undefined) return;
    input.value = "";
    growInput();
    s.error = undefined;
    ctx.api
      .chatSend({ ...target, text })
      .then(async () => {
        await ctx.refreshConvs();
        await ctx.loadThread();
      })
      .catch(() => {
        // Keep what they typed unless they have started something new.
        if (input.value === "") {
          input.value = text;
          growInput();
        }
        ctx.fail(T().failed);
      });
  }

  function sendFile(): void {
    const summary = selectedConv(s);
    if (summary === undefined) return;
    ctx.api
      .filesPick()
      .then(async (picked) => {
        if (picked) await ctx.api.filesOffer({ conv: summary.id, handle: picked.handle });
        s.error = undefined;
        await ctx.loadThread();
      })
      .catch(() => ctx.fail(T().failed));
  }

  const clearError = (): void => {
    if (s.error === undefined) return;
    s.error = undefined;
    ctx.render();
  };
  const okThenLoad = (): Promise<void> => {
    s.error = undefined;
    return ctx.loadThread();
  };
  const call = (logins: string[], kind: "audio" | "video"): void => {
    ctx.opts.startCall(logins, kind).then(clearError, () => ctx.fail(T().failed));
  };

  // ---- popovers (built once per open) ------------------------------------------------------

  const closePop = (): void => {
    pop = undefined;
    popHost.replaceChildren();
    popHost.hidden = true;
  };

  const openPop = (kind: "agent" | "edit" | "share", c: Contact): void => {
    if (pop?.kind === kind) {
      closePop();
      return;
    }
    if (kind === "share") {
      const shareBox = ctx.shares.sharePop(c, closePop);
      pop = { kind, key: selKey(s.selection), el: shareBox, refresh: () => undefined };
      popHost.replaceChildren(shareBox);
      popHost.hidden = false;
      return;
    }
    const box = el("div", "people-pop");
    const err = el("div", "people-error");
    err.hidden = true;
    const proj = el("select", "people-control");
    proj.setAttribute("aria-label", T().project);
    let busy = false;
    let sendBtn: HTMLButtonElement | undefined;
    // Rebuilt when the project list changes; the chosen project stays chosen.
    const refresh = (): void => {
      const keep = proj.value;
      proj.replaceChildren();
      for (const p of s.projects) {
        const o = el("option", undefined, cleanText(p.name, 60));
        o.value = p.key;
        proj.append(o);
      }
      if (s.projects.length === 0) {
        const o = el("option", undefined, T().noProjects);
        o.value = "";
        proj.append(o);
      } else if (s.projects.some((p) => p.key === keep)) proj.value = keep;
      if (sendBtn !== undefined) {
        sendBtn.disabled = busy || s.projects.length === 0;
        sendBtn.title = s.projects.length === 0 ? T().noProjectsSend : "";
      }
    };
    refresh();
    const submit = (
      label: string,
      run: () => Promise<{ ok: true } | { ok: false; reason: string }>,
    ): HTMLButtonElement => {
      const b = btn(
        label,
        () => {
          if (busy) return;
          busy = true;
          b.disabled = true;
          err.hidden = true;
          run()
            .then((r) => {
              if (r.ok) closePop();
              else {
                err.textContent = reasonText(r.reason);
                err.hidden = false;
              }
            })
            .catch(() => {
              err.textContent = T().failed;
              err.hidden = false;
            })
            .finally(() => {
              busy = false;
              refresh();
            });
        },
        "people-btn people-btn--pri",
      );
      sendBtn = b;
      refresh();
      return b;
    };
    const title = el("div", "people-lbl");
    if (kind === "agent") {
      const text = el("textarea", "people-control people-control--area");
      text.placeholder = T().agentPlaceholder;
      text.dir = "auto";
      title.append(`${T().agentTitlePre} `, bdi(at(c.displayLogin)), T().agentTitlePost);
      box.append(
        title,
        proj,
        text,
        err,
        submit(T().send, () =>
          ctx.api.workSendMessage({ login: c.login, project: proj.value, text: text.value }),
        ),
      );
    } else {
      const t = el("input", "people-control");
      t.placeholder = T().editTitle;
      t.maxLength = 120;
      t.dir = "auto";
      const diff = el("textarea", "people-control people-control--area mono");
      diff.placeholder = T().editDiff;
      diff.dir = "ltr";
      title.textContent = T().proposeEdit;
      box.append(
        title,
        proj,
        t,
        diff,
        err,
        submit(T().sendProposal, () =>
          ctx.api.workProposeEdit({
            login: c.login,
            project: proj.value,
            title: t.value,
            diff: diff.value,
          }),
        ),
      );
    }
    box.append(btn(T().cancel, closePop, "people-link"));
    pop = { kind, key: selKey(s.selection), el: box, refresh };
    popHost.replaceChildren(box);
    popHost.hidden = false;
  };

  // ---- header ------------------------------------------------------------------------------

  const roleLine = (c: Contact): Array<Node | string> => {
    const state = online(s, c.login) ? T().online : T().offlineNever;
    const entry = Object.entries(c.roles)[0];
    if (entry === undefined || c.state === "blocked") return [state];
    return [
      `${state} · `,
      el("span", "mono", cleanText(projectName(s, entry[0]), 40)),
      ` · ${T().roleLabel(entry[1])}`,
    ];
  };

  const callBtn = (
    label: string,
    name: "phone" | "video",
    enabled: boolean,
    offReason: string,
    run: () => void,
  ): HTMLButtonElement => {
    const b = iconBtn(label, name, run, name === "video" ? 17 : 16);
    if (!enabled) {
      b.disabled = true;
      b.setAttribute("aria-disabled", "true");
      b.title = offReason;
      b.setAttribute("aria-label", `${label}: ${offReason}`);
    }
    return b;
  };

  const renderHead = (): void => {
    head.replaceChildren();
    oooBanner.hidden = true;
    const sel = s.selection;
    if (sel === undefined) return;
    if (sel.kind === "direct") {
      const c = contactOf(s, sel.login);
      if (c === undefined) return;
      const text = el("div", "people-head-text");
      const t = el("div", "people-head-title");
      t.append(bdi(displayName(c)));
      if (c.name !== undefined && cleanText(c.name).trim() !== "") {
        const handle = el("span", "people-muted");
        handle.append(bdi(at(c.displayLogin)));
        t.append(" ", handle);
      }
      const sub = el("div", "people-head-sub");
      const line = contactLine(c.login, online(s, c.login));
      if (line !== undefined) sub.append(bdi(line), " · ");
      sub.append(...roleLine(c));
      text.append(t, sub);
      head.append(
        avatar(c.login, { name: c.name, status: contactDisplay(c.login, online(s, c.login)) }),
        text,
      );
      renderOooBanner(oooBanner, c.login, displayName(c), online(s, c.login));
      if (c.state === "active") {
        const on = online(s, c.login);
        const off = T().callOff(isolate(at(c.displayLogin)));
        head.append(
          labelBtn(T().askAgent, "robot", () => openPop("agent", c)),
          labelBtn(T().proposeEdit, "code", () => openPop("edit", c)),
          ...ctx.shares.headerControls(c, () => openPop("share", c)),
          el("span", "people-sep"),
          callBtn(T().voiceCall, "phone", on, off, () => call([c.login], "audio")),
          callBtn(T().videoCall, "video", on, off, () => call([c.login], "video")),
        );
      }
    } else {
      const g = selectedConv(s);
      if (g === undefined) return;
      const stack = el("span", "people-stack");
      for (const m of g.members.slice(0, 4)) stack.append(avatar(m, { size: "sm" }));
      const text = el("div", "people-head-text");
      const t = el("div", "people-head-title");
      t.append(bdi(groupName(s, g)));
      const sub = el("div", "people-head-sub");
      const others = g.members.filter((m) => !isSelf(s, m));
      sub.append(T().you);
      for (const m of others) {
        sub.append(", ", bdi(at(m)), ` (${online(s, m) ? T().online : T().offlineNever})`);
      }
      text.append(t, sub);
      const anyOn = others.some((m) => online(s, m));
      head.append(
        stack,
        text,
        el("span", "people-sep"),
        callBtn(T().groupVoiceCall, "phone", anyOn, T().groupOffline, () => call(others, "audio")),
        callBtn(T().groupVideoCall, "video", anyOn, T().groupOffline, () => call(others, "video")),
      );
    }
    const toggle = iconBtn(s.profileOpen ? T().hideProfile : T().showProfile, "panel", () => {
      s.profileOpen = !s.profileOpen;
      ctx.render();
    });
    toggle.setAttribute("aria-pressed", String(s.profileOpen));
    head.append(toggle);
  };

  // ---- thread ------------------------------------------------------------------------------

  const snippetCard = (text: string): HTMLElement | undefined => {
    const m = FENCE.exec(text.trim());
    if (m === null) return undefined;
    const lang = cleanText(m[1] ?? "").trim();
    const lines = cleanText(m[2] ?? "").split("\n");
    const shown = lines.slice(0, MAX_SNIPPET_LINES);
    const card = el("div", "people-snippet");
    const bar = el("div", "people-snippet-bar");
    bar.append(
      el("span", "people-snippet-lang mono", lang === "" ? T().codeLabel : lang.slice(0, 24)),
    );
    const copy = iconBtn(
      T().copySnippet,
      "copy",
      () => {
        void navigator.clipboard?.writeText(lines.join("\n")).then(
          () => {
            copy.title = T().copied;
          },
          () => undefined,
        );
      },
      14,
    );
    bar.append(copy);
    const pre = el("pre", "people-snippet-pre mono");
    pre.dir = "ltr";
    shown.forEach((line, i) => {
      const row = el("div", "people-snippet-line");
      row.append(el("span", "people-snippet-no", String(i + 1)), el("span", undefined, line));
      pre.append(row);
    });
    if (lines.length > shown.length) {
      pre.append(el("div", "people-snippet-more", T().moreLines(lines.length - shown.length)));
    }
    card.append(bar, pre);
    return card;
  };

  const fileCard = (t: TransferView): HTMLElement => {
    const card = el("div", `people-file${t.direction === "out" ? " people-file--mine" : ""}`);
    const glyph = el("span", "people-ibtn");
    glyph.append(icon("file", 16));
    const info = el("div", "people-file-info");
    const name = pathBdi(t.name);
    const nameLine = el("div", "people-file-name");
    nameLine.append(name);
    const meta = el("div", "people-file-meta");
    if (t.state === "accepted" || t.state === "streaming") {
      meta.textContent = T().fileMoving(formatSize(t.received), formatSize(t.size));
    } else if (t.state === "done" && t.direction === "in") {
      meta.append(`${T().savedTo} `, pathBdi(t.path ?? T().downloads, 300));
    } else {
      let line = formatSize(t.size);
      if (t.state === "offered") line += ` · ${T().fileWaiting}`;
      else if (t.state === "declined") line += ` · ${T().fileDeclined}`;
      else if (t.state === "failed")
        line += ` · ${T().fileFailed}: ${cleanText(t.error ?? "", 120)}`;
      meta.textContent = line;
    }
    info.append(nameLine, meta);
    card.append(glyph, info);
    if (t.direction === "in" && t.state === "offered") {
      card.append(
        btn(T().accept, () => {
          ctx.api.filesAccept({ xfer: t.xfer }).then(okThenLoad, () => ctx.fail(T().failed));
        }),
        btn(T().decline, () => {
          ctx.api.filesDecline({ xfer: t.xfer }).then(okThenLoad, () => ctx.fail(T().failed));
        }),
      );
    }
    return card;
  };

  const renderThread = (): void => {
    const wasNearBottom =
      thread.scrollHeight - thread.scrollTop - thread.clientHeight <= NEAR_BOTTOM_PX;
    thread.replaceChildren();
    const sel = s.selection;
    if (sel === undefined) return;
    const summary = selectedConv(s);
    const members = summary?.members.length ?? 2;
    const isGroup = sel.kind === "group";
    const items: Item[] = [
      ...s.messages.map((m): Item => ({ at: m.at, kind: "msg", m })),
      ...s.transfers.map((t): Item => ({ at: t.createdAt, kind: "file", t })),
    ].sort((a, b) => a.at - b.at);
    for (const w of summary?.unreachable ?? []) {
      const note = el("div", "people-note");
      const isBlocked = contactOf(s, w)?.state === "blocked";
      note.append(bdi(at(w)), isBlocked ? T().blockedNote : T().notYourContact);
      thread.append(note);
    }
    if (items.length === 0) thread.append(el("div", "people-note", T().noMessages));
    const lastOfRun = new Map<number, ChatMessageView>();
    items.forEach((it, i) => {
      const next = items[i + 1];
      if (it.kind === "msg" && it.m.mine && !(next?.kind === "msg" && next.m.mine)) {
        lastOfRun.set(i, it.m);
      }
    });
    let day = "";
    let lastFrom: string | undefined;
    items.forEach((it, i) => {
      const d = new Date(it.at).toDateString();
      if (d !== day) {
        day = d;
        lastFrom = undefined;
        const sep = el("div", "people-day");
        sep.append(el("span"), el("span", "people-lbl", dayLabel(it.at)), el("span"));
        thread.append(sep);
      }
      const from = it.kind === "msg" ? it.m.from : it.t.direction === "in" ? it.t.peer : "";
      const mine = it.kind === "msg" ? it.m.mine : it.t.direction === "out";
      const wrap = el("div", `people-line${mine ? " people-line--mine" : ""}`);
      if (!mine) {
        wrap.append(lastFrom !== from ? avatar(from, { size: "sm" }) : el("span", "people-av-gap"));
      }
      const col = el("div", "people-col");
      if (!mine && isGroup && lastFrom !== from) {
        const nm = el("div", "people-who");
        nm.append(bdi(at(from)));
        col.append(nm);
      }
      if (it.kind === "file") col.append(fileCard(it.t));
      else {
        const snip = snippetCard(it.m.text);
        if (snip !== undefined) col.append(snip);
        else {
          const bubble = el("div", `people-msg${mine ? " people-msg--mine" : ""}`);
          bubble.dir = "auto";
          bubble.textContent = cleanText(it.m.text);
          col.append(bubble);
        }
      }
      wrap.append(col);
      thread.append(wrap);
      lastFrom = mine ? "" : from;
      const m = lastOfRun.get(i);
      if (m !== undefined) {
        const rc = el("div", "people-receipt mono");
        rc.append(icon("checks", 14), `${receiptWord(m, members)} · ${clock(m.at)}`);
        thread.append(rc);
      }
    });
    if (sel.kind === "direct") {
      const login = sel.login;
      for (const o of s.owned) {
        if (!o.participants.some((p) => lc(p.login) === login && p.state === "joined")) continue;
        const line = el("div", "people-system");
        const text = el("span", "people-ellipsis");
        text.append(
          bdi(at(login)),
          ` ${T().joinedSession} · `,
          pathBdi(o.files[0] ?? o.project, 60),
        );
        line.append(el("span", "people-system-dot"), text);
        thread.append(line);
      }
    }
    if (sel.kind === "direct") {
      thread.append(...ctx.outgoing.cards(sel.login), ...ctx.shares.cards(sel.login));
    }
    const key = selKey(sel);
    const count = items.length;
    if (key !== lastKey || count > lastCount || wasNearBottom)
      thread.scrollTop = thread.scrollHeight;
    lastKey = key;
    lastCount = count;
  };

  const render = (): void => {
    const sel = s.selection;
    const c = sel?.kind === "direct" ? contactOf(s, sel.login) : undefined;
    const g = sel?.kind === "group" ? selectedConv(s) : undefined;
    const has = c !== undefined || g !== undefined;
    if (pop !== undefined && (pop.key !== selKey(sel) || c?.state !== "active")) closePop();
    else pop?.refresh();

    head.hidden = !has;
    if (has) {
      renderHead();
      renderThread();
    } else {
      head.replaceChildren();
      oooBanner.hidden = true;
      thread.replaceChildren(el("div", "people-note", T().pickConversation));
      lastKey = "";
      lastCount = 0;
    }

    errorSlot.hidden = s.error === undefined;
    errorSlot.textContent = s.error ?? "";

    const blocked = c?.state === "blocked";
    const isOffline = c !== undefined && !blocked && !online(s, c.login);
    const name = c !== undefined ? at(c.displayLogin) : g !== undefined ? groupName(s, g) : "";
    composer.hidden = !has || blocked;
    input.placeholder = name === "" ? "" : T().messageTo(isolate(name));
    input.setAttribute("aria-label", input.placeholder);
    attach.disabled = selectedConv(s) === undefined;
    offlineNote.hidden = !isOffline;
    offlineNote.replaceChildren();
    if (isOffline && c !== undefined) {
      offlineNote.append(bdi(at(c.displayLogin)), T().offlineQueueTail);
    }
  };

  return {
    el: root,
    render,
    getDraft: () => input.value,
    setDraft(text) {
      input.value = text;
      growInput();
    },
  };
}
