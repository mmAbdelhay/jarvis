// Pull-request comment bodies as safe markdown (Reviews, Task 15).
//
// A body is someone else's text. It goes through chat-markup's parser and its
// node-by-node renderer (never innerHTML), links pass `safeHref`, and any HTML
// the body contains stays visible as literal text. GitHub's own conventions
// (hidden comments, <br>, <details>, suggestion fences, tables) are normalised
// first by `reviewBodyText`.
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { renderMarkup } from "./chat-markup.js";

/** A body longer than this many characters collapses. */
export const REVIEW_COLLAPSE_CHARS = 1_200;
/** …or with more lines than this. */
export const REVIEW_COLLAPSE_LINES = 20;
const COMMENT_MAX = 10_000;

function dropHtmlComments(raw: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = raw.indexOf("<!--", at);
    if (open === -1) return out + raw.slice(at);
    out += raw.slice(at, open);
    const close = raw.indexOf("-->", open + 4);
    if (close === -1 || close - open > COMMENT_MAX) return out; // unclosed: runs to the end
    at = close + 3;
  }
}

const TAG_KEPT_TEXT = /<\/?(?:details|summary|sub|sup)(?:\s[^<>]*)?>/gi;
const TAG_BREAK = /<br\s*\/?>/gi;

/** Runs of `|` lines become one fenced block, so a table reads monospace. */
function fenceTables(text: string): string {
  const out: string[] = [];
  let inFence = false;
  let inTable = false;
  for (const line of text.split("\n")) {
    const fence = /^\s*(```|~~~)/.test(line);
    if (fence) {
      if (inTable) {
        out.push("```");
        inTable = false;
      }
      inFence = !inFence;
      out.push(line);
      continue;
    }
    const row = !inFence && line.trimStart().startsWith("|");
    if (row && !inTable) {
      out.push("```");
      inTable = true;
    } else if (!row && inTable) {
      out.push("```");
      inTable = false;
    }
    out.push(row ? line.trim() : line);
  }
  if (inTable) out.push("```");
  return out.join("\n");
}

/** GitHub flavoured text → what chat-markup understands. */
export function reviewBodyText(raw: string): string {
  const text = dropHtmlComments(raw).replace(TAG_BREAK, "\n").replace(TAG_KEPT_TEXT, "");
  return fenceTables(text);
}

/** The visible part of a body: the first of the two limits. */
function clip(text: string): string {
  const lines = text.split("\n");
  const byLines = lines.length > REVIEW_COLLAPSE_LINES;
  const limited = byLines ? lines.slice(0, REVIEW_COLLAPSE_LINES).join("\n") : text;
  return limited.length > REVIEW_COLLAPSE_CHARS ? limited.slice(0, REVIEW_COLLAPSE_CHARS) : limited;
}

export function isLongBody(text: string): boolean {
  return text.length > REVIEW_COLLAPSE_CHARS || text.split("\n").length > REVIEW_COLLAPSE_LINES;
}

function codeBlock(lang: string, code: string, language: "ar" | "en"): HTMLElement {
  const pre = document.createElement("pre");
  pre.className = "chat-pre";
  pre.dir = "ltr";
  pre.textContent = code;
  if (lang !== "suggestion") return pre;
  const box = document.createElement("div");
  box.className = "reviews-suggestion";
  const label = document.createElement("div");
  label.className = "reviews-suggestion-label";
  label.textContent = MESSAGES.reviewsSuggestedChange(language);
  box.append(label, pre);
  return box;
}

/** A bot's comment collapsed shows nothing here: the caller prints its one line. */
export function renderReviewBody(
  raw: string,
  o: {
    onLink(href: string): void;
    expanded: boolean;
    isBot: boolean;
    language?: "ar" | "en";
  },
): { node: DocumentFragment; collapsible: boolean } {
  const language = o.language ?? PRIMARY_LANGUAGE;
  const text = reviewBodyText(raw).trim();
  const collapsible = o.isBot || isLongBody(text);
  if (collapsible && !o.expanded && o.isBot) {
    return { node: document.createDocumentFragment(), collapsible };
  }
  const shown = collapsible && !o.expanded ? clip(text) : text;
  return {
    node: renderMarkup(shown, {
      onLink: o.onLink,
      codeBlock: (lang, code) => codeBlock(lang, code, language),
    }),
    collapsible,
  };
}
