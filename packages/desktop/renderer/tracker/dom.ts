// Small DOM helpers the Tracker screens share. No innerHTML anywhere: every string goes in
// through textContent, because branch names, PR titles and core's messages come from git and
// GitHub.
import { detectLanguage } from "../format.js";

/** Text and direction together, so an Arabic name or message reads RTL. */
export function setText(node: HTMLElement, text: string): void {
  const language = detectLanguage(text);
  node.dir = language === "ar" ? "rtl" : "ltr";
  node.classList.toggle("arabic", language === "ar");
  node.textContent = text;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) setText(node, text);
  return node;
}

/** A branch, SHA, login, repo or environment name: always left to right, whatever surrounds it. */
export function ltr(className: string, text: string): HTMLElement {
  const node = el("bdi", className);
  node.dir = "ltr";
  node.textContent = text;
  return node;
}
