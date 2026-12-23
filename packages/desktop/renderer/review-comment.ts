// The one renderer of a PR comment, shared by the Reviews page and the
// Terminal dock so the two look and behave the same. Everything a comment
// carries is another person's text: it goes in through textContent or
// renderReviewBody (which builds DOM nodes and refuses credential links),
// never as markup.
import type { QueuedComment, ReviewThreadInfo } from "@jarvis/core";
import { MESSAGES } from "../src/messages.js";
import { cleanText } from "./collab-text.js";
import { fileIcon } from "./file-icons.js";
import { detectLanguage } from "./format.js";
import { renderReviewBody } from "./review-markdown.js";
import type { ThreadModel, ThreadNode } from "./review-thread-model.js";

/** core's REVIEW_MARKER (reviews/types.ts), which the renderer cannot import
 *  as a value; reviews-view.test.ts pins the two equal. */
export const JARVIS_MARKER = "<!-- jarvis:auto -->";
/** GitHub's own limit on a comment body; longer is refused before IPC. */
export const REVIEW_REPLY_MAX = 65_536;

export type ReviewCommentCtx = {
  prKey: string;
  language: "ar" | "en";
  /** Keys of expanded bodies and sections: `${prKey}:${commentId}`. */
  expanded: ReadonlySet<string>;
  /** Flips one key of `expanded`. */
  onToggle(id: string): void;
  /** `targetId` is the comment GitHub accepts a reply to, or "" for a top-level post;
   *  `commentId` is the comment whose button was pressed. */
  onReply?(targetId: string, author: string, commentId?: string): void;
  onDeliver?(): void;
  onRequeue?(id: string): void;
  onResolve?(threadId: string, resolved: boolean): void;
  onLink(href: string): void;
  /** Also offer Reply on issue comments and review bodies (they post top-level). */
  topLevelReply?: boolean;
  /** Offers a per-comment "Include in findings" checkbox (the page only; the dock omits it). */
  findingPick?: {
    enabled(entry: QueuedComment): boolean;
    checked(id: string): boolean;
    toggle(id: string, on: boolean): void;
  };
};

/** GitHub only takes replies to a thread's top-level comment. */
export function replyTargetOf(comment: { id: string; inReplyTo?: string }): string {
  return comment.inReplyTo ?? comment.id;
}

function hhmm(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Text and direction together, so an Arabic name or comment reads RTL. */
function setText(node: HTMLElement, raw: string): void {
  const clean = cleanText(raw);
  const language = detectLanguage(clean);
  node.dir = language === "ar" ? "rtl" : "ltr";
  node.classList.toggle("arabic", language === "ar");
  node.textContent = clean;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) setText(node, text);
  return node;
}

function button(
  k: string,
  text: string,
  className: string,
  onClick: () => void,
): HTMLButtonElement {
  const node = el("button", className, text);
  node.type = "button";
  node.dataset.k = k;
  node.addEventListener("click", onClick);
  return node;
}

export function renderReviewComment(
  entry: QueuedComment,
  ctx: ReviewCommentCtx,
  extras?: { replied?: boolean; thread?: { id: string; resolved: boolean } },
): HTMLElement {
  const { comment, state } = entry;
  const L = ctx.language;
  const article = el("article", `reviews-comment reviews-comment--${state}`);
  if (comment.inReplyTo !== undefined) article.classList.add("reviews-comment--reply");

  const head = el("div", "reviews-comment-head");
  const own = state === "own";
  head.append(
    el(
      "span",
      `mono reviews-author${own ? " reviews-author--own" : ""}`,
      own ? MESSAGES.reviewsYou(L) : `@${comment.author}`,
    ),
  );
  const inline = comment.kind === "review-inline" && comment.path !== undefined;
  const where = inline
    ? `${comment.path}${comment.line === undefined ? "" : `:${comment.line}`}`
    : comment.kind === "review-body"
      ? MESSAGES.reviewsKindReview(L)
      : MESSAGES.reviewsKindIssue(L);
  if (comment.kind === "review-inline" && comment.path !== undefined) {
    const parts = comment.path.split("/");
    const folder = parts.length > 1 ? parts[parts.length - 2] : undefined;
    head.append(
      fileIcon(
        parts[parts.length - 1] ?? comment.path,
        folder === undefined ? {} : { parent: folder },
      ),
    );
  }
  head.append(
    el(
      "span",
      `mono reviews-where${comment.kind === "review-inline" ? " reviews-where--path" : ""}`,
      where,
    ),
    el("span", "reviews-spacer"),
  );
  const pick = ctx.findingPick;
  if (pick?.enabled(entry)) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "reviews-pick";
    box.checked = pick.checked(comment.id);
    box.setAttribute("aria-label", MESSAGES.reviewsIncludeFinding(L));
    box.addEventListener("change", () => pick.toggle(comment.id, box.checked));
    head.append(box);
  }

  if (state === "queued") {
    head.append(
      el(
        "span",
        "mono reviews-state--queued",
        MESSAGES.reviewsCommentQueued(hhmm(comment.createdAt), L),
      ),
    );
    const deliver = ctx.onDeliver;
    if (deliver !== undefined) {
      head.append(
        button(
          "deliver",
          MESSAGES.reviewsDeliverNow(L),
          "reviews-btn reviews-btn--small reviews-btn--accent",
          () => deliver(),
        ),
      );
    }
  } else if (state === "delivered") {
    const text = MESSAGES.reviewsCommentDelivered(hhmm(entry.deliveredAt ?? comment.createdAt), L);
    head.append(
      el(
        "span",
        "mono reviews-muted",
        extras?.replied === true ? `${text} · ${MESSAGES.reviewsCommentReplied(L)}` : text,
      ),
    );
  } else if (state === "history" && comment.body.includes(JARVIS_MARKER)) {
    // Never queued (core trigger.ts): Jarvis's own marker, so no Send.
    head.append(el("span", "mono reviews-muted", MESSAGES.reviewsCommentSkippedMarker(L)));
  } else if (state === "history") {
    if (entry.held === true) {
      const chip = el("span", "mono reviews-chip reviews-held", MESSAGES.reviewsHeld(L));
      chip.title = MESSAGES.reviewsHeldHint(L);
      head.append(chip, el("span", "reviews-muted reviews-held-hint", MESSAGES.reviewsHeldHint(L)));
    } else {
      head.append(el("span", "mono reviews-muted", MESSAGES.reviewsCommentHistory(L)));
    }
    const requeue = ctx.onRequeue;
    if (requeue !== undefined) {
      head.append(
        button(
          "requeue",
          MESSAGES.reviewsSendToSession(L),
          "reviews-btn reviews-btn--small reviews-btn--accent",
          () => requeue(comment.id),
        ),
      );
    }
  } else {
    head.append(el("span", "mono reviews-muted", hhmm(comment.createdAt)));
  }

  const reply = ctx.onReply;
  if (
    reply !== undefined &&
    !own &&
    (comment.kind === "review-inline" || ctx.topLevelReply === true)
  ) {
    head.append(
      button("reply", MESSAGES.reviewsReply(L), "reviews-btn reviews-btn--small", () =>
        reply(
          comment.kind === "review-inline" ? replyTargetOf(comment) : "",
          comment.author,
          comment.id,
        ),
      ),
    );
  }
  const info = extras?.thread;
  const resolve = ctx.onResolve;
  if (!own && info !== undefined && resolve !== undefined) {
    head.append(
      button(
        "resolve",
        info.resolved ? MESSAGES.reviewsUnresolve(L) : MESSAGES.reviewsResolve(L),
        "reviews-btn reviews-btn--small",
        () => resolve(info.id, !info.resolved),
      ),
    );
  }
  article.append(head);

  if (comment.diffHunk !== undefined && comment.diffHunk !== "") {
    const hunk = el("pre", "reviews-hunk mono");
    for (const line of comment.diffHunk.split("\n").slice(-6)) {
      const span = el(
        "span",
        line.startsWith("+")
          ? "reviews-hunk-add"
          : line.startsWith("-")
            ? "reviews-hunk-del"
            : undefined,
      );
      span.textContent = `${cleanText(line)}\n`;
      hunk.append(span);
    }
    article.append(hunk);
  }

  const key = `${ctx.prKey}:${comment.id}`;
  const expanded = ctx.expanded.has(key);
  const toggle = (): void => ctx.onToggle(key);
  const rendered = renderReviewBody(cleanText(comment.body), {
    onLink: ctx.onLink,
    expanded,
    isBot: comment.isBot,
    language: L,
  });
  if (comment.isBot && !expanded) {
    const line = el("div", "reviews-bot-line");
    line.append(
      el("span", "reviews-muted", MESSAGES.reviewsBotCollapsed(comment.author, L)),
      button("toggle", MESSAGES.reviewsShowMore(L), "reviews-link", toggle),
    );
    article.append(line);
    return article;
  }
  const body = el("div", "reviews-body");
  const bodyLanguage = detectLanguage(comment.body);
  body.dir = bodyLanguage === "ar" ? "rtl" : "ltr";
  body.classList.toggle("arabic", bodyLanguage === "ar");
  body.append(rendered.node);
  article.append(body);
  if (rendered.collapsible) {
    article.append(
      button(
        "toggle",
        expanded ? MESSAGES.reviewsShowLess(L) : MESSAGES.reviewsShowMore(L),
        "reviews-link",
        toggle,
      ),
    );
  }
  return article;
}

/** The key of the "show resolved threads" switch in `ctx.expanded`. */
export function resolvedKey(prKey: string): string {
  return `${prKey}:__resolved`;
}

/** The thread as sections: the conversation, then one block per file. Resolved
 *  threads sit behind a switch; outdated ones carry a chip. `decorate` lets the
 *  caller add to a comment's article (the dock's reply box). */
export function renderThreadSections(
  model: ThreadModel,
  ctx: ReviewCommentCtx,
  o: {
    all: readonly QueuedComment[];
    threads?: readonly ReviewThreadInfo[];
    decorate?(entry: QueuedComment, article: HTMLElement): void;
  },
): HTMLElement[] {
  const L = ctx.language;
  const showResolved = ctx.expanded.has(resolvedKey(ctx.prKey));
  const renderOne = (
    entry: QueuedComment,
    thread?: { id: string; resolved: boolean },
  ): HTMLElement => {
    const replied =
      entry.state === "delivered" &&
      o.all.some((other) => other.state === "own" && other.comment.inReplyTo === entry.comment.id);
    const node = renderReviewComment(entry, ctx, {
      replied,
      ...(thread === undefined ? {} : { thread }),
    });
    o.decorate?.(entry, node);
    return node;
  };
  const renderNode = (node: ThreadNode): HTMLElement => {
    const box = el("div", "reviews-node");
    box.classList.toggle("reviews-node--resolved", node.resolved);
    const top = renderOne(
      node.entry,
      node.threadId === undefined ? undefined : { id: node.threadId, resolved: node.resolved },
    );
    const flags: HTMLElement[] = [];
    if (node.resolved) flags.push(el("span", "mono reviews-chip", MESSAGES.reviewsResolved(L)));
    if (node.outdated) flags.push(el("span", "mono reviews-chip", MESSAGES.reviewsOutdated(L)));
    top.querySelector(".reviews-comment-head")?.append(...flags);
    box.append(top, ...node.replies.map((reply) => renderOne(reply)));
    return box;
  };
  const visible = (nodes: readonly ThreadNode[]): ThreadNode[] =>
    nodes.filter((node) => showResolved || !node.resolved);

  const sections: HTMLElement[] = [];
  const resolvedCount =
    model.conversation.filter((n) => n.resolved).length +
    model.files.reduce((sum, f) => sum + f.threads.filter((n) => n.resolved).length, 0);
  if (resolvedCount > 0) {
    const key = resolvedKey(ctx.prKey);
    const bar = el("div", "reviews-resolved-bar");
    bar.append(
      button(
        "resolved-toggle",
        showResolved ? MESSAGES.reviewsShowLess(L) : MESSAGES.reviewsShowResolved(resolvedCount, L),
        "reviews-link",
        () => ctx.onToggle(key),
      ),
    );
    sections.push(bar);
  }
  const conversation = visible(model.conversation);
  if (conversation.length > 0) {
    const section = el("section", "reviews-section");
    section.append(el("h3", "reviews-section-title", MESSAGES.reviewsConversation(L)));
    section.append(...conversation.map(renderNode));
    sections.push(section);
  }
  for (const file of model.files) {
    const nodes = visible(file.threads);
    if (nodes.length === 0) continue;
    const section = el("section", "reviews-section");
    const title = el("h3", "reviews-section-title mono", file.path);
    title.dir = "ltr";
    section.append(title, ...nodes.map(renderNode));
    sections.push(section);
  }
  return sections;
}
