// "Set status message…" and Out of office (design/collab/beta2/statuses.html, the dialog):
// emoji + text (100 characters), "clear after" (1 hour, today, this week, a chosen date and
// time, never) and, for Out of office, the optional automatic reply with its switch. Built once,
// on first open, and appended to <body>; collab-modal.ts gives it Esc, the Tab trap and the
// hosted-view hold.
import { createDateTimePicker } from "./date-time-picker.js";
import type { ChosenStatus, SetStatusInput } from "../src/core/collab-status.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { createModal, type Modal } from "./collab-modal.js";
import { choiceLabel, myStatus, setStatus, statusIcon } from "./status-ui.js";

export const STATUS_DIALOG_HOLD = "status-dialog";
const TEXT_MAX = 100;
const EMOJI_MAX = 16;
const REPLY_MAX = 500;
const HOUR = 3_600_000;

export type ClearAfter = "hour" | "today" | "week" | "pick" | "never";

/** When "clear after" ends, from `now` (local time). Undefined: never. */
export function clearAfterAt(choice: ClearAfter, now: Date, picked?: number): number | undefined {
  switch (choice) {
    case "hour":
      return now.getTime() + HOUR;
    case "today": {
      const d = new Date(now);
      d.setHours(23, 59, 59, 999);
      return d.getTime();
    }
    case "week": {
      // The end of the coming Saturday (Saturday itself: tonight).
      const d = new Date(now);
      d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7));
      d.setHours(23, 59, 59, 999);
      return d.getTime();
    }
    case "pick":
      return picked;
    case "never":
      return undefined;
  }
}

/** `<input type="datetime-local">`'s value for a time, in local time. */
export function localInputValue(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** The time an `<input type="datetime-local">` value names (local), or undefined. */
export function parseLocalInput(v: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (m === null) return undefined;
  const [, y, mo, d, h, mi] = m.map(Number) as number[];
  const t = new Date(y ?? 0, (mo ?? 1) - 1, d ?? 1, h ?? 0, mi ?? 0).getTime();
  return Number.isFinite(t) ? t : undefined;
}

type Dialog = { open(status?: ChosenStatus): void; modal: Modal; root: HTMLElement };
let dialog: Dialog | undefined;

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  if (className !== undefined) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
};

function build(): Dialog {
  const T = MESSAGES.statusUi(PRIMARY_LANGUAGE);
  const host = el("div", "status-dlg-host");
  host.hidden = true;
  const box = el("div", "status-dlg");
  const head = el("div", "status-dlg-h");
  head.id = "status-dlg-title";
  box.setAttribute("aria-labelledby", head.id);
  const body = el("div", "status-dlg-b");

  // Status message: emoji + text.
  const msgField = el("div", "status-f");
  const msgLabel = el("label", undefined, T.message);
  msgLabel.htmlFor = "status-dlg-text";
  const msgRow = el("div", "status-inp");
  const emoji = el("input", "status-emoji");
  emoji.type = "text";
  emoji.maxLength = EMOJI_MAX;
  emoji.placeholder = "🙂";
  emoji.setAttribute("aria-label", T.emoji);
  const text = el("input", "status-text");
  text.id = "status-dlg-text";
  text.type = "text";
  text.maxLength = TEXT_MAX;
  text.placeholder = T.messagePlaceholder;
  msgRow.append(emoji, text);
  msgField.append(msgLabel, msgRow);

  // Clear after: a radio group of chips, plus the date picker for "pick".
  const clearField = el("div", "status-f");
  const clearLabel = el("div", "status-lbl");
  clearLabel.id = "status-dlg-clear";
  const chips = el("div", "status-chips");
  chips.setAttribute("role", "radiogroup");
  chips.setAttribute("aria-labelledby", clearLabel.id);
  const choices: Array<[ClearAfter, string]> = [
    ["hour", T.hour],
    ["today", T.today],
    ["week", T.week],
    ["pick", T.pick],
    ["never", T.never],
  ];
  let clear: ClearAfter = "never";
  const chipEls = new Map<ClearAfter, HTMLButtonElement>();
  // Jarvis's own date and time picker (date-time-picker.ts), the same as Send later's.
  const picker = createDateTimePicker({ initial: Date.now() + 24 * HOUR, quickPicks: true });
  const pickerBox = el("div", "status-pick");
  pickerBox.setAttribute("role", "group");
  pickerBox.setAttribute("aria-label", T.pickLabel);
  pickerBox.append(picker.el);
  const paintChips = (): void => {
    for (const [k, b] of chipEls) {
      b.setAttribute("aria-checked", String(k === clear));
      b.tabIndex = k === clear ? 0 : -1;
      b.classList.toggle("status-chip--on", k === clear);
    }
    pickerBox.hidden = clear !== "pick";
  };
  for (const [k, label] of choices) {
    const b = el("button", "status-chip", label);
    b.type = "button";
    b.setAttribute("role", "radio");
    b.addEventListener("click", () => {
      clear = k;
      paintChips();
      if (k === "pick") picker.focus();
    });
    chipEls.set(k, b);
    chips.append(b);
  }
  chips.addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const keys = choices.map(([k]) => k);
    const rtl = document.documentElement.dir === "rtl";
    const fwd = e.key === "ArrowDown" || e.key === (rtl ? "ArrowLeft" : "ArrowRight");
    const i = keys.indexOf(clear);
    clear = keys[(i + (fwd ? 1 : -1) + keys.length) % keys.length] ?? "never";
    paintChips();
    chipEls.get(clear)?.focus();
  });
  clearField.append(clearLabel, chips, pickerBox);

  // Out of office: the automatic reply and its switch.
  const replyField = el("div", "status-f");
  const replyLabel = el("label", undefined, T.autoReply);
  replyLabel.htmlFor = "status-dlg-reply";
  const reply = el("textarea", "status-inp status-ta");
  reply.id = "status-dlg-reply";
  reply.maxLength = REPLY_MAX;
  reply.rows = 3;
  reply.placeholder = T.autoReplyPlaceholder;
  replyField.append(replyLabel, reply);
  const tog = el("div", "status-tog");
  const sw = el("button", "status-sw");
  sw.type = "button";
  sw.id = "status-dlg-switch";
  sw.setAttribute("role", "switch");
  const swLabel = el("span", undefined, T.autoReplySwitch);
  swLabel.id = "status-dlg-switch-label";
  sw.setAttribute("aria-labelledby", swLabel.id);
  let replyOn = false;
  const paintSwitch = (): void => {
    sw.setAttribute("aria-checked", String(replyOn));
    reply.disabled = !replyOn;
  };
  sw.addEventListener("click", () => {
    replyOn = !replyOn;
    paintSwitch();
    if (replyOn) reply.focus();
  });
  tog.append(sw, swLabel);

  const error = el("div", "status-err");
  error.setAttribute("role", "alert");

  body.append(msgField, clearField, replyField, tog, error);

  const foot = el("div", "status-dlg-f");
  const cancel = el("button", "status-btn", T.cancel);
  cancel.type = "button";
  const save = el("button", "status-btn status-btn--primary", T.save);
  save.type = "button";
  foot.append(cancel, save);
  box.append(head, body, foot);
  host.append(box);
  document.body.append(host);

  const modal = createModal({ host, dialog: box, hostKey: STATUS_DIALOG_HOLD });
  host.addEventListener("pointerdown", (e) => {
    if (e.target === host) modal.hide();
  });
  cancel.addEventListener("click", () => modal.hide());

  let status: ChosenStatus = "available";

  save.addEventListener("click", () => {
    error.textContent = "";
    const t = text.value.trim();
    if ([...t].length > TEXT_MAX) {
      error.textContent = T.tooLong;
      return;
    }
    const e = emoji.value.trim();
    const until = clearAfterAt(clear, new Date(), picker.value());
    if (clear === "pick" && (until === undefined || until <= Date.now())) {
      error.textContent = T.badDate;
      return;
    }
    const input: SetStatusInput = {
      status,
      message: t === "" && e === "" ? null : { ...(e === "" ? {} : { emoji: e }), text: t },
      until: until ?? null,
      ...(status === "ooo"
        ? { autoReply: replyOn && reply.value.trim() !== "" ? reply.value : null }
        : {}),
    };
    save.disabled = true;
    setStatus(input)
      .then(() => modal.hide())
      .catch(() => {
        error.textContent = T.failed;
      })
      .finally(() => {
        save.disabled = false;
      });
  });

  const open = (next?: ChosenStatus): void => {
    const mine = myStatus();
    status = next ?? mine?.chosen ?? "available";
    const same = mine !== undefined && mine.chosen === status;
    head.replaceChildren(statusIcon(status), el("span", undefined, choiceLabel(status)));
    box.setAttribute("aria-label", T.dialogLabel(choiceLabel(status)));
    emoji.value = mine?.message?.emoji ?? "";
    text.value = mine?.message?.text ?? "";
    // Out of office: "clear after" is its end.
    clearLabel.textContent = status === "ooo" ? T.endsAt : T.clearAfter;
    if (mine?.until !== undefined && mine.until > Date.now()) {
      clear = "pick";
      picker.set(mine.until);
    } else {
      clear = status === "ooo" ? "week" : "never";
      picker.set(Date.now() + 24 * HOUR);
    }
    const ooo = status === "ooo";
    replyField.hidden = !ooo;
    tog.hidden = !ooo;
    reply.value = same ? (mine?.autoReply ?? "") : "";
    replyOn = ooo && reply.value !== "";
    error.textContent = "";
    paintChips();
    paintSwitch();
    modal.show(text);
  };
  return { open, modal, root: host };
}

/** Opens the dialog for `status` (default: my current one). */
export function openStatusDialog(status?: ChosenStatus): void {
  dialog ??= build();
  dialog.open(status);
}

/** Test seam. */
export function resetStatusDialog(): void {
  dialog?.modal.hide();
  dialog?.root.remove();
  dialog = undefined;
}
