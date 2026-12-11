// The Slack-style message box (beta 2, design/collab/beta2/chat-composer.html): a formatting
// toolbar toggled by Aa, the text box (⏎ sends, ⇧⏎ is a new line, ⌘B/⌘I/⌘U format), and a
// bottom bar with attach, emoji, GIF, @mention, video clip, voice message, / commands and
// Send ▾ (send later). One popover at a time; Esc or a click elsewhere closes it.
//
// The text box stays a <textarea>: formatting is the markup chat-markup.ts renders, so what is
// typed is exactly what is sent and stored.
import type { GifResult } from "../src/core/giphy.js";
import { type Format, applyFormat, gifLine, mentionQuery, slashQuery } from "./chat-markup.js";
import { createEmojiPicker, noteEmojiUse } from "./chat-emoji-picker.js";
import { createDateTimePicker } from "./date-time-picker.js";
import { replaceShortcodes, searchShortcodes } from "./emoji-data.js";
import { avatar, bdi } from "./collab-ui.js";
import { formatBytes } from "./format.js";
import { type PeopleApi, T, el, isolate } from "./people-shared.js";

export type MentionCandidate = { login: string; label: string; agent: boolean };
export type SlashCommand = "call" | "share-view" | "request" | "snippet";
/** Older names that open the Request popover. */
const REQUEST_ALIASES = new Set(["ask", "ask-agent", "propose"]);
export type SlashEntry = { cmd: SlashCommand; desc: string; off?: string };
export type ClipKind = "voice" | "video";
export type ClipTarget = { conv: string; thread?: string };

export type ComposerApi = Pick<
  PeopleApi,
  "chatGifStatus" | "chatGifSearch" | "chatGifMedia" | "chatArmClip"
>;

export type ComposerOpts = {
  api: ComposerApi;
  /** The thread panel's box: no commands and no send later. */
  thread?: boolean;
  /** "edit": changing one sent message. Keeps the toolbar, emoji, mentions and shortcodes; no
   *  attach, GIF, recording, commands or send later. `send` saves, Esc calls `onCancel`. */
  mode?: "edit";
  onCancel?(): void;
  placeholder(): string;
  mentions(): MentionCandidate[];
  commands(): SlashEntry[];
  /** "@login" when "When … is online" applies (a 1:1), else undefined. */
  laterOnline(): string | undefined;
  /** Sends the text; resolves false when it failed (the text is then kept). */
  send(text: string): Promise<boolean>;
  schedule(text: string, when: { sendAt?: number; whenOnline?: true }): Promise<boolean>;
  runCommand(cmd: SlashCommand, rest: string): void;
  attach(): void;
  /** Sends the pending attachments (pasted or dropped files) to the conversation (and thread)
   *  of `target`, one after another; resolves false when one failed (they are then kept). */
  sendFiles?(files: File[], target: ClipTarget, sent?: (file: File) => void): Promise<boolean>;
  /** Where a recording started now will go (the conversation, and thread, of this moment);
   *  undefined refuses to record. Taken when recording starts, never when it ends. */
  clipTarget(): ClipTarget | undefined;
  clip(kind: ClipKind, data: Blob, target: ClipTarget): void;
  typing(): void;
  openSettings(): void;
  fail(message: string): void;
};

export type Composer = {
  el: HTMLElement;
  input: HTMLTextAreaElement;
  getDraft(): string;
  setDraft(text: string): void;
  focus(): void;
  /** Stops a recording (or one still starting) and throws it away: the microphone and camera
   *  are released. Called on a conversation switch, a route change and thread-panel close. */
  cancelRecording(): void;
  /** Drops the pending attachments (a conversation or thread change: they were meant for the
   *  one they were added in). */
  clearPending(): void;
  /** Adds pasted or dropped files as pending attachments (chips above the text box). */
  addFiles(files: File[]): void;
  /** Re-reads the placeholder and the send button's state. */
  render(): void;
  /** Inserts text at the caret (a picked emoji, a snippet fence). */
  insert(text: string, caretBack?: number): void;
  /** Removes the listener this composer put on the document. Call when it is thrown away. */
  dispose(): void;
};

const sameTarget = (a: ClipTarget | undefined, b: ClipTarget | undefined): boolean =>
  a?.conv === b?.conv && a?.thread === b?.thread;

const MAX_TEXT_BYTES = 16 * 1024;
/** The attach button's limit (collab-files FILE_MAX_BYTES). */
const ATTACH_MAX_BYTES = 25 * 1024 * 1024;
const VOICE_MAX_MS = 5 * 60_000;
const VIDEO_MAX_MS = 2 * 60_000;
/** Below the core's 11 MiB clip cap, with room for the last chunk. */
const CLIP_STOP_BYTES = 10 * 1024 * 1024;
const TYPING_EVERY_MS = 3_000;
const GIF_DEBOUNCE_MS = 350;
const SVG_NS = "http://www.w3.org/2000/svg";

/** A stroke icon from fixed path data (the design's own glyphs). */
function glyph(paths: string[], extra?: (svg: SVGSVGElement) => void): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("chat-svg");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  extra?.(svg);
  return svg;
}
const rect = (x: number, y: number, w: number, h: number, r: number) => (svg: SVGSVGElement) => {
  const e = document.createElementNS(SVG_NS, "rect");
  for (const [k, v] of Object.entries({ x, y, width: w, height: h, rx: r }))
    e.setAttribute(k, String(v));
  svg.prepend(e);
};
const circle = (cx: number, cy: number, r: number) => (svg: SVGSVGElement) => {
  const e = document.createElementNS(SVG_NS, "circle");
  for (const [k, v] of Object.entries({ cx, cy, r })) e.setAttribute(k, String(v));
  svg.prepend(e);
};

export const ICONS = {
  link: () =>
    glyph([
      "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
    ]),
  ol: () => glyph(["M10 6h11M10 12h11M10 18h11M4 6h1v4M4 10h2M4 14h2l-2 3h2"]),
  ul: () => glyph(["M9 6h12M9 12h12M9 18h12M4.5 6h.01M4.5 12h.01M4.5 18h.01"]),
  quote: () => glyph(["M5 5v14M10 7h10M10 12h10M10 17h7"]),
  code: () => glyph(["m8 8-4 4 4 4M16 8l4 4-4 4M14 5l-4 14"]),
  codeBlock: () => glyph(["m9 10-2 2 2 2M15 10l2 2-2 2"], rect(3, 4, 18, 16, 2)),
  emoji: () => glyph(["M8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01"], circle(12, 12, 9)),
  mention: () => glyph(["M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"], circle(12, 12, 4)),
  video: () => glyph(["m16 10 5-3v10l-5-3"], rect(3, 6, 13, 12, 2)),
  mic: () => glyph(["M5 11a7 7 0 0 0 14 0M12 18v3"], rect(9, 3, 6, 11, 3)),
  slash: () => glyph(["m14 8-4 8"], rect(4, 4, 16, 16, 3)),
  send: () => glyph(["M4 12 20 4l-4 16-4-7z"]),
  thread: () => glyph(["M21 12a8 8 0 0 1-11.6 7.2L4 20l1-4.6A8 8 0 1 1 21 12z"]),
  edit: () => glyph(["M4 20h4L19 9l-4-4L4 16z"]),
  pin: () => glyph(["M9 4h6l-1 6 4 4H6l4-4zM12 14v7"]),
  search: () => glyph(["m20 20-4.5-4.5"], circle(11, 11, 6)),
  close: () => glyph(["M6 6l12 12M18 6 6 18"]),
  check: () => glyph(["m5 12 5 5 9-10"]),
};

function ib(
  label: string,
  content: Node | string,
  onClick: () => void,
  cls = "chat-ib",
): HTMLButtonElement {
  const b = el("button", cls);
  b.type = "button";
  b.setAttribute("aria-label", label);
  b.title = label;
  b.append(content);
  b.addEventListener("click", onClick);
  return b;
}

export function createComposer(o: ComposerOpts): Composer {
  const T_ = T();
  const edit = o.mode === "edit";
  const root = el(
    "div",
    `chat-comp${o.thread ? " chat-comp--thread" : ""}${edit ? " chat-comp--edit" : ""}`,
  );
  const toolbar = el("div", "chat-tb");
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", T_.formatting);
  const input = el("textarea", "people-input chat-input");
  input.rows = 1;
  input.dir = "auto";
  const recStrip = el("div", "chat-rec");
  recStrip.hidden = true;
  const bar = el("div", "chat-bb");
  const popHost = el("div", "chat-pop-host");
  /** Pasted or dropped files waiting for Send. */
  const pendingStrip = el("div", "chat-pending");
  pendingStrip.hidden = true;
  root.append(popHost, toolbar, pendingStrip, input, recStrip, bar);
  let pending: File[] = [];
  /** Where they were added: they are never sent anywhere else. */
  let pendingTarget: ClipTarget | undefined;
  let thumbs: string[] = [];
  const clearPending = (): void => {
    pending = [];
    drawPending();
  };
  function drawPending(): void {
    for (const u of thumbs) URL.revokeObjectURL?.(u);
    thumbs = [];
    pendingStrip.hidden = pending.length === 0;
    pendingStrip.replaceChildren(
      ...pending.map((file) => {
        const chip = el("div", "chat-pending-chip");
        if (file.type.startsWith("image/") && typeof URL.createObjectURL === "function") {
          const url = URL.createObjectURL(file);
          thumbs.push(url);
          const img = el("img", "chat-pending-th");
          img.alt = "";
          img.src = url;
          chip.append(img);
        }
        const name = el("span", "chat-pending-name", file.name);
        name.title = file.name;
        chip.append(
          name,
          el("span", "chat-pending-size", formatBytes(file.size)),
          ib(T_.removeAttachment, ICONS.close(), () => {
            pending = pending.filter((f) => f !== file);
            drawPending();
            render();
          }),
        );
        return chip;
      }),
    );
  }
  function addFiles(files: File[]): void {
    if (o.sendFiles === undefined) return;
    const here = o.clipTarget();
    if (pending.length > 0 && !sameTarget(pendingTarget, here)) pending = [];
    pendingTarget = here;
    for (const file of files) {
      if (file.size === 0) o.fail(T_.fileEmpty);
      else if (file.size > ATTACH_MAX_BYTES) o.fail(T_.fileTooBig);
      else pending.push(file);
    }
    drawPending();
    render();
    input.focus();
  }

  let showToolbar = true;
  let busy = false;
  let lastTyping = 0;

  const grow = (): void => {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 220)}px`;
  };

  // ---- formatting ----------------------------------------------------------------------------
  const format = (f: Format): void => {
    const r = applyFormat(input.value, input.selectionStart, input.selectionEnd, f);
    input.value = r.value;
    input.focus();
    input.setSelectionRange(r.start, r.end);
    grow();
    render();
  };
  const fmtButtons: [Format, string, () => Node | string][] = [
    ["b", T_.fmtBold, () => el("b", undefined, "B")],
    ["i", T_.fmtItalic, () => el("i", "chat-ib-i", "I")],
    ["u", T_.fmtUnderline, () => el("u", undefined, "U")],
    ["s", T_.fmtStrike, () => el("s", undefined, "S")],
    ["link", T_.fmtLink, ICONS.link],
    ["ol", T_.fmtOl, ICONS.ol],
    ["ul", T_.fmtUl, ICONS.ul],
    ["quote", T_.fmtQuote, ICONS.quote],
    ["code", T_.fmtCode, ICONS.code],
    ["pre", T_.fmtCodeBlock, ICONS.codeBlock],
  ];
  fmtButtons.forEach(([f, label, content], i) => {
    if (i === 4 || i === 7) toolbar.append(el("span", "chat-sep"));
    // Keep the selection: a mousedown on a toolbar button must not blur the text box.
    const b = ib(label, content(), () => format(f));
    b.addEventListener("mousedown", (e) => e.preventDefault());
    toolbar.append(b);
  });

  // ---- popovers ------------------------------------------------------------------------------
  type PopKind = "emoji" | "gif" | "mention" | "slash" | "later" | "shortcode";
  let pop: { kind: PopKind; el: HTMLElement; keys?: (e: KeyboardEvent) => boolean } | undefined;
  const closePop = (refocus = true): void => {
    if (pop === undefined) return;
    pop = undefined;
    popHost.replaceChildren();
    for (const b of bar.querySelectorAll("[aria-expanded]"))
      b.setAttribute("aria-expanded", "false");
    if (refocus) input.focus();
  };
  const openPop = (
    kind: PopKind,
    node: HTMLElement,
    keys?: (e: KeyboardEvent) => boolean,
  ): void => {
    pop = { kind, el: node, ...(keys ? { keys } : {}) };
    popHost.replaceChildren(node);
    bar.querySelector(`[data-pop="${kind}"]`)?.setAttribute("aria-expanded", "true");
  };
  const togglePop = (kind: PopKind, build: () => void): void => {
    if (pop?.kind === kind) closePop();
    else {
      closePop(false);
      build();
    }
  };
  const onDocMouseDown = (e: MouseEvent): void => {
    if (pop !== undefined && !root.contains(e.target as Node)) closePop(false);
  };
  document.addEventListener("mousedown", onDocMouseDown);
  root.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (pop !== undefined) {
      e.preventDefault();
      e.stopPropagation();
      closePop();
    } else if (edit && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      o.onCancel?.();
    }
  });

  /** A keyboard-navigable list popover (mentions, commands, send later). */
  const listPop = <V>(
    kind: PopKind,
    cls: string,
    items: { value: V; row: HTMLElement; off?: string }[],
    choose: (v: V) => void,
  ): void => {
    const box = el("div", `chat-pop ${cls}`);
    box.setAttribute("role", "listbox");
    let at = items.findIndex((x) => x.off === undefined);
    const mark = (): void =>
      items.forEach((x, i) => {
        x.row.classList.toggle("is-on", i === at);
        x.row.setAttribute("aria-selected", String(i === at));
      });
    items.forEach((x, i) => {
      x.row.setAttribute("role", "option");
      x.row.classList.add("chat-mrow");
      if (x.off !== undefined) {
        x.row.classList.add("is-off");
        x.row.title = x.off;
        x.row.setAttribute("aria-disabled", "true");
      }
      x.row.addEventListener("mousedown", (e) => e.preventDefault());
      x.row.addEventListener("click", () => {
        if (x.off === undefined) choose(x.value);
      });
      x.row.addEventListener("mouseenter", () => {
        at = i;
        mark();
      });
      box.append(x.row);
    });
    mark();
    openPop(kind, box, (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const d = e.key === "ArrowDown" ? 1 : -1;
        for (let n = 0; n < items.length; n++) {
          at = (at + d + items.length) % items.length;
          if (items[at]?.off === undefined) break;
        }
        mark();
        return true;
      }
      if ((e.key === "Enter" || e.key === "Tab") && at >= 0 && items[at]?.off === undefined) {
        choose(items[at]?.value as V);
        return true;
      }
      return false;
    });
  };

  // @mentions
  const mentionPop = (): void => {
    const q = mentionQuery(input.value, input.selectionStart);
    if (q === undefined) {
      if (pop?.kind === "mention") closePop(false);
      return;
    }
    const found = o
      .mentions()
      .filter((m) => m.login.startsWith(q.query) || m.label.toLowerCase().includes(q.query))
      .slice(0, 8);
    if (found.length === 0) {
      if (pop?.kind === "mention") closePop(false);
      return;
    }
    listPop(
      "mention",
      "chat-mentionpop",
      found.map((m) => {
        const row = el("div");
        const name = el("b");
        name.append(bdi(m.label));
        const handle = el("span", "chat-mrow-x");
        handle.append(bdi(`@${m.login}`));
        row.append(
          avatar(m.agent ? m.login.replace(/-agent$/, "") : m.login, { size: "sm" }),
          name,
          handle,
        );
        return { value: m, row };
      }),
      (m) => {
        const at = mentionQuery(input.value, input.selectionStart);
        if (at === undefined) return;
        input.setRangeText(`@${m.login} `, at.at, input.selectionStart, "end");
        closePop();
        render();
      },
    );
  };

  // :shortcodes, Slack-style: ":" and two letters suggest emoji.
  const SHORTCODE_TYPED = /(^|[\s([{])(:[a-z0-9_+-]{2,32})$/;
  const shortcodePop = (): void => {
    const m = SHORTCODE_TYPED.exec(input.value.slice(0, input.selectionStart).toLowerCase());
    const found = m ? searchShortcodes((m[2] as string).slice(1)) : [];
    if (m === null || found.length === 0) {
      if (pop?.kind === "shortcode") closePop(false);
      return;
    }
    const typed = m[2] as string;
    listPop(
      "shortcode",
      "chat-mentionpop chat-codepop",
      found.map((x) => {
        const row = el("div");
        row.append(
          el("span", "chat-code-emoji", x.emoji),
          el("span", "chat-mrow-x", `:${x.code}:`),
        );
        return { value: x.emoji, row };
      }),
      (emoji) => {
        const end = input.selectionStart;
        input.setRangeText(emoji, end - typed.length, end, "end");
        noteEmojiUse(emoji);
        closePop();
        render();
      },
    );
  };

  // / commands
  const slashPop = (): void => {
    const q = o.thread || edit ? undefined : slashQuery(input.value, input.selectionStart);
    if (q === undefined) {
      if (pop?.kind === "slash") closePop(false);
      return;
    }
    const found = o.commands().filter((c) => c.cmd.startsWith(q));
    if (found.length === 0) {
      if (pop?.kind === "slash") closePop(false);
      return;
    }
    listPop(
      "slash",
      "chat-slashpop",
      found.map((c) => {
        const row = el("div", "chat-srow");
        row.append(el("b", undefined, `/${c.cmd}`), el("span", undefined, c.off ?? c.desc));
        return { value: c.cmd, row, ...(c.off === undefined ? {} : { off: c.off }) };
      }),
      (cmd) => {
        closePop();
        if (cmd === "request") {
          input.value = "/request ";
          input.setSelectionRange(input.value.length, input.value.length);
          render();
          return;
        }
        input.value = "";
        grow();
        render();
        o.runCommand(cmd, "");
      },
    );
  };

  // emoji
  const emojiPop = (): void =>
    togglePop("emoji", () => {
      const picker = createEmojiPicker({
        onPick: (e) => {
          closePop(false);
          insert(e);
        },
        onClose: () => closePop(),
      });
      openPop("emoji", picker.el);
      picker.focus();
    });

  // GIFs: the core searches GIPHY and fetches every image; here they are data: URLs.
  const gifPop = (): void =>
    togglePop("gif", () => {
      const box = el("div", "chat-pop chat-gifpop");
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-label", T_.gif);
      openPop("gif", box);
      o.api.chatGifStatus().then(
        (st) => {
          if (pop?.el !== box) return;
          if (!st.configured) {
            const note = el("div", "chat-pop-note", T_.gifNoKey);
            const go = el("button", "people-btn", T_.gifOpenSettings);
            go.type = "button";
            go.addEventListener("click", () => {
              closePop(false);
              o.openSettings();
            });
            box.append(note, go);
            return;
          }
          buildGifSearch(box);
        },
        () => box.append(el("div", "chat-pop-note", T_.gifFailed)),
      );
    });

  const buildGifSearch = (box: HTMLElement): void => {
    const search = el("input", "chat-pop-search");
    search.type = "search";
    search.placeholder = T_.searchGifs;
    search.setAttribute("aria-label", T_.searchGifs);
    const tabs = el("div", "chat-pop-tabs");
    const grid = el("div", "chat-gif-grid");
    const status = el("div", "chat-pop-empty");
    status.setAttribute("aria-live", "polite");
    const foot = el("div", "chat-pop-foot", T_.gifNote);
    box.append(search, tabs, grid, status, foot);
    const presets: [string, string][] = [
      [T_.gifTrending, ""],
      [T_.gifReactions, "reaction"],
      [T_.gifThanks, "thank you"],
    ];
    let query = "";
    let gen = 0;
    const tabEls = presets.map(([label, q]) => {
      const b = el("button", "chat-pop-tab", label);
      b.type = "button";
      b.addEventListener("click", () => {
        search.value = "";
        run(q);
      });
      tabs.append(b);
      return [b, q] as const;
    });
    const run = (q: string): void => {
      query = q;
      for (const [b, x] of tabEls) b.classList.toggle("is-on", search.value === "" && x === q);
      const mine = ++gen;
      status.textContent = T_.gifLoading;
      grid.replaceChildren();
      o.api.chatGifSearch({ query: q }).then(
        (r) => {
          if (mine !== gen) return;
          if (!r.ok) {
            status.textContent =
              r.reason === "invalid-key"
                ? T_.gifBadKey
                : r.reason === "no-key"
                  ? T_.gifNoKey
                  : T_.gifFailed;
            return;
          }
          status.textContent = r.results.length === 0 ? T_.gifNone : "";
          for (const g of r.results) grid.append(gifCell(g));
        },
        () => {
          if (mine === gen) status.textContent = T_.gifFailed;
        },
      );
    };
    const gifCell = (g: GifResult): HTMLElement => {
      const b = el("button", "chat-gif-cell");
      b.type = "button";
      b.setAttribute("aria-label", T_.gifAlt(g.title));
      b.title = g.title;
      const img = el("img");
      img.alt = T_.gifAlt(g.title);
      o.api.chatGifMedia({ url: g.preview }).then(
        (src) => {
          if (src?.startsWith("data:image/")) img.src = src;
        },
        () => undefined,
      );
      b.append(img);
      b.addEventListener("click", () => {
        closePop();
        void o
          .send(gifLine({ url: g.url, width: g.width, height: g.height }))
          .then(() => input.focus());
      });
      return b;
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    search.addEventListener("input", () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        if (search.value.trim() !== query) run(search.value.trim());
      }, GIF_DEBOUNCE_MS);
    });
    search.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closePop();
      }
    });
    run("");
    search.focus();
  };

  // Send later
  const laterPop = (): void =>
    togglePop("later", () => {
      const text = input.value;
      if (text.trim() === "") return;
      const now = new Date();
      const in30 = now.getTime() + 30 * 60_000;
      const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
      type Choice = "in30" | "tomorrow" | "online" | "custom";
      const who = o.laterOnline();
      const items: { value: Choice; row: HTMLElement }[] = [
        { value: "in30", row: el("div", undefined, T_.laterIn30) },
        { value: "tomorrow", row: el("div", undefined, T_.laterTomorrow) },
        ...(who === undefined
          ? []
          : [
              { value: "online" as const, row: el("div", undefined, T_.laterOnline(isolate(who))) },
            ]),
        { value: "custom", row: el("div", undefined, T_.laterCustom) },
      ];
      listPop("later", "chat-laterpop", items, (c) => {
        if (c === "custom") return customLater();
        const when =
          c === "in30"
            ? { sendAt: in30 }
            : c === "tomorrow"
              ? { sendAt: tomorrow.getTime() }
              : { whenOnline: true as const };
        closePop();
        scheduleText(when);
      });
    });
  const customLater = (): void => {
    const box = el("div", "chat-pop chat-laterpop chat-laterpop--pick");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", T_.laterPick);
    const label = el("div", "chat-pop-lbl", T_.laterPick);
    const err = el("div", "people-error");
    err.hidden = true;
    // Jarvis's own picker (date-time-picker.ts): quick picks, a month calendar, a time field.
    const picker = createDateTimePicker({
      // An hour from now, on the 15-minute grid.
      initial: Math.ceil((Date.now() + 60 * 60_000) / 900_000) * 900_000,
      onQuickPick: (t) => {
        closePop();
        scheduleText({ sendAt: t });
      },
    });
    const go = el("button", "people-btn people-btn--pri", T_.schedule);
    go.type = "button";
    go.addEventListener("click", () => {
      const t = picker.value();
      if (t === undefined || t <= Date.now()) {
        err.textContent = T_.laterPast;
        err.hidden = false;
        return;
      }
      closePop();
      scheduleText({ sendAt: t });
    });
    const cancel = el("button", "people-btn", T_.cancel);
    cancel.type = "button";
    cancel.addEventListener("click", () => closePop());
    const actions = el("div", "chat-later-actions");
    actions.append(cancel, go);
    box.append(label, picker.el, err, actions);
    openPop("later", box);
    picker.focus();
  };
  const scheduleText = (when: { sendAt?: number; whenOnline?: true }): void => {
    const text = replaceShortcodes(input.value);
    if (text.trim() === "") return;
    input.value = "";
    grow();
    render();
    void o.schedule(text, when).then((ok) => {
      if (!ok && input.value === "") {
        input.value = text;
        grow();
        render();
      }
    });
  };

  // ---- recording -------------------------------------------------------------------------------
  type Rec = {
    kind: ClipKind;
    recorder: MediaRecorder;
    stream: MediaStream;
    chunks: Blob[];
    bytes: number;
    started: number;
    timer: ReturnType<typeof setInterval>;
    cancelled: boolean;
    audio?: AudioContext;
    target: ClipTarget;
  };
  let rec: Rec | undefined;
  /** Bumped by every cancel: a start still waiting for the arm or getUserMedia gives up. */
  let recGen = 0;
  const stopTracks = (s: MediaStream): void => {
    for (const t of s.getTracks()) t.stop();
  };
  const endRecording = (send: boolean): void => {
    const r = rec;
    if (r === undefined) return;
    r.cancelled = !send;
    clearInterval(r.timer);
    if (r.recorder.state !== "inactive") r.recorder.stop();
    else finish(r);
  };
  const finish = (r: Rec): void => {
    stopTracks(r.stream);
    void r.audio?.close().catch(() => undefined);
    rec = undefined;
    recStrip.hidden = true;
    recStrip.replaceChildren();
    input.hidden = false;
    render();
    if (r.cancelled || r.chunks.length === 0) return;
    const blob = new Blob(r.chunks, { type: r.kind === "voice" ? "audio/webm" : "video/webm" });
    if (blob.size > 11 * 1024 * 1024) {
      o.fail(T_.clipTooBig);
      return;
    }
    o.clip(r.kind, blob, r.target);
  };
  const startRecording = async (kind: ClipKind): Promise<void> => {
    if (rec !== undefined) return;
    closePop(false);
    const target = o.clipTarget();
    if (target === undefined) {
      o.fail(T_.clipNeedsOnline);
      return;
    }
    const gen = ++recGen;
    let stream: MediaStream;
    try {
      if (!(await o.api.chatArmClip({ audio: true, video: kind === "video" }))) {
        o.fail(T_.micDenied);
        return;
      }
      stream = await navigator.mediaDevices.getUserMedia(
        kind === "voice"
          ? { audio: true }
          : { audio: true, video: { width: { ideal: 640 }, height: { ideal: 360 } } },
      );
    } catch {
      if (gen === recGen) o.fail(T_.micDenied);
      return;
    }
    if (gen !== recGen || rec !== undefined) {
      stopTracks(stream);
      return;
    }
    const mime =
      kind === "voice"
        ? ["audio/webm;codecs=opus", "audio/webm"]
        : ["video/webm;codecs=vp8,opus", "video/webm"];
    const mimeType = mime.find((m) => MediaRecorder.isTypeSupported(m));
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, {
        ...(mimeType === undefined ? {} : { mimeType }),
        audioBitsPerSecond: kind === "voice" ? 32_000 : 48_000,
        ...(kind === "video" ? { videoBitsPerSecond: 500_000 } : {}),
      });
    } catch {
      stopTracks(stream);
      o.fail(T_.micDenied);
      return;
    }
    const max = kind === "voice" ? VOICE_MAX_MS : VIDEO_MAX_MS;
    const started = Date.now();
    const clock = el("span", "chat-rec-t mono", "0:00");
    const r: Rec = {
      kind,
      recorder,
      stream,
      chunks: [],
      bytes: 0,
      started,
      cancelled: false,
      target,
      timer: setInterval(() => {
        // Out of sight (another route, the view gone): the recording is dropped, not sent.
        if (!root.isConnected || root.closest("[hidden]") !== null) {
          endRecording(false);
          return;
        }
        const ms = Date.now() - started;
        const sec = Math.floor(ms / 1000);
        clock.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
        if (ms >= max) endRecording(true);
      }, 250),
    };
    rec = r;
    recorder.addEventListener("dataavailable", (e) => {
      if (e.data.size === 0) return;
      r.chunks.push(e.data);
      r.bytes += e.data.size;
      if (r.bytes >= CLIP_STOP_BYTES) endRecording(true);
    });
    recorder.addEventListener("stop", () => finish(r));
    recorder.start(1000);
    // The strip: a red dot, a live level meter (voice) or the camera preview (video), the time.
    const wave = el("span", "chat-wave chat-wave--live");
    const bars = Array.from({ length: 24 }, () => {
      const i = el("i");
      wave.append(i);
      return i;
    });
    const preview = kind === "video" ? el("video", "chat-rec-preview") : undefined;
    if (preview) {
      preview.muted = true;
      preview.autoplay = true;
      preview.playsInline = true;
      preview.srcObject = stream;
    }
    try {
      const ac = new AudioContext();
      r.audio = ac;
      const an = ac.createAnalyser();
      an.fftSize = 64;
      ac.createMediaStreamSource(stream).connect(an);
      const data = new Uint8Array(an.frequencyBinCount);
      let n = 0;
      const tick = (): void => {
        if (rec !== r) return;
        an.getByteTimeDomainData(data);
        let peak = 0;
        for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
        const bar = bars[n++ % bars.length];
        if (bar) bar.style.height = `${4 + Math.round((peak / 128) * 20)}px`;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    } catch {
      // No meter; the recording itself goes on.
    }
    const cancel = ib(T_.cancelRecording, ICONS.close(), () => endRecording(false));
    const stop = ib(
      T_.stopRecording,
      ICONS.check(),
      () => endRecording(true),
      "chat-ib chat-ib--go",
    );
    recStrip.replaceChildren(
      el("span", "chat-rec-dot"),
      el("span", "chat-rec-lbl", kind === "voice" ? T_.voiceMessage : T_.videoClip),
      ...(preview ? [preview] : [wave]),
      clock,
      cancel,
      stop,
    );
    recStrip.hidden = false;
    input.hidden = true;
    render();
    stop.focus();
  };
  recStrip.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      endRecording(false);
    }
  });

  // ---- bottom bar --------------------------------------------------------------------------
  const plus = ib(T_.attach, "＋", () => o.attach(), "chat-plus");
  const aa = ib(T_.hideFormatting, el("span", "chat-aa", "Aa"), () => {
    showToolbar = !showToolbar;
    render();
  });
  const popBtn = (
    kind: PopKind,
    label: string,
    content: Node,
    run: () => void,
  ): HTMLButtonElement => {
    const b = ib(label, content, run);
    b.dataset["pop"] = kind;
    b.setAttribute("aria-haspopup", "dialog");
    b.setAttribute("aria-expanded", "false");
    return b;
  };
  const emojiBtn = popBtn("emoji", T_.emoji, ICONS.emoji(), emojiPop);
  const gifBtn = popBtn("gif", T_.gif, el("span", "chat-gif-badge", "GIF"), gifPop);
  const mentionBtn = ib(T_.mention, ICONS.mention(), () => {
    insert(
      input.selectionStart > 0 && !/\s$/.test(input.value.slice(0, input.selectionStart))
        ? " @"
        : "@",
    );
    mentionPop();
  });
  const videoBtn = ib(T_.recordVideo, ICONS.video(), () => void startRecording("video"));
  const micBtn = ib(T_.recordVoice, ICONS.mic(), () => void startRecording("voice"));
  const slashBtn = ib(T_.commands, ICONS.slash(), () => {
    if (pop?.kind === "slash") return closePop();
    input.value = "/";
    input.focus();
    input.setSelectionRange(1, 1);
    slashPop();
  });
  const hint = el("span", "chat-hint", T_.composerHint);
  const send = el("div", "chat-send");
  const s1 = ib(edit ? T_.save : T_.send, ICONS.send(), () => void sendText(), "chat-send-1");
  const s2 = ib(T_.sendLater, "▾", laterPop, "chat-send-2");
  s2.dataset["pop"] = "later";
  s2.setAttribute("aria-haspopup", "listbox");
  s2.setAttribute("aria-expanded", "false");
  send.append(s1, ...(o.thread || edit ? [] : [s2]));
  const cancelBtn = ib(T_.cancel, ICONS.close(), () => o.onCancel?.());
  if (edit) {
    hint.textContent = T_.editHint;
    bar.append(aa, emojiBtn, mentionBtn, hint, cancelBtn, send);
  } else {
    bar.append(
      plus,
      aa,
      emojiBtn,
      gifBtn,
      mentionBtn,
      el("span", "chat-sep"),
      videoBtn,
      micBtn,
      ...(o.thread ? [] : [el("span", "chat-sep"), slashBtn]),
      hint,
      send,
    );
  }

  // ---- sending -------------------------------------------------------------------------------
  const COMMAND_RE = /^\/(call|share-view|request|ask|ask-agent|propose|snippet)(?:\s+([\s\S]*))?$/;
  async function sendText(): Promise<void> {
    if (busy) return;
    // :joy: and friends go out as the emoji (older peers and phones show them as typed).
    const text = replaceShortcodes(input.value);
    // An edit never carries attachments: pending files wait for the next real send.
    if (text.trim() === "" && (edit || pending.length === 0)) return;
    const cmd = o.thread || edit || text.trim() === "" ? null : COMMAND_RE.exec(text.trim());
    if (cmd) {
      const name = (REQUEST_ALIASES.has(cmd[1] ?? "") ? "request" : cmd[1]) as SlashCommand;
      const entry = o.commands().find((c) => c.cmd === name);
      if (entry?.off !== undefined) {
        o.fail(entry.off);
        return;
      }
      input.value = "";
      grow();
      render();
      o.runCommand(name, cmd[2] ?? "");
      return;
    }
    if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
      o.fail(T_.limit16k);
      return;
    }
    busy = true;
    if (pending.length > 0 && !edit) {
      const target = o.clipTarget();
      if (target === undefined) o.fail(T_.openConversationFirst);
      else if (!sameTarget(pendingTarget, target)) {
        // Added for another conversation or thread: never sent to this one.
        const dropped = pending.length;
        busy = false;
        clearPending();
        o.fail(T_.attachmentsDropped(dropped));
        render();
        return;
      }
      const sent =
        target !== undefined &&
        (await o
          .sendFiles?.([...pending], target, (file) => {
            // A chip that went never goes again, whatever happens to the next ones.
            pending = pending.filter((f) => f !== file);
            drawPending();
          })
          .catch(() => false));
      if (sent !== true) {
        busy = false;
        render();
        return;
      }
      clearPending();
      if (text.trim() === "") {
        busy = false;
        input.focus();
        render();
        return;
      }
    }
    input.value = "";
    grow();
    render();
    const ok = await o.send(text).catch(() => false);
    busy = false;
    // Back to typing: nothing (a re-render, the thread panel) may have taken the focus away
    // unless the user moved it somewhere on purpose.
    const away = document.activeElement;
    if (away === null || away === document.body || root.contains(away)) input.focus();
    // Keep what they typed unless they have started something new.
    if (!ok && input.value === "") {
      input.value = text;
      grow();
    }
    render();
  }

  function insert(text: string, caretBack = 0): void {
    input.focus();
    input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
    const c = input.selectionStart - caretBack;
    input.setSelectionRange(c, c);
    grow();
    render();
  }

  input.addEventListener("input", () => {
    grow();
    render();
    mentionPop();
    slashPop();
    if (pop?.kind !== "mention" && pop?.kind !== "slash") shortcodePop();
    const now = Date.now();
    if (!edit && input.value.trim() !== "" && now - lastTyping >= TYPING_EVERY_MS) {
      lastTyping = now;
      o.typing();
    }
  });
  input.addEventListener("click", () => mentionPop());
  // A pasted screenshot or copied file becomes a pending attachment. Text wins: office apps put
  // a picture of the cells next to the text, and that paste is the text.
  input.addEventListener("paste", (e) => {
    const data = e.clipboardData;
    const files = [...(data?.files ?? [])];
    if (files.length === 0 || o.sendFiles === undefined) return;
    // "Copy image" in a browser writes the bitmap plus an <img> as html (and, off macOS, its URL
    // as text): no text. A spreadsheet's html has text of its own.
    const plain = (data?.getData("text/plain") ?? "").trim();
    const html = data?.getData("text/html") ?? "";
    const doc = html === "" ? undefined : new DOMParser().parseFromString(html, "text/html");
    const htmlText = (doc?.body.textContent ?? "").trim();
    // The parsed attribute: entities (&amp;) are decoded, as in the plain-text copy of the URL.
    const imgSrc = doc?.querySelector("img")?.getAttribute("src") ?? undefined;
    const hasText = (htmlText !== "" || plain !== "") && !(htmlText === "" && plain === imgSrc);
    if (hasText && files.every((f) => f.type.startsWith("image/"))) return;
    e.preventDefault();
    addFiles(files);
  });
  input.addEventListener("keydown", (e) => {
    if (pop?.keys?.(e)) {
      e.preventDefault();
      return;
    }
    if (e.key === "Escape" && pending.length > 0) {
      e.preventDefault();
      clearPending();
      render();
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && !e.shiftKey) {
      const f = ({ b: "b", i: "i", u: "u" } as const)[e.key.toLowerCase() as "b" | "i" | "u"];
      if (f !== undefined) {
        e.preventDefault();
        format(f);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void sendText();
    }
  });

  function render(): void {
    toolbar.hidden = !showToolbar;
    aa.classList.toggle("is-on", showToolbar);
    aa.setAttribute("aria-pressed", String(showToolbar));
    aa.setAttribute("aria-label", showToolbar ? T_.hideFormatting : T_.showFormatting);
    aa.title = aa.getAttribute("aria-label") ?? "";
    input.placeholder = o.placeholder();
    input.setAttribute("aria-label", input.placeholder);
    const empty = input.value.trim() === "" && pending.length === 0;
    send.classList.toggle("is-idle", empty);
    s2.disabled = empty;
    const recording = rec !== undefined;
    for (const b of [videoBtn, micBtn]) b.disabled = recording;
  }

  render();
  return {
    el: root,
    input,
    getDraft: () => input.value,
    setDraft(text) {
      input.value = text;
      grow();
      render();
    },
    focus: () => input.focus(),
    cancelRecording() {
      recGen++;
      endRecording(false);
    },
    addFiles,
    clearPending,
    render,
    insert,
    dispose: () => document.removeEventListener("mousedown", onDocMouseDown),
  };
}
