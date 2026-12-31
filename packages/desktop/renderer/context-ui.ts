import { PRIMARY_LANGUAGE } from "../src/messages.js";

export const t = (en: string, ar: string) => ((PRIMARY_LANGUAGE as string) === "ar" ? ar : en);

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function action(label: string, run: () => void, cls = "scope-row"): HTMLButtonElement {
  const b = element("button", cls, label);
  b.type = "button";
  b.addEventListener("click", run);
  return b;
}

const paths = {
  building: "M4 21V3h11v18M15 9h5v12M2 21h20M8 7h3M8 11h3M8 15h3",
  folder: "M3 5h6l3 3h9v12H3z",
  arrow: "m9 6 6 6-6 6",
  plus: "M12 5v14M5 12h14",
  pin: "M15 3l6 6-3 1-4 5-1 5-9-9 5-1 5-4zM8 16l-5 5",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  more: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  shield: "M12 2 3 6v5q0 7 9 11 9-4 9-11V6zM12 7v5m0 4v.2",
};
export function icon(name: keyof typeof paths) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS(svg.namespaceURI, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", `scope-icon scope-${name}`);
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}

export function envDot(production: boolean): HTMLElement {
  const dot = element("span", "scope-dot");
  dot.setAttribute("aria-hidden", "true");
  if (production) dot.classList.add("scope-live");
  return dot;
}
