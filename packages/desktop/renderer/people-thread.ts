// The People view's middle column: header, thread, the Ask agent / Propose edit popovers, the
// error slot and the composer (design/collab/beta2/chat-composer.html, Slack-style). The
// composer, the thread panel's composer and each open popover are built once and kept, so a push
// (or any re-render) never drops typed text; only the thread and header are rebuilt.
//
// Everything a contact wrote is untrusted: message text goes through chat-markup.ts, which builds
// nodes with textContent only; names and logins are cleaned and isolated in <bdi>; GIFs and clips
// arrive as data/blob URLs the core fetched or read, never as remote URLs in the page.
import { hostPlatform } from "./keys.js";
import type { Contact, Grant, Point } from "@jarvis/core";
import type { ChatMessageView, ScheduledView } from "../src/core/collab-chat.js";
import type { TaskView } from "../src/core/collab-tasks.js";
import type { TransferView } from "../src/core/collab-files.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import {
  type ClipKind,
  type ClipTarget,
  type Composer,
  ICONS,
  type MentionCandidate,
  type SlashCommand,
  type SlashEntry,
  createComposer,
} from "./chat-composer.js";
import { createEmojiPicker, noteEmojiUse } from "./chat-emoji-picker.js";
import {
  parseAttachmentLine,
  parseAgentReply,
  parseGifLine,
  hideMarkerLines,
  isMarkersOnly,
  parseMarkup,
  plainText,
  renderMarkup,
} from "./chat-markup.js";
import { REASONS, cleanText, formatSize } from "./collab-text.js";
import {
  type PrActions,
  isTracked,
  prHeader,
  prMarkerChip,
  prOffer,
  prPill,
  prRoomOffer,
  roomMarkerRow,
} from "./people-pr.js";
import { openConnectPicker, openFixRoomDialog } from "./fix-room-dialogs.js";
import { type FixPane, mountFixRoomPane } from "./fix-room-pane.js";
import { type TaskActions, taskCard, taskHeader, taskLineRow } from "./people-task.js";
import { refusalOf } from "./task-refusal.js";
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
import {
  followDecision,
  isAtBottom,
  isTextTarget,
  jumpPill,
  scrollBoxToEnd,
  settleStick,
} from "./chat-scroll.js";
import {
  type ChatZoom,
  ZOOM_STEPS,
  floatPlacement,
  loadChatZoom,
  saveChatZoom,
  stepZoom,
} from "./chat-zoom.js";
import {
  SIDE_DEFAULT_PX,
  clampSideWidth,
  loadSideWidth,
  saveSideWidth,
  widthFromPointer,
} from "./chat-side-width.js";

const MAX_SNIPPET_LINES = 200;
/** Consecutive messages from one sender within this run together (no repeated name). */
const RUN_MS = 5 * 60_000;
const TYPING_SHOW_MS = 6_000;
// A voice note from a phone is M4A; the laptop records WebM (kept equal to collab-files.ts).
const CLIP_NAME_RE = /^(?:voice-message-\d{8}-\d{6}\.(?:webm|m4a)|video-clip-\d{8}-\d{6}\.webm)$/;
const WAVE_BARS = 40;

type Item =
  | { at: number; kind: "msg"; m: ChatMessageView }
  | { at: number; kind: "file"; t: TransferView };

type Pop = { kind: "request" | "share"; key: string; el: HTMLElement; refresh(): void };

export type PeopleThread = {
  el: HTMLElement;
  render(): void;
  getDraft(): string;
  setDraft(text: string): void;
  /** Drops any recording in progress (conversation switch, route change, dispose). */
  cancelRecording(): void;
  /** Frees what the thread put on the document (its composers' listeners). */
  dispose(): void;
  /** The People route (or the window) came back into sight: finish a scroll that was deferred. */
  onShown(): void;
  /** True when the main feed shows its newest message (for a jump-to-latest control). */
  isAtBottom(): boolean;
  /** Scrolls the main feed and the open thread to their newest message. */
  scrollToLatest(): void;
  /** The thread whose panel is open now (its first message's id). */
  openThreadId(): string | undefined;
  /** Opens a thread's panel; its first message must be in the loaded messages. */
  openThread(root: string): void;
  /** Shows the fix room pane of the PR thread whose first message is `root` (Reviews → Open fix room). */
  openFixRoom(root: string): void;
  /** Scrolls to a message and flashes it (a thread reply opens its thread's panel). */
  jump(id: string): void;
  /** The Activity log changed (a PR turn found by polling): an open thread reads its lines again. */
  activityChanged(): void;
  /** Chat zoom, a step up (1), down (-1) or back to 100% (0): ⌘+ ⌘− ⌘0 inside People. */
  zoomBy(dir: -1 | 0 | 1): void;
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

// Media the core handed over, kept across re-renders (a push must not restart a playing clip).
/** GIF data: URLs by GIPHY URL, at most GIF_CACHE_MAX entries and GIF_CACHE_BYTES characters. */
const GIF_CACHE_MAX = 100;
const GIF_CACHE_BYTES = 24 * 1024 * 1024;
const gifCache = new Map<string, { p: Promise<string | undefined>; size: number }>();
let gifCacheBytes = 0;
function trimGifCache(): void {
  while (gifCache.size > GIF_CACHE_MAX || gifCacheBytes > GIF_CACHE_BYTES) {
    const [k, v] = gifCache.entries().next().value as [string, { size: number }];
    gifCache.delete(k);
    gifCacheBytes -= v.size;
  }
}
/** Clip players by transfer, with the blob: URL each holds (revoked when it is dropped). */
const PLAYERS_MAX = 50;
const players = new Map<string, { el: HTMLElement; url?: string; media?: HTMLMediaElement }>();
function dropPlayer(xfer: string): void {
  const p = players.get(xfer);
  if (p === undefined) return;
  players.delete(xfer);
  p.media?.pause();
  if (p.url !== undefined) URL.revokeObjectURL(p.url);
}
/** Received pictures by transfer (the element survives a re-render), and those the core could
 *  not give us, which keep their file card. */
const IMAGES_MAX = 50;
const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const IMAGE_NAME_RE = /\.(?:gif|png|jpe?g|webp)$/i;
const IMAGES_BYTES_MAX = 64 * 1024 * 1024;
const IMAGES_FAILED_MAX = 200;
const images = new Map<string, HTMLElement>();
/** Data-URL length held per cached picture. */
const imageBytes = new Map<string, number>();
let imageBytesTotal = 0;
const imagesFailed = new Set<string>();
function dropImage(xfer: string): void {
  images.delete(xfer);
  imageBytesTotal -= imageBytes.get(xfer) ?? 0;
  imageBytes.delete(xfer);
}
/** Evicts the oldest pictures until both the count and the bytes are within bounds. */
function trimImages(): void {
  while (images.size > IMAGES_MAX || imageBytesTotal > IMAGES_BYTES_MAX) {
    const oldest = images.keys().next().value;
    if (oldest === undefined) break;
    dropImage(oldest);
  }
  while (imagesFailed.size > IMAGES_FAILED_MAX) {
    imagesFailed.delete(imagesFailed.values().next().value as string);
  }
}
/** The waveform is drawn only for a voice message this small; above it the bars stay flat. */
const WAVE_DECODE_MAX_BYTES = 2 * 1024 * 1024;
/** Longest clips the recorder makes, with a little slack: a longer one is not played. */
const VOICE_MAX_SEC = 5 * 60 + 5;
const VIDEO_MAX_SEC = 2 * 60 + 5;

/** A clipboard screenshot arrives as "image.png": it gets a name that sorts by time. */
export function pastedName(file: File, now = new Date()): string {
  const generic = /^image\.(png|jpe?g|gif|webp)$/i.exec(file.name);
  if (file.name !== "" && generic === null) return file.name;
  const p = (n: number): string => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  const ext = generic?.[1]?.toLowerCase() ?? (file.type.split("/")[1] || "bin");
  return `pasted-${stamp}.${ext}`;
}

/** One chunk of a big file: a multiple of 3 so every chunk is whole base64, about 8 MiB. */
const OFFER_CHUNK_BYTES = 8 * 1024 * 1024 - 2;

function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result);
      resolve(s.slice(s.indexOf(",") + 1));
    };
    r.onerror = () => reject(new Error("read failed"));
    r.readAsDataURL(blob);
  });
}

function blobOf(data: string, mime: string): Blob {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

const fmtDur = (s: number): string => {
  const t = Number.isFinite(s) ? Math.max(0, Math.round(s)) : 0;
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

export function createThread(ctx: Ctx): PeopleThread {
  const { s } = ctx;
  const root = el("main", "people-main chat-main");
  const head = el("div", "people-head");
  const searchBar = el("div", "chat-search");
  searchBar.hidden = true;
  const thread = el("div", "people-thread chat-feed");
  thread.setAttribute("role", "log");
  const typingLine = el("div", "chat-typing");
  typingLine.setAttribute("aria-live", "polite");
  const sideTypingLine = el("div", "chat-typing chat-typing--side");
  sideTypingLine.setAttribute("aria-live", "polite");
  const popHost = el("div", "people-pop-host");
  popHost.hidden = true;
  const errorSlot = el("div", "people-error people-error--slot");
  errorSlot.setAttribute("role", "alert");
  errorSlot.hidden = true;
  const offlineNote = el("div", "people-note people-note--bar");
  offlineNote.hidden = true;
  const scheduledHost = el("div", "chat-scheduled");
  const side = el("aside", "chat-side");
  side.hidden = true;
  const sideHandle = el("div", "chat-side-handle");
  sideHandle.setAttribute("role", "separator");
  sideHandle.setAttribute("aria-orientation", "vertical");
  sideHandle.setAttribute("aria-label", T().resizeThread);
  sideHandle.tabIndex = 0;
  sideHandle.setAttribute("aria-valuemin", "320");
  const sideTop = el("div", "chat-side-h");
  const sideList = el("div", "chat-side-list");
  const sidePr = el("div", "pr-head-host");
  sidePr.hidden = true;
  const floating = el("div", "chat-float");
  /** "↓ N new messages" / "↓ Jump to latest": a zero-height row over the end of a feed. */
  const jumpButton = (): { wrap: HTMLElement; button: HTMLButtonElement } => {
    const wrap = el("div", "chat-jump-wrap");
    const button = el("button", "chat-jump");
    button.type = "button";
    button.hidden = true;
    wrap.append(button);
    return { wrap, button };
  };
  const mainJump = jumpButton();
  const sideJump = jumpButton();
  // Out of office: a banner at the top of the chat with that person (status-ui.ts).
  const oooBanner = el("div", "status-ooo-banner");
  oooBanner.hidden = true;

  let pop: Pop | undefined;
  let lastKey = "";
  let lastCount = 0;
  let openThread: string | undefined;
  /** The thread whose Activity lines were read on opening (once per open). */
  let markedActivity = "";
  /** `side`: started in the thread panel (the same message may also be a row in the main feed). */
  let editing: { id: string; box: HTMLElement; side: boolean } | undefined;
  let searchQuery = "";
  let pinsOpen = false;
  let marker: { key: string; id: string | undefined } = { key: "", id: undefined };
  let scheduled: ScheduledView[] = [];
  let scheduledKey = "";
  // Who is typing, per conversation and (for a thread reply) thread root: "conv\nthread".
  const typing = new Map<string, Map<string, number>>();
  const typingKey = (conv: string, thread?: string): string => `${conv}\n${thread ?? ""}`;
  // Scrolling (chat-scroll.ts): whether each feed was at its bottom when last seen, and a move
  // that could not happen while the chat was out of sight.
  let stick = true;
  let sideStick = true;
  // A smooth scroll to the bottom is under way: its in-between positions are not "scrolled up".
  let holdMain = false;
  let holdSide = false;
  // Messages from others that arrived while the reader was away from the bottom (jump pill).
  const pendingMain = new Set<string>();
  const pendingSide = new Set<string>();
  let seenMain = new Set<string>();
  let seenSide = new Set<string>();
  let markedThread = "";
  // Chat zoom (chat-zoom.ts): remembered per computer, applied as --chat-scale on the column.
  let zoom: ChatZoom = loadChatZoom();
  let deferMain = false;
  let deferSide = false;
  let lastSideKey = "";
  let lastSideCount = 0;
  /** What the thread panel's task header was last painted from (and what it read for it). */
  let taskHead: { sig: string; pointId?: string; subs?: Point[]; members?: string[] } | undefined;
  const shown = (): boolean =>
    root.closest("[hidden]") === null && document.visibilityState !== "hidden";
  const focused = (): boolean => typeof document.hasFocus !== "function" || document.hasFocus();
  let flash: string | undefined;

  const convId = (): string | undefined => selectedConv(s)?.id;
  const target = (): { conv: string } | { to: string } | undefined => {
    const summary = selectedConv(s);
    const sel = s.selection;
    if (summary !== undefined) return { conv: summary.id };
    if (sel?.kind === "direct") return { to: sel.login };
    return undefined;
  };
  const selfLogin = (): string | undefined =>
    s.status?.state === "signed-in" ? lc(s.status.login) : undefined;
  const directContact = (): Contact | undefined => {
    const sel = s.selection;
    return sel?.kind === "direct" ? contactOf(s, sel.login) : undefined;
  };
  const refresh = async (): Promise<void> => {
    await ctx.refreshConvs();
    await ctx.loadThread();
  };
  const okThenLoad = (): Promise<void> => {
    s.error = undefined;
    return ctx.loadThread();
  };
  const clearError = (): void => {
    if (s.error === undefined) return;
    s.error = undefined;
    ctx.render();
  };
  const openLink = (href: string): void => {
    ctx.api.plansOpenLink(href).catch(() => ctx.fail(T().failed));
  };
  const copy = (text: string): void => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
  };

  // ---- composers -----------------------------------------------------------------------------

  const mentionCandidates = (): MentionCandidate[] => {
    const summary = selectedConv(s);
    const sel = s.selection;
    const logins =
      summary?.members ?? (sel?.kind === "direct" ? [sel.login, selfLogin() ?? ""] : []);
    const out: MentionCandidate[] = [];
    for (const login of logins) {
      if (login === "" || isSelf(s, login)) continue;
      const c = contactOf(s, login);
      const name = c !== undefined ? displayName(c) : at(login);
      out.push({ login: lc(login), label: name, agent: false });
    }
    for (const m of [...out]) {
      out.push({ login: `${m.login}-agent`, label: `${m.label}${T().agentSuffix}`, agent: true });
    }
    return out;
  };

  const commands = (): SlashEntry[] => {
    const c = directContact();
    const off = c === undefined ? T().slashDirectOnly : undefined;
    const who = c !== undefined ? isolate(displayName(c)) : "";
    const entry = (cmd: SlashCommand, desc: string, gated: boolean): SlashEntry => ({
      cmd,
      desc,
      ...(gated && off !== undefined ? { off } : {}),
    });
    return [
      entry("call", T().slashCall, false),
      entry("share-view", T().slashShare, true),
      entry("request", T().slashRequest(who), true),
      entry("snippet", T().slashSnippet, false),
    ];
  };

  const runCommand = (cmd: SlashCommand, rest: string): void => {
    const c = directContact();
    const summary = selectedConv(s);
    if (cmd === "snippet") {
      composer.insert("```\n\n```", 4);
      return;
    }
    if (cmd === "call") {
      const logins =
        c !== undefined ? [c.login] : (summary?.members.filter((m) => !isSelf(s, m)) ?? []);
      if (logins.length > 0) call(logins, "audio");
      return;
    }
    if (c === undefined || c.state !== "active") return;
    // /request, and /ask, /ask-agent and /propose as its aliases: one Request popover.
    if (cmd === "share-view") openPop("share", c);
    else openPop("request", c, rest);
  };

  /** The members whose agent this text mentions (@x-agent), in the open conversation. */
  const agentMentions = (text: string): string[] => {
    const summary = selectedConv(s);
    const sel = s.selection;
    const members = summary?.members ?? (sel?.kind === "direct" ? [sel.login] : []);
    const out: string[] = [];
    for (const m of members) {
      const login = lc(m);
      if (login === "" || isSelf(s, login)) continue;
      if (new RegExp(`@${login}-agent(?![A-Za-z0-9-])`, "i").test(text)) out.push(login);
    }
    return out;
  };

  /** One of `grants`, picked by the user in a small menu above the composer (or none). */
  const chooseProject = (grants: Grant[], who: string): Promise<Grant | undefined> =>
    new Promise((resolve) => {
      let done = false;
      const finish = (g: Grant | undefined): void => {
        if (done) return;
        done = true;
        closeFloat();
        resolve(g);
      };
      const menu = el("div", "chat-pop chat-menu chat-agent-pick");
      menu.setAttribute("role", "menu");
      menu.append(el("div", "chat-menu-title", T().agentPickProject(isolate(at(who)))));
      for (const g of grants) {
        const item = el(
          "button",
          "chat-menu-item",
          `${cleanText(g.name, 60)} — ${g.role === "live-edit" ? T().grantStraightIn : T().grantApproves}`,
        );
        item.type = "button";
        item.setAttribute("role", "menuitem");
        item.addEventListener("click", () => finish(g));
        menu.append(item);
      }
      const cancel = el("button", "chat-menu-item", T().cancel);
      cancel.type = "button";
      cancel.setAttribute("role", "menuitem");
      cancel.addEventListener("click", () => finish(undefined));
      menu.append(cancel);
      openFloat(composer.el, menu, () => menu.querySelector<HTMLButtonElement>("button")?.focus());
      const prev = floatClose;
      floatClose = () => {
        prev?.();
        if (!done) {
          done = true;
          resolve(undefined);
        }
      };
    });

  /**
   * A message mentioning @x-agent is also a Request to x (their agent) on one of the projects
   * x granted: the only one, or the one picked. Without a grant (or with an older Jarvis, or
   * offline) the note says why and nothing is sent; the text stays in the composer.
   */
  const sendToAgent = async (text: string, login: string): Promise<boolean> => {
    const t = target();
    if (t === undefined) return false;
    const c = contactOf(s, login);
    const who = c?.displayLogin ?? login;
    const all = s.grants[login];
    const usable = (all ?? []).filter((g) =>
      ["agent-chat", "propose-edits", "live-edit"].includes(g.role),
    );
    if (!online(s, login)) {
      ctx.fail(T().grantsOffline(isolate(at(who))));
      return false;
    }
    if (all === undefined) {
      ctx.fail(T().grantsOlder(isolate(at(who))));
      return false;
    }
    if (usable.length === 0) {
      ctx.fail(
        all.length === 0 ? T().grantsNone(isolate(at(who))) : T().grantsNoneFor(isolate(at(who))),
      );
      return false;
    }
    const grant = usable.length === 1 ? usable[0] : await chooseProject(usable, who);
    if (grant === undefined) return false;
    s.error = undefined;
    try {
      const r = await ctx.api.chatSendToAgent({ ...t, text, agent: login, project: grant.key });
      if (!r.ok) {
        ctx.fail(r.reason === "empty" ? T().agentAskEmpty : T().failed);
        return false;
      }
      if (!r.request.ok) ctx.fail(reasonText(r.request.reason));
      await refresh();
      return true;
    } catch {
      ctx.fail(T().failed);
      return false;
    }
  };

  /** The feed (or the thread panel) follows its newest message from now on. */
  const follow = (thread?: string): void => {
    if (thread === undefined) stick = true;
    else sideStick = true;
  };

  const sendTo = async (text: string, thread?: string): Promise<boolean> => {
    const t = target();
    if (t === undefined) return false;
    if (thread === undefined) {
      const agents = agentMentions(text);
      if (agents.length > 1) {
        ctx.fail(T().agentOneAtATime);
        return false;
      }
      if (agents[0] !== undefined) return sendToAgent(text, agents[0]);
    }
    s.error = undefined;
    try {
      await ctx.api.chatSend({ ...t, text, ...(thread === undefined ? {} : { thread }) });
      // Your own message is always brought into view, wherever you were reading: once it is
      // sent (a failed send must not leave the feed following).
      follow(thread);
      await refresh();
      return true;
    } catch {
      ctx.fail(T().failed);
      return false;
    }
  };

  /** The clip goes where it was recorded, whatever is open when it ends. */
  const sendClip = (kind: ClipKind, blob: Blob, target: ClipTarget): void => {
    const conv = target.conv;
    base64Of(blob)
      .then((data) =>
        ctx.api.filesOfferClip({
          conv,
          kind,
          data,
          ...(target.thread === undefined ? {} : { thread: target.thread }),
        }),
      )
      .then((offered) => {
        follow(target.thread);
        return offered;
      })
      .then(okThenLoad, () => ctx.fail(T().clipNeedsOnline));
  };

  /** The composer's pending attachments go where it points (its thread too), one after the
   *  other, the way the attach button sends one; screenshots get a dated name. False when one
   *  failed: the composer keeps them for another try. */
  const sendPending = async (
    files: File[],
    target: ClipTarget,
    sent?: (file: File) => void,
  ): Promise<boolean> => {
    try {
      for (const file of files) {
        const name = pastedName(file);
        const thread = target.thread === undefined ? {} : { thread: target.thread };
        if (file.size <= OFFER_CHUNK_BYTES) {
          await ctx.api.filesOfferData({
            conv: target.conv,
            name,
            data: await base64Of(file),
            ...thread,
          });
        } else {
          // Over one control frame (jarvisd's 16 MiB): in order, in chunks.
          const id = `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
          const count = Math.ceil(file.size / OFFER_CHUNK_BYTES);
          for (let index = 0; index < count; index++) {
            await ctx.api.filesOfferData({
              conv: target.conv,
              name,
              data: await base64Of(
                file.slice(index * OFFER_CHUNK_BYTES, (index + 1) * OFFER_CHUNK_BYTES),
              ),
              part: { id, index, last: index === count - 1 },
              ...thread,
            });
          }
        }
        // It went: a retry after a later failure never sends it again.
        sent?.(file);
      }
      await okThenLoad();
      return true;
    } catch {
      ctx.fail(T().failed);
      return false;
    }
  };

  const baseComposer = {
    api: ctx.api,
    sendFiles: sendPending,
    mentions: mentionCandidates,
    commands,
    attach: () => sendFile(),
    clip: sendClip,
    clipTarget: (): ClipTarget | undefined => {
      const conv = convId();
      return conv === undefined ? undefined : { conv };
    },
    typing: () => {
      const conv = convId();
      if (conv !== undefined) ctx.api.chatTyping({ conv }).catch(() => undefined);
    },
    openSettings: () => ctx.opts.onOpenCollabSettings?.(),
    fail: (m: string) => ctx.fail(m),
    runCommand,
  };

  const composer: Composer = createComposer({
    ...baseComposer,
    placeholder: () => {
      const c = directContact();
      const g = s.selection?.kind === "group" ? selectedConv(s) : undefined;
      const name = c !== undefined ? at(c.displayLogin) : g !== undefined ? groupName(s, g) : "";
      return name === "" ? "" : T().messageTo(isolate(name));
    },
    laterOnline: () => {
      const c = directContact();
      return c !== undefined ? at(c.displayLogin) : undefined;
    },
    send: (text) => sendTo(text),
    schedule: async (text, when) => {
      const t = target();
      if (t === undefined) return false;
      try {
        await ctx.api.chatSchedule({ ...t, text, ...when });
        await ctx.refreshConvs();
        scheduledKey = "";
        await loadScheduled();
        return true;
      } catch {
        ctx.fail(T().failed);
        return false;
      }
    },
  });

  const threadComposer: Composer = createComposer({
    ...baseComposer,
    thread: true,
    attach: () => sendFile(openThread),
    clipTarget: (): ClipTarget | undefined => {
      const conv = convId();
      return conv === undefined || openThread === undefined
        ? undefined
        : { conv, thread: openThread };
    },
    typing: () => {
      const conv = convId();
      const thread = openThread;
      if (conv !== undefined && thread !== undefined) {
        ctx.api.chatTyping({ conv, thread }).catch(() => undefined);
      }
    },
    placeholder: () => T().replyPlaceholder,
    laterOnline: () => undefined,
    send: (text) => (openThread === undefined ? Promise.resolve(false) : sendTo(text, openThread)),
    schedule: async () => false,
  });

  root.append(
    head,
    oooBanner,
    searchBar,
    thread,
    mainJump.wrap,
    typingLine,
    popHost,
    errorSlot,
    offlineNote,
    scheduledHost,
    composer.el,
    side,
    floating,
  );

  // A file dropped on the chat goes to the thread when it landed on the thread panel (and one is
  // open), else to the conversation.
  const droppedFiles = (e: DragEvent): boolean => e.dataTransfer?.types.includes("Files") === true;
  root.addEventListener("dragover", (e) => {
    if (!droppedFiles(e)) return;
    e.preventDefault();
    root.classList.add("is-drop");
  });
  root.addEventListener("dragleave", (e) => {
    if (e.relatedTarget === null || !root.contains(e.relatedTarget as Node)) {
      root.classList.remove("is-drop");
    }
  });
  root.addEventListener("drop", (e) => {
    root.classList.remove("is-drop");
    if (!droppedFiles(e)) return;
    e.preventDefault();
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    if (convId() === undefined) {
      ctx.fail(T().openConversationFirst);
      return;
    }
    if (openThread !== undefined && side.contains(e.target as Node)) threadComposer.addFiles(files);
    else composer.addFiles(files);
  });

  function sendFile(thread?: string): void {
    const summary = selectedConv(s);
    if (summary === undefined) return;
    ctx.api
      .filesPick()
      .then(async (picked) => {
        if (picked) {
          await ctx.api.filesOffer({
            conv: summary.id,
            handle: picked.handle,
            ...(thread === undefined ? {} : { thread }),
          });
          follow(thread);
        }
        s.error = undefined;
        await ctx.loadThread();
      })
      .catch(() => ctx.fail(T().failed));
  }

  const call = (logins: string[], kind: "audio" | "video"): void => {
    ctx.opts.startCall(logins, kind).then(clearError, () => ctx.fail(T().failed));
  };

  /** A call to someone offline: a missed call queued for them, and a notice here. */
  const offlineCall = (c: Contact, kind: "audio" | "video"): void => {
    ctx.api.chatOfflineCall({ to: c.login, kind }).then(
      () => {
        s.offlineCall = { login: c.login, kind };
        s.error = undefined;
        ctx.render();
      },
      () => ctx.fail(T().failed),
    );
  };

  const offlineCallNotice = (c: Contact): HTMLElement => {
    const box = el("div", "chat-offline-call");
    box.setAttribute("role", "status");
    const name = isolate(displayName(c));
    box.append(el("span", "chat-offline-call-text", T().offlineCallNotice(name)));
    if (s.watching.has(c.login)) {
      box.append(el("span", "chat-offline-call-set", T().notifyOnlineSet(name)));
    } else {
      box.append(
        btn(T().notifyWhenOnline(name), () => {
          ctx.api.collabNotifyOnline({ login: c.login, on: true }).then(
            (r) => {
              if (r.on) s.watching.add(c.login);
              ctx.render();
            },
            () => ctx.fail(T().failed),
          );
        }),
      );
    }
    box.append(
      iconBtn(T().cancel, "close", () => {
        delete s.offlineCall;
        ctx.render();
      }),
    );
    return box;
  };

  // ---- typing --------------------------------------------------------------------------------

  ctx.api.onChatTyping?.((u) => {
    const k = typingKey(u.conv, u.thread);
    const byConv = typing.get(k) ?? new Map<string, number>();
    byConv.set(lc(u.from), Date.now() + TYPING_SHOW_MS);
    typing.set(k, byConv);
    renderTyping();
    setTimeout(renderTyping, TYPING_SHOW_MS + 50);
  });

  function fillTyping(line: HTMLElement, key: string | undefined): void {
    const now = Date.now();
    const who = [...(key === undefined ? [] : (typing.get(key) ?? new Map<string, number>()))]
      .filter(([, until]) => until > now)
      .map(([l]) => l);
    line.replaceChildren();
    line.hidden = who.length === 0;
    if (who.length === 0) return;
    const dots = el("span", "chat-dots");
    dots.append(el("i"), el("i"), el("i"));
    const first = who[0] as string;
    const c = contactOf(s, first);
    const name = c !== undefined ? displayName(c) : at(first);
    line.append(dots, who.length > 1 ? T().typingMany : T().typing(isolate(name)));
  }

  /** Main-chat typing under the feed; typing in the open thread under its panel's list. */
  function renderTyping(): void {
    const conv = convId();
    fillTyping(typingLine, conv === undefined ? undefined : typingKey(conv));
    fillTyping(
      sideTypingLine,
      conv === undefined || openThread === undefined ? undefined : typingKey(conv, openThread),
    );
  }

  // ---- popovers (built once per open) --------------------------------------------------------

  const closePop = (): void => {
    pop = undefined;
    popHost.replaceChildren();
    popHost.hidden = true;
  };

  const openPop = (kind: "request" | "share", c: Contact, prefill = ""): void => {
    if (pop?.kind === kind) {
      if (prefill === "") closePop();
      return;
    }
    if (kind === "share") {
      const shareBox = ctx.shares.sharePop(c, closePop);
      pop = { kind, key: selKey(s.selection), el: shareBox, refresh: () => undefined };
      popHost.replaceChildren(shareBox);
      popHost.hidden = false;
      return;
    }
    // One request: what they need, on one of THEIR projects (their `grants`, agent-chat or
    // more), with a change attached when the role allows proposing edits. The owner picks how
    // to handle it. The key sent is theirs, so their own role check stays the authority.
    const box = el("div", "people-pop people-request");
    const err = el("div", "people-error");
    err.hidden = true;
    const proj = el("select", "people-control");
    proj.setAttribute("aria-label", T().project);
    const grantNote = el("div", "people-note people-grant-note");
    const offlineHint = el("div", "people-muted people-grant-offline");
    const text = el("textarea", "people-control people-control--area");
    text.placeholder = T().requestPlaceholder;
    text.setAttribute("aria-label", T().requestPlaceholder);
    text.dir = "auto";
    text.value = prefill;
    const attach = el("details", "people-attach");
    const summary = el("summary", undefined, T().attachChange);
    const diff = el("textarea", "people-control people-control--area mono");
    diff.placeholder = T().editDiff;
    diff.setAttribute("aria-label", T().attachChange);
    diff.dir = "ltr";
    attach.append(summary, diff);
    let busy = false;
    let sendBtn: HTMLButtonElement | undefined;
    const ASK = new Set(["agent-chat", "propose-edits", "live-edit"]);
    const EDIT = new Set(["propose-edits", "live-edit"]);
    let usable: Grant[] = [];
    // Rebuilt when their grants change; the chosen project stays chosen.
    const refreshPop = (): void => {
      const keep = proj.value;
      const all = s.grants[c.login] ?? [];
      usable = all.filter((g) => ASK.has(g.role));
      proj.replaceChildren();
      for (const g of usable) {
        const hint = g.role === "live-edit" ? T().grantStraightIn : T().grantApproves;
        const o = el("option", undefined, `${cleanText(g.name, 60)} — ${hint}`);
        o.value = g.key;
        proj.append(o);
      }
      if (usable.some((g) => g.key === keep)) proj.value = keep;
      proj.hidden = usable.length === 0;
      grantNote.hidden = usable.length > 0;
      // Never told us anything: an older Jarvis (before beta 6) would drop a request.
      const older = s.grants[c.login] === undefined && online(s, c.login);
      grantNote.textContent = older
        ? T().grantsOlder(isolate(at(c.displayLogin)))
        : all.length === 0
          ? T().grantsNone(isolate(at(c.displayLogin)))
          : T().grantsNoneFor(isolate(at(c.displayLogin)));
      // A change only where the role allows proposing edits.
      const role = usable.find((g) => g.key === proj.value)?.role;
      attach.hidden = role === undefined || !EDIT.has(role);
      const on = online(s, c.login);
      offlineHint.hidden = on || usable.length === 0;
      offlineHint.textContent = T().grantsOffline(isolate(at(c.displayLogin)));
      if (sendBtn !== undefined) {
        sendBtn.disabled = busy || usable.length === 0 || !on;
        sendBtn.title =
          usable.length === 0 ? grantNote.textContent : on ? "" : offlineHint.textContent;
      }
    };
    proj.addEventListener("change", refreshPop);
    const send = btn(
      T().send,
      () => {
        if (busy) return;
        busy = true;
        refreshPop();
        err.hidden = true;
        const change = attach.hidden ? "" : diff.value;
        ctx.api
          .workRequest({
            login: c.login,
            project: proj.value,
            text: text.value,
            ...(change.trim() === "" ? {} : { diff: change }),
          })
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
            refreshPop();
          });
      },
      "people-btn people-btn--pri",
    );
    sendBtn = send;
    refreshPop();
    const title = el("div", "people-lbl");
    title.append(`${T().requestTitlePre} `, bdi(at(c.displayLogin)), T().requestTitlePost);
    box.append(
      title,
      proj,
      grantNote,
      text,
      attach,
      el("div", "people-muted", T().requestHow),
      offlineHint,
      err,
      send,
      btn(T().cancel, closePop, "people-link"),
    );
    pop = { kind, key: selKey(s.selection), el: box, refresh: refreshPop };
    popHost.replaceChildren(box);
    popHost.hidden = false;
    text.focus();
  };

  /** A small floating menu or picker next to `anchor` (reactions, More). Esc closes it. */
  let floatClose: (() => void) | undefined;
  // The Aa popover hangs off the (unzoomed) header, so it is not zoomed and keeps its place when
  // the scale changes; any other float is anchored in the zoomed chat and closes instead.
  let floatUnzoomed = false;
  const closeFloat = (): void => {
    floatClose?.();
    floatClose = undefined;
    floatUnzoomed = false;
    floating.replaceChildren();
  };
  const openFloat = (
    anchor: HTMLElement,
    node: HTMLElement,
    focus?: () => void,
    unzoomed = false,
  ): void => {
    closeFloat();
    floatUnzoomed = unzoomed;
    node.classList.add("chat-float-box");
    if (unzoomed) node.classList.add("is-unzoomed");
    floating.replaceChildren(node);
    // Above the anchor when it fits, else below it; always inside the view, on the anchor's
    // inline-end edge (physical left/right, so RTL lines up too). The float layer is not zoomed
    // but the node is (chat zoom), so the offsets are written in the node's own pixels.
    const place = floatPlacement({
      anchor: anchor.getBoundingClientRect(),
      host: root.getBoundingClientRect(),
      nodeHeight: node.getBoundingClientRect().height,
      scale: unzoomed ? 1 : zoom.percent / 100,
      rtl: getComputedStyle(root).direction === "rtl",
    });
    node.style.top = `${place.top}px`;
    if (place.left !== undefined) node.style.left = `${place.left}px`;
    if (place.right !== undefined) node.style.right = `${place.right}px`;
    const onDown = (e: MouseEvent): void => {
      if (!node.contains(e.target as Node) && e.target !== anchor) closeFloat();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeFloat();
        anchor.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    node.addEventListener("keydown", onKey);
    floatClose = () => document.removeEventListener("mousedown", onDown);
    focus?.();
  };

  // ---- message actions -----------------------------------------------------------------------

  const act = (p: Promise<unknown>): void => {
    p.then(
      () => refresh(),
      () => ctx.fail(T().failed),
    );
  };

  /** The fix room, while it is the pane's view instead of the thread. */
  let roomPane: { conv: string; pane: FixPane } | undefined;
  const closeRoomPane = (): void => {
    roomPane?.pane.dispose();
    roomPane = undefined;
    root.classList.remove("has-fixroom");
  };

  /** What the PR buttons do for the thread whose first message is `m`. */
  const prActions = (m: ChatMessageView): PrActions => ({
    track: (on) => {
      const conv = convId();
      if (conv !== undefined) act(ctx.api.chatPrTrack({ conv, root: m.id, on }));
    },
    setState: (state, onGithub) => {
      const conv = convId();
      if (conv === undefined) return;
      ctx.api.chatPrSetState({ conv, root: m.id, state, ...(onGithub ? { onGithub } : {}) }).then(
        (res) => {
          if (res.github === "failed") ctx.fail(T().prGhFailed(res.error ?? ""));
          refresh();
        },
        () => ctx.fail(T().failed),
      );
    },
    open: openLink,
    fixRoom: {
      open: () => {
        const conv = convId();
        const pr = m.pr;
        if (conv === undefined || pr === undefined) return;
        openFixRoomDialog(ctx.api, {
          conv,
          root: m.id,
          repo: pr.repo,
          number: pr.number,
          fail: ctx.fail,
          addContact: () => ctx.opts.onAddPerson("create"),
          onOpened: (team) => {
            void refresh();
            openConnectPicker(ctx.api, {
              team,
              title: MESSAGES.fixRoomUi(PRIMARY_LANGUAGE).roomName(`${pr.repo}#${pr.number}`),
              fail: ctx.fail,
              onConnected: () => void refresh(),
            });
          },
        });
      },
      openRoom: (room) => {
        const conv = convId();
        if (conv === undefined) return;
        closeRoomPane();
        const pane = mountFixRoomPane(ctx.api, {
          team: room.team,
          conv,
          root: m.id,
          view: () => s.messages.find((x) => x.id === m.id)?.pr?.fixRoom,
          me: selfLogin(),
          fail: ctx.fail,
          changed: () => void refresh(),
          onThread: closeRoomPane,
        });
        root.append(pane.el);
        root.classList.add("has-fixroom");
        roomPane = { conv, pane };
      },
      join: (room) => {
        const t = MESSAGES.fixRoomUi(PRIMARY_LANGUAGE);
        ctx.api.fixroomJoin({ team: room.team }).then(
          (out) => {
            void refresh();
            if (!out.ok) {
              ctx.fail(t.joinError(out.reason));
              return;
            }
            openConnectPicker(ctx.api, {
              team: room.team,
              title: room.title,
              fail: ctx.fail,
              onConnected: () => void refresh(),
            });
          },
          () => ctx.fail(t.joinError("")),
        );
      },
      decline: (room) => act(ctx.api.fixroomDecline({ team: room.team })),
    },
  });

  const react = (m: ChatMessageView, emoji: string, on: boolean): void => {
    const conv = convId();
    if (conv === undefined) return;
    if (on) noteEmojiUse(emoji);
    act(ctx.api.chatReact({ conv, id: m.id, emoji, on }));
  };

  const reactPicker = (m: ChatMessageView, anchor: HTMLElement): void => {
    const picker = createEmojiPicker({
      onPick: (e) => {
        closeFloat();
        const mine = (m.reactions ?? []).some((r) => r.emoji === e && r.mine);
        if (!mine) react(m, e, true);
      },
      onClose: () => {
        closeFloat();
        anchor.focus();
      },
    });
    openFloat(anchor, picker.el, () => picker.focus());
  };

  const stopEdit = (): void => {
    editing = undefined;
    ctx.render();
  };
  // One edit composer for the whole panel, moved into the row being edited (a composer puts a
  // listener on the document, so one per edit would leak).
  const editBox = el("div", "chat-edit");
  const editComposer: Composer = createComposer({
    ...baseComposer,
    mode: "edit",
    typing: () => undefined,
    commands: () => [],
    placeholder: () => T().edit,
    laterOnline: () => undefined,
    onCancel: stopEdit,
    send: async (text) => {
      const conv = convId();
      const cur = editing;
      const original = s.messages.find((x) => x.id === cur?.id)?.text;
      if (conv === undefined || cur === undefined || text === original) {
        editing = undefined;
        ctx.render();
        return true;
      }
      try {
        await ctx.api.chatEdit({ conv, id: cur.id, text });
      } catch {
        // The edit box stays, with what was typed.
        ctx.fail(T().failed);
        return false;
      }
      editing = undefined;
      await refresh();
      return true;
    },
    schedule: async () => false,
  });
  editBox.append(editComposer.el);

  const startEdit = (m: ChatMessageView, side: boolean): void => {
    editing = { id: m.id, box: editBox, side };
    editComposer.setDraft(m.text);
    ctx.render();
    editComposer.focus();
    editComposer.input.setSelectionRange(m.text.length, m.text.length);
  };

  const taskUi = (key: Parameters<typeof MESSAGES.taskUi>[0], login = ""): string =>
    MESSAGES.taskUi(key, PRIMARY_LANGUAGE, login);
  const toastBox = el("div", "chat-toast");
  toastBox.setAttribute("role", "status");
  toastBox.hidden = true;
  root.append(toastBox);
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  /** A short notice at the foot of the chat, with one optional action. */
  const toast = (text: string, action?: { label: string; run: () => void }): void => {
    clearTimeout(toastTimer);
    toastBox.replaceChildren(el("span", undefined, text));
    if (action !== undefined) {
      const b = el("button", "chat-toast-act", action.label);
      b.type = "button";
      b.addEventListener("click", () => {
        toastBox.hidden = true;
        action.run();
      });
      toastBox.append(b);
    }
    toastBox.hidden = false;
    toastTimer = setTimeout(() => {
      toastBox.hidden = true;
    }, 6000);
  };
  /** "Add to Todos": a private point made from this message, with a toast that opens it. */
  const addToTodos = (m: ChatMessageView): void => {
    const conv = convId();
    if (conv === undefined) return;
    ctx.api.todosFromMessage({ conv, messageId: m.id }).then(
      (point) =>
        toast(taskUi("addedToTodos"), {
          label: taskUi("open"),
          run: () => ctx.opts.onOpenTodos?.(point.id),
        }),
      (error) => ctx.fail(refusalOf(error).text),
    );
  };

  /** What the task card's controls do for the task `t` (its writes go through the Todos
   *  channels; the chat is read again after, which is when the card shows the change). */
  const taskActions = (t: TaskView): TaskActions => {
    const id = t.pointId ?? "";
    const run = (p: Promise<unknown>): void => {
      // The header is read again after my own write.
      taskHead = undefined;
      p.then(
        () => ctx.loadThread(),
        (error) => ctx.fail(refusalOf(error).text),
      );
    };
    return {
      openInTodos: (pointId) => ctx.opts.onOpenTodos?.(pointId),
      setStatus: (status) => run(ctx.api.todosUpdatePoint(id, { status })),
      setSubDone: (sub, done) =>
        run(ctx.api.todosUpdatePoint(sub, { status: done ? "done" : "todo" })),
      assign: (assignee) => run(ctx.api.todosAssign({ pointId: id, assignee })),
      makeOwner: (login) => run(ctx.api.todosMakeOwner({ pointId: id, login })),
      unshare: () => run(ctx.api.todosUnshare({ pointId: id })),
    };
  };

  const moreMenu = (m: ChatMessageView, anchor: HTMLElement): void => {
    const conv = convId();
    if (conv === undefined) return;
    const menu = el("div", "chat-pop chat-menu");
    menu.setAttribute("role", "menu");
    const item = (label: string, run: () => void, danger = false): HTMLButtonElement => {
      const b = el("button", `chat-menu-item${danger ? " is-danger" : ""}`, label);
      b.type = "button";
      b.setAttribute("role", "menuitem");
      b.addEventListener("click", run);
      return b;
    };
    const items: HTMLButtonElement[] = [];
    if (m.mine && !m.deleted) {
      items.push(
        item(
          T().deleteMessage,
          () => {
            menu.replaceChildren(
              el("div", "chat-menu-q", T().deleteConfirm),
              item(
                T().deleteMessage,
                () => {
                  closeFloat();
                  act(ctx.api.chatDelete({ conv, id: m.id }));
                },
                true,
              ),
              item(T().cancel, closeFloat),
            );
            (menu.querySelector("button") as HTMLButtonElement | null)?.focus();
          },
          true,
        ),
      );
    }
    if (m.pr !== undefined && (m.pr.mode === "none" || m.pr.mode === "stopped") && !m.deleted) {
      items.push(
        item(T().prTrack, () => {
          closeFloat();
          prActions(m).track(true);
        }),
      );
    }
    if (!m.deleted) {
      items.push(
        item(taskUi("addToTodos"), () => {
          closeFloat();
          addToTodos(m);
        }),
      );
    }
    // "Copy link" comes back once jarvis://chat links open the message.
    items.push(
      item(T().copyText, () => {
        copy(plainText(m.text));
        closeFloat();
      }),
    );
    if (!m.mine) {
      items.push(
        item(T().markUnread, () => {
          closeFloat();
          s.holdRead = conv;
          marker = { key: selKey(s.selection), id: m.id };
          act(ctx.api.chatMarkUnread({ conv, id: m.id }));
        }),
      );
    }
    menu.append(...items);
    menu.addEventListener("keydown", (e) => {
      const list = [...menu.querySelectorAll<HTMLButtonElement>("button")];
      const i = list.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const d = e.key === "ArrowDown" ? 1 : -1;
        list[(i + d + list.length) % list.length]?.focus();
      }
    });
    openFloat(anchor, menu, () => items[0]?.focus());
  };

  const hoverBar = (m: ChatMessageView, inThread: boolean): HTMLElement => {
    const bar = el("div", "chat-hover");
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", T().messageActions);
    const b = (label: string, content: Node | string, run: (me: HTMLButtonElement) => void) => {
      const x = el("button", "chat-hover-b");
      x.type = "button";
      x.setAttribute("aria-label", label);
      x.title = label;
      x.append(content);
      x.addEventListener("click", () => run(x));
      bar.append(x);
      return x;
    };
    b(T().react, "☺", (me) => reactPicker(m, me));
    if (!inThread) b(T().replyThread, ICONS.thread(), () => openThreadPanel(m.id));
    if (
      m.mine &&
      m.prMarker === undefined &&
      m.task === undefined &&
      m.taskLine === undefined &&
      m.roomMarker === undefined
    )
      b(T().edit, ICONS.edit(), () => startEdit(m, inThread));
    b(m.pinned ? T().unpin : T().pin, ICONS.pin(), () => {
      const conv = convId();
      if (conv !== undefined) act(ctx.api.chatPin({ conv, id: m.id, on: !m.pinned }));
    });
    b(T().more, "⋯", (me) => moreMenu(m, me));
    return bar;
  };

  // ---- message parts -------------------------------------------------------------------------

  const snippetCard = (lang: string, code: string): HTMLElement => {
    const lines = code.split("\n");
    const shown = lines.slice(0, MAX_SNIPPET_LINES);
    const card = el("div", "people-snippet");
    const bar = el("div", "people-snippet-bar");
    bar.append(
      el("span", "people-snippet-lang mono", lang === "" ? T().codeLabel : lang.slice(0, 24)),
    );
    const copyBtn = iconBtn(
      T().copyCode,
      "copy",
      () => {
        void navigator.clipboard?.writeText(lines.join("\n")).then(
          () => {
            copyBtn.title = T().copied;
          },
          () => undefined,
        );
      },
      14,
    );
    bar.append(copyBtn);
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

  const gifCard = (g: { url: string; width: number; height: number }): HTMLElement => {
    const box = el("div", "chat-gif");
    const w = Math.min(240, g.width);
    const h = Math.round((w / g.width) * g.height);
    box.style.inlineSize = `${w}px`;
    box.style.blockSize = `${Math.min(h, 320)}px`;
    const img = el("img");
    img.alt = T().gifAlt("");
    let entry = gifCache.get(g.url);
    if (entry === undefined) {
      const fresh = { p: ctx.api.chatGifMedia({ url: g.url }).catch(() => undefined), size: 0 };
      entry = fresh;
      gifCache.set(g.url, fresh);
      void fresh.p.then((src) => {
        if (gifCache.get(g.url) !== fresh) return;
        fresh.size = src?.length ?? 0;
        gifCacheBytes += fresh.size;
        trimGifCache();
      });
      trimGifCache();
    }
    void entry.p.then((src) => {
      if (src?.startsWith("data:image/")) img.src = src;
      else box.classList.add("is-failed");
    });
    box.append(img, el("span", "chat-gif-tag", "GIF"));
    return box;
  };

  const clipPlayer = (t: TransferView): HTMLElement => {
    const cached = players.get(t.xfer);
    if (cached !== undefined) return cached.el;
    const slot: { el: HTMLElement; url?: string; media?: HTMLMediaElement } = {
      el: document.createElement("div"),
    };
    const voice = t.name.startsWith("voice-message-");
    const box = el("div", voice ? "chat-voice" : "chat-video");
    const playBtn = el("button", "chat-play");
    playBtn.type = "button";
    playBtn.setAttribute("aria-label", T().play);
    playBtn.textContent = "▶";
    const wave = el("span", "chat-wave");
    const bars = Array.from({ length: WAVE_BARS }, () => {
      const i = el("i");
      i.style.height = "6px";
      wave.append(i);
      return i;
    });
    const time = el("span", "chat-voice-d mono", voice ? "0:00" : T().videoClip);
    let media: HTMLMediaElement | undefined;
    const load = async (): Promise<HTMLMediaElement | undefined> => {
      if (media !== undefined) return media;
      const got = await ctx.api.filesMedia({ xfer: t.xfer }).catch(() => undefined);
      if (got === undefined) {
        time.textContent = T().clipUnavailable;
        return undefined;
      }
      const blob = blobOf(got.data, got.mime);
      const url = URL.createObjectURL(blob);
      slot.url = url;
      const maxSec = voice ? VOICE_MAX_SEC : VIDEO_MAX_SEC;
      if (voice) {
        const a = new Audio();
        a.src = url;
        media = a;
        // The waveform: peaks of the decoded audio, drawn as bars, for a small clip only.
        try {
          if (blob.size > WAVE_DECODE_MAX_BYTES) throw new Error("too large to draw");
          const ac = new AudioContext();
          const buf = await ac.decodeAudioData(await blob.arrayBuffer());
          const ch = buf.getChannelData(0);
          const step = Math.max(1, Math.floor(ch.length / WAVE_BARS));
          bars.forEach((bar, n) => {
            let peak = 0;
            for (let k = n * step; k < Math.min(ch.length, (n + 1) * step); k += 64) {
              peak = Math.max(peak, Math.abs(ch[k] ?? 0));
            }
            bar.style.height = `${4 + Math.round(Math.min(1, peak) * 20)}px`;
          });
          void ac.close();
        } catch {
          // Bars stay flat.
        }
      } else {
        const v = el("video", "chat-video-el");
        v.controls = true;
        v.preload = "metadata";
        v.src = url;
        media = v;
        box.replaceChildren(v);
      }
      const m = media;
      slot.media = m;
      // Longer than any clip Jarvis records: refused (a recorder's WebM may not know its
      // duration up front, so playback is also stopped past the limit).
      const refuse = (): void => {
        m.pause();
        m.removeAttribute("src");
        m.load();
        playBtn.disabled = true;
        time.textContent = T().clipUnavailable;
      };
      m.addEventListener("timeupdate", () => {
        if (m.currentTime > maxSec) {
          refuse();
          return;
        }
        if (!voice) return;
        time.textContent = `${fmtDur(m.currentTime)} / ${fmtDur(m.duration)}`;
        const played =
          Number.isFinite(m.duration) && m.duration > 0 ? m.currentTime / m.duration : 0;
        bars.forEach((b, n) => {
          b.classList.toggle("is-played", n / WAVE_BARS < played);
        });
      });
      m.addEventListener("loadedmetadata", () => {
        if (Number.isFinite(m.duration) && m.duration > maxSec) {
          refuse();
          return;
        }
        if (voice) time.textContent = `0:00 / ${fmtDur(m.duration)}`;
      });
      m.addEventListener("ended", () => {
        playBtn.textContent = "▶";
        playBtn.setAttribute("aria-label", T().play);
      });
      return m;
    };
    playBtn.addEventListener("click", () => {
      void load().then((m) => {
        if (m === undefined) return;
        if (m.paused) {
          void m.play().catch(() => undefined);
          playBtn.textContent = "❚❚";
          playBtn.setAttribute("aria-label", T().pause);
        } else {
          m.pause();
          playBtn.textContent = "▶";
          playBtn.setAttribute("aria-label", T().play);
        }
      });
    });
    if (voice) box.append(playBtn, wave, time);
    else {
      const label = el("span", "chat-video-lbl", T().videoClip);
      box.append(playBtn, label);
      playBtn.addEventListener("click", () => label.remove(), { once: true });
    }
    slot.el = box;
    players.set(t.xfer, slot);
    while (players.size > PLAYERS_MAX) dropPlayer(players.keys().next().value as string);
    return box;
  };

  /** An image we sent or received in full, shown in the conversation; its file card stands in
   *  while it loads and when the core cannot give the picture. */
  const imageCard = (t: TransferView): HTMLElement => {
    const cached = images.get(t.xfer);
    if (cached !== undefined) return cached;
    const box = el("div", "chat-image chat-image--loading");
    box.setAttribute("role", "img");
    box.setAttribute("aria-label", t.name);
    box.setAttribute("aria-busy", "true");
    images.set(t.xfer, box);
    trimImages();
    const giveUp = (): void => {
      imagesFailed.add(t.xfer);
      dropImage(t.xfer);
      trimImages();
      box.replaceWith(plainFileCard(t));
    };
    ctx.api.filesMedia({ xfer: t.xfer }).then((got) => {
      if (got === undefined || !got.mime.startsWith("image/") || got.mime.includes("svg")) {
        giveUp();
        return;
      }
      const img = document.createElement("img");
      img.alt = t.name;
      img.src = `data:${got.mime};base64,${got.data}`;
      img.addEventListener("error", giveUp, { once: true });
      box.classList.remove("chat-image--loading");
      box.removeAttribute("role");
      box.removeAttribute("aria-label");
      box.removeAttribute("aria-busy");
      box.replaceChildren(img, el("div", "chat-image-name", t.name));
      // Still ours to keep (not evicted while loading): count its bytes, then trim.
      if (images.get(t.xfer) === box) {
        const held = got.data.length + got.mime.length;
        imageBytes.set(t.xfer, held);
        imageBytesTotal += held;
        trimImages();
      }
    }, giveUp);
    return box;
  };

  const fileCard = (t: TransferView): HTMLElement => {
    const clip = CLIP_NAME_RE.test(t.name);
    const playable = clip && (t.direction === "out" || t.state === "done");
    if (playable) return clipPlayer(t);
    if (
      !clip &&
      IMAGE_NAME_RE.test(t.name) &&
      t.size <= IMAGE_MAX_BYTES &&
      (t.direction === "out" || t.state === "done") &&
      !imagesFailed.has(t.xfer)
    ) {
      return imageCard(t);
    }
    return plainFileCard(t);
  };

  function plainFileCard(t: TransferView): HTMLElement {
    const clip = CLIP_NAME_RE.test(t.name);
    const card = el("div", `people-file${t.direction === "out" ? " people-file--mine" : ""}`);
    const glyphEl = el("span", "people-ibtn");
    glyphEl.append(icon("file", 16));
    const info = el("div", "people-file-info");
    const nameLine = el("div", "people-file-name");
    nameLine.append(
      clip
        ? el("span", undefined, t.name.startsWith("voice") ? T().voiceMessage : T().videoClip)
        : pathBdi(t.name),
    );
    const meta = el("div", "people-file-meta");
    if (t.state === "accepted" || t.state === "streaming") {
      meta.textContent = T().fileMoving(formatSize(t.received), formatSize(t.size));
    } else if (t.state === "done" && t.direction === "in") {
      meta.append(`${T().savedTo} `, pathBdi(t.path ?? T().downloads, 300));
    } else {
      let line = formatSize(t.size);
      if (t.state === "offered")
        line += ` · ${clip && t.direction === "in" ? T().clipWaiting : T().fileWaiting}`;
      else if (t.state === "declined") line += ` · ${T().fileDeclined}`;
      else if (t.state === "failed")
        line += ` · ${T().fileFailed}: ${cleanText(t.error ?? "", 120)}`;
      meta.textContent = line;
    }
    info.append(nameLine, meta);
    card.append(glyphEl, info);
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
  }

  /** The message's own content: a tombstone, a GIF, a lone code block, or formatted text. */
  /** An attachment's message, linked to its transfer by the file's hash (one transfer each). */
  let attachments = new Map<string, TransferView>();
  const linkAttachments = (): Set<string> => {
    attachments = new Map();
    const claimed = new Set<string>();
    for (const m of s.messages) {
      const a = m.deleted ? undefined : parseAttachmentLine(m.text.trim());
      if (a === undefined) continue;
      const candidates = s.transfers.filter(
        (t) =>
          !claimed.has(t.xfer) &&
          t.sha256 === a.sha256 &&
          (m.mine ? t.direction === "out" : t.direction === "in" && lc(t.peer) === lc(m.from)),
      );
      const t = candidates.sort(
        (x, y) => Math.abs(x.createdAt - m.at) - Math.abs(y.createdAt - m.at),
      )[0];
      if (t === undefined) continue;
      claimed.add(t.xfer);
      attachments.set(m.id, t);
    }
    return claimed;
  };

  const bubbleClass = (m: ChatMessageView): string =>
    `people-msg${m.mine ? " people-msg--mine" : ""}`;

  const content = (m: ChatMessageView, inThread = false): HTMLElement => {
    if (m.deleted) return el("div", `${bubbleClass(m)} chat-deleted`, T().deleted);
    if (editing?.id === m.id && editing.side === inThread) return editing.box;
    if (m.prMarker !== undefined) return prMarkerChip(m.prMarker.kind);
    // Marker lines (jarvis-<kind>:<value>) are never shown.
    const visible = hideMarkerLines(m.text);
    const att = parseAttachmentLine(visible.trim());
    if (att !== undefined) {
      const t = attachments.get(m.id);
      if (t !== undefined) return fileCard(t);
      // The offer has not arrived (or was for someone else): the name, waiting.
      const card = el("div", `people-file${m.mine ? " people-file--mine" : ""}`);
      const info = el("div", "people-file-info");
      const name = el("div", "people-file-name");
      name.append(pathBdi(att.name));
      info.append(name, el("div", "people-file-meta", T().fileWaiting));
      const glyphEl = el("span", "people-ibtn");
      glyphEl.append(icon("file", 16));
      card.append(glyphEl, info);
      return card;
    }
    const agentReply = parseAgentReply(visible);
    if (agentReply !== undefined) return agentReplyCard(m, agentReply.msg, agentReply.reply);
    const gif = parseGifLine(visible.trim());
    if (gif !== undefined) return gifCard(gif);
    const blocks = parseMarkup(visible.trim());
    if (blocks.length === 1 && blocks[0]?.t === "pre") {
      return snippetCard(cleanText(blocks[0].lang), cleanText(blocks[0].v));
    }
    // One bubble, its direction from its own text (dir=auto), on the speaker's side.
    const body = el("div", `${bubbleClass(m)} chat-text`);
    body.dir = "auto";
    body.append(
      renderMarkup(visible, {
        ...(selfLogin() === undefined ? {} : { self: selfLogin() as string }),
        onLink: openLink,
        codeBlock: snippetCard,
      }),
    );
    if (m.edited) body.append(" ", el("span", "chat-edited", T().edited));
    return body;
  };

  /** The agent's reviewed reply, posted by its owner's Jarvis: "@x's agent", a robot badge, the
   *  request it answers quoted, then the reply. */
  const agentReplyCard = (m: ChatMessageView, msgId: string, reply: string): HTMLElement => {
    const card = el("div", "chat-agent-reply");
    card.dir = "auto";
    const head = el("div", "chat-agent-head");
    const badge = el("span", "chat-agent-badge");
    badge.append(icon("robot", 14));
    const c = contactOf(s, m.from);
    head.append(
      badge,
      el(
        "span",
        "chat-agent-who",
        T().agentOf(isolate(c !== undefined ? displayName(c) : at(m.from))),
      ),
    );
    card.append(head);
    const asked = s.messages.find((x) => x.id === msgId);
    if (asked !== undefined && !asked.deleted) {
      const q = el("div", "chat-agent-quote", cleanText(asked.text, 200));
      q.dir = "auto";
      card.append(q);
    }
    const body = el("div", "chat-agent-body");
    body.append(
      renderMarkup(reply, {
        ...(selfLogin() === undefined ? {} : { self: selfLogin() as string }),
        onLink: openLink,
        codeBlock: snippetCard,
      }),
    );
    card.append(body);
    return card;
  };

  /** Under my message that asked someone's agent: where the request stands. */
  const agentChip = (m: ChatMessageView): HTMLElement | undefined => {
    if (!m.mine) return undefined;
    const o = s.outgoing.find((x) => x.chat?.msg === m.id);
    if (o === undefined) return undefined;
    const c = contactOf(s, o.login);
    const who = isolate(at(c?.displayLogin ?? o.login));
    const chip = el("div", `chat-agent-chip chat-agent-chip--${o.state}`);
    const glyph = el("span", "chat-agent-chip-i");
    glyph.append(icon("robot", 12));
    const answered = s.messages.some((x) => parseAgentReply(x.text)?.msg === m.id);
    chip.append(
      glyph,
      T().agentChip(who, answered ? "answered" : o.state, o.acked === true, o.detail ?? ""),
    );
    chip.setAttribute("role", "status");
    return chip;
  };

  const reactions = (m: ChatMessageView): HTMLElement | undefined => {
    const list = m.reactions ?? [];
    if (list.length === 0 || m.deleted) return undefined;
    const row = el("div", "chat-reacts");
    for (const r of list) {
      const b = el("button", `chat-react${r.mine ? " is-mine" : ""}`);
      b.type = "button";
      b.setAttribute("aria-pressed", String(r.mine));
      const who = r.by.map((l) => at(l)).join(", ");
      b.title = T().reactedWith(who, r.emoji);
      b.setAttribute("aria-label", `${r.emoji} ${r.count}`);
      b.append(
        el("span", "chat-react-e", r.emoji),
        el("span", "chat-react-n mono", String(r.count)),
      );
      b.addEventListener("click", () => react(m, r.emoji, !r.mine));
      row.append(b);
    }
    const add = el("button", "chat-react chat-react--add", "☺+");
    add.type = "button";
    add.setAttribute("aria-label", T().addReaction);
    add.title = T().addReaction;
    add.addEventListener("click", () => reactPicker(m, add));
    row.append(add);
    return row;
  };

  const threadSummary = (m: ChatMessageView): HTMLElement | undefined => {
    if (!m.replies) return undefined;
    const b = el("button", "chat-thread-sum");
    b.type = "button";
    const minis = el("span", "chat-thread-avs");
    for (const l of (m.repliers ?? []).slice(0, 3)) minis.append(avatar(l, { size: "sm" }));
    b.append(minis, el("span", undefined, T().replies(m.replies)));
    const unread = m.threadUnread ?? 0;
    if (unread > 0) {
      const mark = el("span", "chat-thread-new");
      mark.setAttribute("aria-label", T().threadUnreadAria(unread));
      mark.append(el("span", "chat-thread-udot"), el("span", "mono", T().threadNew(unread)));
      b.append(mark);
    }
    b.append(el("span", "chat-thread-last", T().lastReply(clock(m.lastReplyAt ?? m.at))));
    b.addEventListener("click", () => openThreadPanel(m.id));
    return b;
  };

  /** One Slack-style row: avatar, name and time, the content, reactions and the thread line. */
  /** One bubble row: theirs on the start side with the avatar (and, in a group, the name) once
   *  per run; ours on the end side in the user bubble colour. Reactions, the thread line and the
   *  time sit under the bubble on the same side; the action bar appears beside the bubble. */
  type RowOpts = { first: boolean; last: boolean; inThread: boolean; names: boolean };
  const rowShell = (
    mine: boolean,
    from: string,
    o: RowOpts,
  ): { row: HTMLElement; col: HTMLElement } => {
    const row = el(
      "div",
      `chat-msg people-line${mine ? " people-line--mine" : ""}${o.first ? " is-first" : ""}${o.last ? " is-last" : ""}`,
    );
    row.tabIndex = -1;
    if (!mine) {
      row.append(o.first ? avatar(from, { size: "sm" }) : el("span", "people-av-gap"));
    }
    const col = el("div", "people-col chat-col");
    if (!mine && o.first && o.names) {
      const who = el("div", "people-who chat-who");
      const c = contactOf(s, from);
      who.append(bdi(c !== undefined ? displayName(c) : at(from)));
      col.append(who);
    }
    row.append(col);
    return { row, col };
  };

  const messageRow = (m: ChatMessageView, o: RowOpts): HTMLElement => {
    // A routine task change is one dim line (no bubble, no actions); one that concerns me stands out.
    if (m.taskLine !== undefined && !m.deleted) {
      const line = taskLineRow(cleanText(hideMarkerLines(m.text), 300), m.taskLine.quiet, m.at);
      line.dataset["id"] = m.id;
      if (flash === m.id) line.classList.add("is-flash");
      return line;
    }
    // A fix-room line: routine ones are one muted line, milestones a coloured bar.
    if (m.roomMarker !== undefined && !m.deleted) {
      const root = m.thread === undefined ? undefined : s.messages.find((x) => x.id === m.thread);
      const line = roomMarkerRow({
        kind: m.roomMarker.kind,
        quiet: m.roomMarker.quiet,
        text: cleanText(hideMarkerLines(m.text), 300),
        at: m.at,
        ...(m.roomMarker.pushId === undefined ? {} : { pushId: m.roomMarker.pushId }),
        room: root?.pr?.fixRoom,
        api: ctx.api,
        fail: ctx.fail,
        changed: () => void refresh(),
        ...(root === undefined
          ? {}
          : { markFixed: () => prActions(root).setState("fixed", false) }),
      });
      line.dataset["id"] = m.id;
      if (flash === m.id) line.classList.add("is-flash");
      return line;
    }
    const { row, col } = rowShell(m.mine, m.from, o);
    row.dataset["id"] = m.id;
    if (flash === m.id) row.classList.add("is-flash");
    if (m.thread !== undefined && !o.inThread) {
      row.classList.add("chat-msg--reply");
      col.append(el("div", "chat-reply-note", T().inThread));
    }
    // A shared task's first message is its card (the thread panel shows the card as the header).
    if (m.task !== undefined && !m.deleted && !o.inThread) {
      const task = m.task;
      col.append(
        taskCard(task, {
          self: selfLogin(),
          open: () =>
            task.pointId === undefined ? undefined : ctx.opts.onOpenTodos?.(task.pointId),
        }),
      );
    } else col.append(content(m, o.inThread));
    // A PR review thread: its status under the first message, an offer to track under a link.
    if (m.pr !== undefined && !m.deleted && !o.inThread) {
      if (isTracked(m.pr)) col.append(prPill(m.pr));
      else {
        const offer = prOffer(m.pr, m.mine, prActions(m));
        if (offer !== undefined) col.append(offer);
      }
      const roomOffer = prRoomOffer(m.pr, prActions(m));
      if (roomOffer !== undefined) col.append(roomOffer);
    }
    const chip = agentChip(m);
    if (chip) col.append(chip);
    const r = reactions(m);
    if (r) col.append(r);
    if (!o.inThread) {
      const t = threadSummary(m);
      if (t) col.append(t);
    }
    const under: (Node | string)[] = [];
    if (m.pinned) {
      const p = el("span", "chat-pinned-flag");
      p.append(ICONS.pin());
      p.title = T().pin;
      under.push(p);
    }
    // Their time under the last bubble of a run (ours is the receipt line after the run).
    if (!m.mine && o.last) under.push(el("span", "chat-t mono", clock(m.at)));
    if (under.length > 0) {
      const line = el("div", "chat-under");
      line.append(...under);
      col.append(line);
    }
    if (!m.deleted && !(editing?.id === m.id && editing.side === o.inThread))
      col.append(hoverBar(m, o.inThread));
    return row;
  };

  /** A transfer with no message of its own (an older peer's offer): its card, and an action
   *  bar with what applies to a file (copy its name). */
  const fileRow = (t: TransferView, o: RowOpts): HTMLElement => {
    const mine = t.direction === "out";
    const { row, col } = rowShell(mine, mine ? (selfLogin() ?? "") : t.peer, o);
    col.append(fileCard(t));
    if (!mine && o.last) {
      const line = el("div", "chat-under");
      line.append(el("span", "chat-t mono", clock(t.createdAt)));
      col.append(line);
    }
    const bar = el("div", "chat-hover");
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", T().messageActions);
    const b = el("button", "chat-hover-b", "⋯");
    b.type = "button";
    b.setAttribute("aria-label", T().more);
    b.title = T().more;
    b.addEventListener("click", () => {
      const menu = el("div", "chat-pop chat-menu");
      menu.setAttribute("role", "menu");
      const item = el("button", "chat-menu-item", T().copyText);
      item.type = "button";
      item.setAttribute("role", "menuitem");
      item.addEventListener("click", () => {
        copy(t.name);
        closeFloat();
      });
      menu.append(item);
      openFloat(b, menu, () => item.focus());
    });
    bar.append(b);
    col.append(bar);
    return row;
  };

  /** Sender of an item, and whether two items read as one run (same sender, close in time,
   *  both replies or neither). */
  const fromOf = (it: Item): string =>
    it.kind === "msg"
      ? lc(it.m.from)
      : it.t.direction === "out"
        ? (selfLogin() ?? "")
        : lc(it.t.peer);
  const sameRun = (a: Item | undefined, b: Item | undefined): boolean =>
    a !== undefined &&
    b !== undefined &&
    fromOf(a) === fromOf(b) &&
    b.at - a.at < RUN_MS &&
    (a.kind === "msg" ? a.m.thread === undefined : true) ===
      (b.kind === "msg" ? b.m.thread === undefined : true);

  // ---- thread side panel ---------------------------------------------------------------------

  function openThreadPanel(id: string): void {
    // A recording in another thread's panel was meant for that thread.
    if (openThread !== id) {
      threadComposer.cancelRecording();
      threadComposer.clearPending();
    }
    markedActivity = "";
    markedThread = "";
    openThread = id;
    renderSide();
    threadComposer.render();
    threadComposer.focus();
  }

  /** Opening a thread reads it: the conversation's own read mark leaves its replies alone. */
  function markOpenThreadRead(): void {
    const conv = convId();
    const root = openThread;
    if (conv === undefined || root === undefined || !shown()) return;
    // A PR turn found by polling has no unread message: opening its thread still reads its lines.
    const seen = `${conv}\n${root}`;
    if (seen !== markedActivity) {
      markedActivity = seen;
      ctx.api.collabActivityRead({ conv, thread: root }).catch(() => {
        markedActivity = "";
      });
    }
    const m = s.messages.find((x) => x.id === root);
    // The root's count covers threads I am in; a group thread I am not in has none, but its
    // unread replies are still read by opening it (so a later mention starts from here).
    const n = Math.max(
      m?.threadUnread ?? 0,
      s.messages.filter((x) => x.thread === root && x.unread && !x.mine).length,
    );
    if (n <= 0) {
      // Read: the next unread reply (the same count again) must be marked too.
      markedThread = "";
      return;
    }
    const key = `${conv}\n${root}\n${n}`;
    if (key === markedThread) return;
    markedThread = key;
    ctx.api.chatMarkThreadRead({ conv, root }).catch(() => {
      markedThread = "";
    });
  }

  function renderSide(): void {
    const parent =
      openThread === undefined ? undefined : s.messages.find((m) => m.id === openThread);
    side.hidden = parent === undefined;
    root.classList.toggle("chat-main--side", parent !== undefined);
    if (parent === undefined) {
      if (openThread !== undefined && s.messages.length > 0) {
        openThread = undefined;
        threadComposer.cancelRecording();
        threadComposer.clearPending();
      }
      sideTop.replaceChildren();
      sidePr.replaceChildren();
      sidePr.hidden = true;
      sideList.replaceChildren();
      lastSideKey = "";
      lastSideCount = 0;
      pendingSide.clear();
      seenSide = new Set();
      sideJump.button.hidden = true;
      ctx.viewingChanged();
      return;
    }
    // The composer stays where it is: re-attaching it would take the focus out of it.
    if (threadComposer.el.parentElement !== side) {
      side.append(
        sideHandle,
        sideTop,
        sidePr,
        sideList,
        sideJump.wrap,
        sideTypingLine,
        threadComposer.el,
      );
    }
    applySideWidth();
    const top = sideTop;
    top.replaceChildren();
    top.append(el("b", undefined, T().thread));
    top.append(
      iconBtn(T().closeThread, "close", () => {
        openThread = undefined;
        threadComposer.cancelRecording();
        threadComposer.clearPending();
        renderSide();
        composer.focus();
      }),
    );
    const prHost = sidePr;
    const parentPr = parent.pr;
    const parentTask = parent.deleted ? undefined : parent.task;
    if (parentTask !== undefined) {
      prHost.hidden = false;
      const paint = (extra: { subs?: Point[]; members?: string[] } = {}): void =>
        prHost.replaceChildren(
          taskHeader(parentTask, {
            self: selfLogin(),
            actions: taskActions(parentTask),
            ...extra,
          }),
        );
      const pointId = parentTask.pointId;
      // Painted again only when the task changed (or after my own write): a push that changes
      // nothing here must not close an open select or reset an armed "Stop sharing".
      const sig = JSON.stringify(parentTask);
      const painted = prHost.firstElementChild?.classList.contains("task-card--head") === true;
      if (taskHead?.sig !== sig || !painted) {
        const keep = taskHead?.pointId === pointId ? taskHead : undefined;
        const head: NonNullable<typeof taskHead> = {
          sig,
          ...(pointId === undefined ? {} : { pointId }),
          ...(keep?.subs === undefined ? {} : { subs: keep.subs }),
          ...(keep?.members === undefined ? {} : { members: keep.members }),
        };
        taskHead = head;
        paint(head);
        if (pointId !== undefined && parentTask.state === "active") {
          void Promise.all([
            ctx.api.todosDetail(pointId),
            ctx.api.todosShareTargets({ pointId }),
          ]).then(
            ([detail, targets]) => {
              if (taskHead !== head || openThread !== parent.id) return;
              const members = targets.convs
                .find((c) => c.conv === parentTask.conv)
                ?.members.filter((x) => x.reachable)
                .map((x) => x.login);
              head.subs = (detail?.children ?? []).filter((c) => c.parentId === pointId);
              if (members !== undefined) head.members = members;
              paint(head);
            },
            () => undefined,
          );
        }
      }
    } else if (
      parentPr !== undefined &&
      (parentPr.mode === "tracking" || parentPr.mode === "offered")
    ) {
      prHost.hidden = false;
      prHost.replaceChildren(
        prHeader(parentPr, {
          rootText: parent.text,
          self: selfLogin(),
          actions: prActions(parent),
        }),
      );
    } else {
      prHost.hidden = true;
      prHost.replaceChildren();
    }
    const list = sideList;
    const sideKeyNow = `${convId() ?? ""}\n${parent.id}`;
    // The flag the scroll listener keeps: content that grows below a reader at the bottom
    // (a clip's metadata, a file card) must not make them look "scrolled up".
    const wasAtBottomSide = sideStick;
    const prevTop = list.scrollTop;
    list.replaceChildren();
    linkAttachments();
    const names = s.selection?.kind === "group";
    list.append(messageRow(parent, { first: true, last: true, inThread: true, names }));
    const replies = s.messages.filter((m) => m.thread === parent.id && !isMarkersOnly(m.text));
    if (replies.length > 0) {
      const sep = el("div", "chat-side-sep");
      sep.append(el("span", undefined, T().replies(replies.length)));
      list.append(sep);
    }
    const runOf = replies.map((m): Item => ({ at: m.at, kind: "msg", m }));
    runOf.forEach((it, i) => {
      if (it.kind !== "msg") return;
      list.append(
        messageRow(it.m, {
          first: !sameRun(runOf[i - 1], it),
          last: !sameRun(it, runOf[i + 1]),
          inThread: true,
          names,
        }),
      );
    });
    side.onkeydown = (e) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        openThread = undefined;
        threadComposer.cancelRecording();
        threadComposer.clearPending();
        renderSide();
        composer.focus();
      }
    };
    const replyCount = replies.length;
    const how = followDecision({
      keyChanged: sideKeyNow !== lastSideKey,
      newItems: replyCount > lastSideCount,
      shown: shown(),
      focused: focused(),
      wasAtBottom: wasAtBottomSide,
    });
    if (how === "bottom") {
      list.scrollTop = list.scrollHeight;
      sideStick = true;
      deferSide = false;
    } else {
      list.scrollTop = prevTop;
      if (how === "defer") deferSide = true;
    }
    trackPending(pendingSide, seenSide, replies, sideKeyNow !== lastSideKey || wasAtBottomSide);
    seenSide = new Set(replies.map((m) => m.id));
    lastSideKey = sideKeyNow;
    lastSideCount = replyCount;
    renderTyping();
    paintJump(sideJump.button, sideList, pendingSide, false);
    markOpenThreadRead();
    ctx.viewingChanged();
  }

  // ---- header --------------------------------------------------------------------------------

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

  const pinnedButton = (): HTMLElement[] => {
    const pinned = s.messages.filter((m) => m.pinned && !m.deleted);
    if (pinned.length === 0) return [];
    const b = el("button", "people-btn chat-pins-btn");
    b.type = "button";
    b.append(ICONS.pin(), T().pinnedCount(pinned.length));
    b.setAttribute("aria-expanded", String(pinsOpen));
    b.addEventListener("click", () => {
      pinsOpen = !pinsOpen;
      if (!pinsOpen) {
        closeFloat();
        return;
      }
      const box = el("div", "chat-pop chat-pins");
      box.append(el("div", "chat-pop-lbl", T().pinnedTitle));
      for (const m of pinned) {
        const item = el("button", "chat-pin-item");
        item.type = "button";
        const who = el("b");
        who.append(m.mine ? T().you : bdi(at(m.from)));
        const text = el("span", "chat-pin-text");
        text.dir = "auto";
        text.textContent = cleanText(plainText(m.text), 140);
        item.append(who, el("span", "chat-t mono", clock(m.at)), text);
        item.addEventListener("click", () => {
          closeFloat();
          pinsOpen = false;
          jumpTo(m.id);
        });
        box.append(item);
      }
      openFloat(b, box, () => (box.querySelector("button") as HTMLButtonElement | null)?.focus());
      floatClose = ((prev) => () => {
        prev?.();
        pinsOpen = false;
      })(floatClose);
    });
    return [b];
  };

  const searchButton = (): HTMLButtonElement => {
    const b = iconBtn(T().searchConv, "search", () => {
      searchBar.hidden = !searchBar.hidden;
      if (searchBar.hidden) {
        searchQuery = "";
        renderThread();
      } else (searchBar.querySelector("input") as HTMLInputElement | null)?.focus();
    });
    b.setAttribute("aria-pressed", String(!searchBar.hidden));
    return b;
  };

  // ---- chat zoom (Aa) ------------------------------------------------------------------------

  let zoomSync: (() => void) | undefined;
  /** Keeps a reader at the bottom after a reflow (zoom, width): set once the feeds exist. */
  let afterReflow: (() => void) | undefined;
  const applyZoom = (): void => {
    root.style.setProperty("--chat-scale", String(zoom.percent / 100));
    root.dataset["wide"] = zoom.wide ? "on" : "off";
    if (!side.hidden) applySideWidth();
    // A menu or picker anchored inside the chat would drift off its anchor at the new scale.
    if (floatClose !== undefined && !floatUnzoomed) closeFloat();
    zoomSync?.();
    afterReflow?.();
  };
  const setZoom = (next: ChatZoom): void => {
    zoom = next;
    saveChatZoom(next);
    applyZoom();
  };
  const zoomPopover = (): HTMLElement => {
    const box = el("div", "chat-zoom");
    box.append(el("h4", "chat-zoom-h", T().chatZoom));
    const seg = el("div", "chat-zoom-seg");
    const steps = ZOOM_STEPS.map((p) => {
      const b = el("button", "chat-zoom-step", T().chatZoomPercent(p));
      b.type = "button";
      b.addEventListener("click", () => setZoom({ ...zoom, percent: p }));
      return [p, b] as const;
    });
    seg.append(...steps.map(([, b]) => b));
    const row = el("div", "chat-zoom-row");
    const tog = el("button", "chat-zoom-tog");
    tog.type = "button";
    tog.setAttribute("role", "switch");
    tog.setAttribute("aria-label", T().chatZoomWide);
    tog.addEventListener("click", () => setZoom({ ...zoom, wide: !zoom.wide }));
    row.append(el("span", undefined, T().chatZoomWide), el("span", "chat-zoom-sp"), tog);
    box.append(
      seg,
      row,
      el("div", "chat-zoom-hint", T().chatZoomHint(hostPlatform() === "darwin" ? "⌘" : "Ctrl")),
    );
    zoomSync = () => {
      for (const [p, b] of steps) {
        b.classList.toggle("is-on", p === zoom.percent);
        b.setAttribute("aria-pressed", String(p === zoom.percent));
      }
      tog.classList.toggle("is-on", zoom.wide);
      tog.setAttribute("aria-checked", String(zoom.wide));
    };
    zoomSync();
    return box;
  };
  const zoomButton = (): HTMLButtonElement => {
    const b = el("button", "chat-zoom-btn", T().chatZoomShort);
    b.type = "button";
    b.setAttribute("aria-label", T().chatZoom);
    b.setAttribute("aria-haspopup", "dialog");
    b.title = T().chatZoom;
    b.addEventListener("click", () => {
      const node = zoomPopover();
      openFloat(b, node, () => node.querySelector<HTMLButtonElement>(".is-on")?.focus(), true);
      floatClose = ((prev) => () => {
        prev?.();
        zoomSync = undefined;
      })(floatClose);
    });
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
        ...pinnedButton(),
        searchButton(),
      );
      renderOooBanner(oooBanner, c.login, displayName(c), online(s, c.login));
      if (c.state === "active") {
        const on = online(s, c.login);
        const off = T().callOff(isolate(at(c.displayLogin)));
        // Offline: still pressable — it leaves a missed call they see when they are back.
        const offlineBtn = (label: string, name: "phone" | "video", kind: "audio" | "video") => {
          const b = iconBtn(label, name, () => offlineCall(c, kind), name === "video" ? 17 : 16);
          b.title = T().offlineCallTitle(isolate(displayName(c)));
          b.classList.add("is-offline");
          return b;
        };
        head.append(
          labelBtn(T().request, "robot", () => openPop("request", c)),
          ...ctx.shares.headerControls(c, () => openPop("share", c)),
          el("span", "people-sep"),
          on
            ? callBtn(T().voiceCall, "phone", on, off, () => call([c.login], "audio"))
            : offlineBtn(T().voiceCall, "phone", "audio"),
          on
            ? callBtn(T().videoCall, "video", on, off, () => call([c.login], "video"))
            : offlineBtn(T().videoCall, "video", "video"),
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
        ...pinnedButton(),
        searchButton(),
        el("span", "people-sep"),
        callBtn(T().groupVoiceCall, "phone", anyOn, T().groupOffline, () => call(others, "audio")),
        callBtn(T().groupVideoCall, "video", anyOn, T().groupOffline, () => call(others, "video")),
      );
    }
    head.append(zoomButton());
    const toggle = iconBtn(s.profileOpen ? T().hideProfile : T().showProfile, "panel", () => {
      s.profileOpen = !s.profileOpen;
      ctx.render();
    });
    toggle.setAttribute("aria-pressed", String(s.profileOpen));
    head.append(toggle);
  };

  // Search within the conversation: the loaded messages whose text matches, the rest hidden.
  const searchInput = el("input", "chat-search-input people-control");
  searchInput.type = "search";
  searchInput.placeholder = T().searchConv;
  searchInput.setAttribute("aria-label", T().searchConv);
  searchInput.dir = "auto";
  const searchCount = el("span", "chat-search-n mono");
  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value.trim().toLowerCase();
    renderThread();
  });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      searchInput.value = "";
      searchQuery = "";
      searchBar.hidden = true;
      renderThread();
      composer.focus();
    }
  });
  const searchIcon = el("span", "chat-search-ic");
  searchIcon.append(ICONS.search());
  searchBar.append(searchIcon, searchInput, searchCount);

  function jumpTo(id: string): void {
    const m = s.messages.find((x) => x.id === id);
    if (m?.thread !== undefined && s.messages.some((x) => x.id === m.thread)) {
      openThreadPanel(m.thread);
      return;
    }
    flash = id;
    renderThread();
    const row = thread.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
    row?.scrollIntoView({ block: "center" });
    row?.focus();
    setTimeout(() => {
      if (flash === id) flash = undefined;
      row?.classList.remove("is-flash");
    }, 1600);
  }

  // ---- scheduled messages --------------------------------------------------------------------

  async function loadScheduled(): Promise<void> {
    const conv = convId();
    const key = conv ?? "";
    if (key === scheduledKey) return;
    scheduledKey = key;
    scheduled = conv === undefined ? [] : await ctx.api.chatScheduled({ conv }).catch(() => []);
    renderScheduled();
  }

  function renderScheduled(): void {
    scheduledHost.replaceChildren();
    scheduledHost.hidden = scheduled.length === 0;
    for (const x of scheduled) {
      const row = el("div", "chat-sched-row");
      const when =
        x.sendAt !== undefined
          ? T().scheduledFor(`${dayLabel(x.sendAt)} ${clock(x.sendAt)}`)
          : T().scheduledOnline(isolate(at(x.whenOnline ?? "")));
      const text = el("span", "chat-sched-text");
      text.dir = "auto";
      text.textContent = cleanText(plainText(x.text), 80);
      row.append(
        el("span", "chat-sched-ic", "🕘"),
        el("span", "chat-sched-when", when),
        text,
        iconBtn(T().cancel, "close", () => {
          ctx.api.chatCancelScheduled({ sid: x.sid }).then(
            () => {
              scheduledKey = "";
              void loadScheduled();
            },
            () => ctx.fail(T().failed),
          );
        }),
      );
      scheduledHost.append(row);
    }
  }

  // ---- thread --------------------------------------------------------------------------------

  const renderThread = (): void => {
    // A hidden feed measures 0 high ("at the bottom"), so go by where the reader was when last seen.
    const wasAtBottom = stick;
    const prevTop = thread.scrollTop;
    thread.replaceChildren();
    const sel = s.selection;
    if (sel === undefined) return;
    const key = selKey(sel);
    const summary = selectedConv(s);
    const members = summary?.members.length ?? 2;
    const ids = new Set(s.messages.map((m) => m.id));
    const q = searchQuery;
    // A reply lives in its thread panel (unless its first message is not loaded).
    const isReplyShown = (m: ChatMessageView): boolean =>
      m.thread !== undefined && ids.has(m.thread);
    // The unread line: where this conversation's unread messages began when it was opened.
    if (marker.key !== key && s.messages.length > 0) {
      marker = {
        key,
        // A routine room line never anchors the unread line.
        id: s.messages.find(
          (m) => m.unread && !m.mine && !isReplyShown(m) && m.roomMarker?.quiet !== true,
        )?.id,
      };
    }
    const visibleMsgs = s.messages.filter((m) => {
      // Replies live in their thread panel, unless their first message is not loaded.
      if (isReplyShown(m) && q === "") return false;
      // A message that is only marker lines has nothing to show.
      if (isMarkersOnly(m.text) && (m.replies ?? 0) === 0) return false;
      if (q !== "") return !m.deleted && plainText(m.text).toLowerCase().includes(q);
      return true;
    });
    searchCount.textContent = q === "" ? "" : T().searchResults(visibleMsgs.length);
    // Transfers announced by a message are shown in that message's bubble.
    const claimed = linkAttachments();
    const items: Item[] = [
      ...visibleMsgs.map((m): Item => ({ at: m.at, kind: "msg", m })),
      ...(q === ""
        ? s.transfers
            .filter((t) => !claimed.has(t.xfer))
            .map((t): Item => ({ at: t.createdAt, kind: "file", t }))
        : []),
    ].sort((a, b) => a.at - b.at);
    for (const w of summary?.unreachable ?? []) {
      const note = el("div", "people-note");
      const isBlocked = contactOf(s, w)?.state === "blocked";
      note.append(bdi(at(w)), isBlocked ? T().blockedNote : T().notYourContact);
      thread.append(note);
    }
    if (items.length === 0) thread.append(el("div", "people-note", T().noMessages));
    // A day line or the unread line breaks a run.
    const breakAt = items.map((it, i) => {
      const prevDay = i === 0 ? "" : new Date((items[i - 1] as Item).at).toDateString();
      const marked = it.kind === "msg" && it.m.id === marker.id && q === "";
      return i === 0 || new Date(it.at).toDateString() !== prevDay || marked;
    });
    const names = sel.kind === "group";
    items.forEach((it, i) => {
      if (
        i === 0 ||
        new Date(it.at).toDateString() !== new Date((items[i - 1] as Item).at).toDateString()
      ) {
        const sep = el("div", "people-day");
        sep.append(el("span"), el("span", "people-lbl", dayLabel(it.at)), el("span"));
        thread.append(sep);
      }
      if (it.kind === "msg" && it.m.id === marker.id && q === "") {
        const line = el("div", "chat-unread-line");
        line.append(el("span"), el("span", "chat-unread-lbl", T().newMarker));
        thread.append(line);
      }
      const o: RowOpts = {
        first: breakAt[i] === true || !sameRun(items[i - 1], it),
        last: breakAt[i + 1] === true || !sameRun(it, items[i + 1]),
        inThread: false,
        names,
      };
      if (it.kind === "file") {
        thread.append(fileRow(it.t, o));
        return;
      }
      thread.append(messageRow(it.m, o));
      // Our receipt and time, under the last bubble of our run.
      if (it.m.mine && o.last) {
        const rc = el("div", "people-receipt mono");
        rc.append(icon("checks", 14), `${receiptWord(it.m, members)} · ${clock(it.m.at)}`);
        thread.append(rc);
      }
    });
    if (sel.kind === "direct" && q === "") {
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
      thread.append(...ctx.outgoing.cards(sel.login), ...ctx.shares.cards(sel.login));
    }
    const count = items.length;
    const how = followDecision({
      keyChanged: key !== lastKey,
      newItems: count > lastCount,
      shown: shown(),
      focused: focused(),
      wasAtBottom,
    });
    if (flash !== undefined) thread.scrollTop = prevTop;
    else if (how === "bottom") {
      thread.scrollTop = thread.scrollHeight;
      stick = true;
      deferMain = false;
    } else {
      thread.scrollTop = prevTop;
      if (how === "defer") deferMain = true;
    }
    trackPending(
      pendingMain,
      seenMain,
      items.flatMap((it) => (it.kind === "msg" ? [it.m] : [])),
      key !== lastKey || wasAtBottom,
    );
    // Everything held counts as seen, not only what the search filter shows: clearing a search
    // must not turn old messages into "new" ones.
    seenMain = new Set(s.messages.map((m) => m.id));
    paintJump(mainJump.button, thread, pendingMain, true);
    if (key !== lastKey) {
      openThread = undefined;
      composer.cancelRecording();
      composer.clearPending();
      threadComposer.cancelRecording();
      threadComposer.clearPending();
      editing = undefined;
      searchQuery = "";
      searchInput.value = "";
      searchBar.hidden = true;
      closeFloat();
    }
    lastKey = key;
    lastCount = count;
  };

  /** Messages from others that came in while the reader was away from the bottom. A reader at
   *  the bottom (or a different conversation) is followed instead: nothing is pending. */
  const trackPending = (
    pending: Set<string>,
    seen: ReadonlySet<string>,
    msgs: readonly ChatMessageView[],
    followed: boolean,
  ): void => {
    if (followed) {
      pending.clear();
      return;
    }
    for (const m of msgs) if (!m.mine && !m.deleted && !seen.has(m.id)) pending.add(m.id);
  };

  /** The pill over a feed: "↓ N new messages" or "↓ Jump to latest", hidden at the bottom. */
  const paintJump = (
    button: HTMLButtonElement,
    box: HTMLElement,
    pending: Set<string>,
    withKey: boolean,
  ): void => {
    const pill = shown() ? jumpPill(box, pending.size) : undefined;
    button.hidden = pill === undefined;
    if (pill === undefined) return;
    const label = pill.kind === "new" ? T().newMessages(pill.count) : T().jumpLatest;
    button.setAttribute("aria-label", pill.kind === "new" ? label : T().jumpLatestAria);
    button.replaceChildren(label, ...(withKey ? [el("span", "chat-jump-k", "End")] : []));
  };

  const jumpEnd = (side: boolean): void => {
    const box = side ? sideList : thread;
    (side ? pendingSide : pendingMain).clear();
    if (side) {
      sideStick = true;
      deferSide = false;
      holdSide = true;
    } else {
      stick = true;
      deferMain = false;
      holdMain = true;
    }
    scrollBoxToEnd(box, true);
    paintJump(
      side ? sideJump.button : mainJump.button,
      box,
      side ? pendingSide : pendingMain,
      !side,
    );
    // If the browser never reports the end (no animation), do not hold the flag forever.
    setTimeout(() => {
      if (side) holdSide = false;
      else holdMain = false;
      const at = isAtBottom(box);
      if (side) sideStick = at;
      else stick = at;
      paintJump(
        side ? sideJump.button : mainJump.button,
        box,
        side ? pendingSide : pendingMain,
        !side,
      );
    }, 900);
  };
  mainJump.button.addEventListener("click", () => jumpEnd(false));
  sideJump.button.addEventListener("click", () => jumpEnd(true));
  // End jumps to the latest message unless it belongs to a text field.
  root.addEventListener("keydown", (e) => {
    if (e.key !== "End" || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.defaultPrevented || isTextTarget(e.target)) return;
    const inSide = side.contains(e.target as Node);
    e.preventDefault();
    jumpEnd(inSide);
  });
  // A deliberate scroll, key or press on a feed ends the "hold" of a jump in progress, so a
  // message arriving meanwhile cannot pull a reader who has just scrolled up.
  for (const [box, release] of [
    [thread, () => (holdMain = false)],
    [sideList, () => (holdSide = false)],
  ] as const) {
    for (const ev of ["wheel", "touchstart", "pointerdown", "keydown"] as const) {
      box.addEventListener(ev, release, { passive: true });
    }
  }
  // A click on the feed gives it the keyboard, so End reaches it.
  thread.tabIndex = -1;
  sideList.tabIndex = -1;

  thread.addEventListener("scroll", () => {
    if (!shown()) return;
    const r = settleStick(thread, holdMain);
    stick = r.stick;
    holdMain = r.holding;
    if (stick) pendingMain.clear();
    paintJump(mainJump.button, thread, pendingMain, true);
  });
  sideList.addEventListener("scroll", () => {
    if (!shown()) return;
    const r = settleStick(sideList, holdSide);
    sideStick = r.stick;
    holdSide = r.holding;
    if (sideStick) pendingSide.clear();
    paintJump(sideJump.button, sideList, pendingSide, false);
  });

  // Late growth (media metadata, a file card replacing its placeholder) keeps a reader who is
  // at the bottom at the bottom.
  const regrow = (box: HTMLElement, isStuck: () => boolean): void => {
    if (shown() && isStuck()) box.scrollTop = box.scrollHeight;
  };
  for (const ev of ["load", "loadedmetadata"]) {
    thread.addEventListener(ev, () => regrow(thread, () => stick), true);
    sideList.addEventListener(ev, () => regrow(sideList, () => sideStick), true);
  }

  afterReflow = (): void => {
    regrow(thread, () => stick);
    regrow(sideList, () => sideStick);
    paintJump(mainJump.button, thread, pendingMain, true);
    paintJump(sideJump.button, sideList, pendingSide, false);
  };

  const scrollToLatest = (): void => {
    thread.scrollTop = thread.scrollHeight;
    sideList.scrollTop = sideList.scrollHeight;
    stick = true;
    sideStick = true;
    deferMain = false;
    deferSide = false;
    pendingMain.clear();
    pendingSide.clear();
    paintJump(mainJump.button, thread, pendingMain, true);
    paintJump(sideJump.button, sideList, pendingSide, false);
  };
  const onShown = (): void => {
    if (!shown()) return;
    if (deferMain || stick) {
      thread.scrollTop = thread.scrollHeight;
      pendingMain.clear();
    }
    if (deferSide || sideStick) {
      sideList.scrollTop = sideList.scrollHeight;
      pendingSide.clear();
    }
    deferMain = false;
    deferSide = false;
    paintJump(mainJump.button, thread, pendingMain, true);
    paintJump(sideJump.button, sideList, pendingSide, false);
  };

  // ---- thread panel width --------------------------------------------------------------------

  let sideWidth = loadSideWidth() ?? SIDE_DEFAULT_PX;
  const applySideWidth = (width: number = sideWidth): number => {
    const w = clampSideWidth(width, root.clientWidth);
    root.style.setProperty("--chat-side-w", `${w}px`);
    sideHandle.setAttribute("aria-valuenow", String(Math.round(w)));
    if (root.clientWidth > 0) {
      sideHandle.setAttribute("aria-valuemax", String(Math.round(root.clientWidth * 0.6)));
    }
    afterReflow?.();
    return w;
  };
  const dragTo = (clientX: number): void => {
    const rtl = getComputedStyle(root).direction === "rtl";
    sideWidth = applySideWidth(widthFromPointer(clientX, root.getBoundingClientRect(), rtl));
  };
  sideHandle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    sideHandle.setPointerCapture?.(e.pointerId);
    root.classList.add("chat-main--resizing");
    const move = (ev: PointerEvent): void => dragTo(ev.clientX);
    const end = (): void => {
      sideHandle.removeEventListener("pointermove", move);
      sideHandle.removeEventListener("pointerup", end);
      sideHandle.removeEventListener("pointercancel", end);
      root.classList.remove("chat-main--resizing");
      saveSideWidth(sideWidth);
    };
    sideHandle.addEventListener("pointermove", move);
    sideHandle.addEventListener("pointerup", end);
    sideHandle.addEventListener("pointercancel", end);
  });
  sideHandle.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const rtl = getComputedStyle(root).direction === "rtl";
    // The handle sits on the panel's inline-start edge: moving it toward the start widens it.
    const grow = (e.key === "ArrowLeft") !== rtl;
    sideWidth = applySideWidth(sideWidth + (grow ? 24 : -24));
    saveSideWidth(sideWidth);
  });
  window.addEventListener("resize", () => {
    if (!side.hidden) applySideWidth();
  });

  applyZoom();

  const render = (): void => {
    // Another conversation: the room goes; the same one: it reads the thread's fresh view.
    if (roomPane !== undefined && roomPane.conv !== convId()) closeRoomPane();
    else roomPane?.pane.refresh();
    const sel = s.selection;
    const c = sel?.kind === "direct" ? contactOf(s, sel.login) : undefined;
    const g = sel?.kind === "group" ? selectedConv(s) : undefined;
    const has = c !== undefined || g !== undefined;
    if (pop !== undefined && (pop.key !== selKey(sel) || c?.state !== "active")) closePop();
    else pop?.refresh();

    // The feed is rebuilt: a row moved in the DOM drops the focus, so give it back to the edit box.
    const editFocused = editing !== undefined && editBox.contains(document.activeElement);
    head.hidden = !has;
    if (has) {
      renderThread();
      renderHead();
      renderSide();
      void loadScheduled();
    } else {
      head.replaceChildren();
      oooBanner.hidden = true;
      thread.replaceChildren(el("div", "people-note", T().pickConversation));
      side.hidden = true;
      lastKey = "";
      lastCount = 0;
    }
    renderTyping();
    if (editFocused && editing !== undefined && !editComposer.input.matches(":focus"))
      editComposer.focus();

    errorSlot.hidden = s.error === undefined;
    errorSlot.textContent = s.error ?? "";

    const blocked = c?.state === "blocked";
    const isOffline = c !== undefined && !blocked && !online(s, c.login);
    composer.el.hidden = !has || blocked;
    composer.render();
    threadComposer.render();
    offlineNote.hidden = !isOffline;
    offlineNote.replaceChildren();
    if (isOffline && c !== undefined) {
      offlineNote.append(bdi(at(c.displayLogin)), T().offlineQueueTail);
    }
    // Back online: the "notify me" watch has fired (main showed it); the notice goes too.
    if (c !== undefined && online(s, c.login)) s.watching.delete(c.login);
    if (s.offlineCall !== undefined && c?.login === s.offlineCall.login && !online(s, c.login)) {
      offlineNote.hidden = false;
      offlineNote.replaceChildren(offlineCallNotice(c));
    }
  };

  return {
    el: root,
    render,
    getDraft: () => composer.getDraft(),
    cancelRecording() {
      composer.cancelRecording();
      composer.clearPending();
      threadComposer.cancelRecording();
      threadComposer.clearPending();
    },
    setDraft(text) {
      composer.setDraft(text);
    },
    dispose() {
      composer.dispose();
      threadComposer.dispose();
      editComposer.dispose();
    },
    onShown,
    isAtBottom: () => (shown() ? isAtBottom(thread) : stick),
    scrollToLatest,
    openThreadId: () => openThread,
    jump: (id) => jumpTo(id),
    activityChanged() {
      markedActivity = "";
      markOpenThreadRead();
    },
    openThread: (id) => {
      if (s.messages.some((m) => m.id === id)) openThreadPanel(id);
    },
    openFixRoom: (id) => {
      const m = s.messages.find((x) => x.id === id);
      const room = m?.pr?.fixRoom;
      if (m !== undefined && room !== undefined) prActions(m).fixRoom?.openRoom(room);
    },
    zoomBy: (dir) => setZoom({ ...zoom, percent: stepZoom(zoom.percent, dir) }),
  };
}
