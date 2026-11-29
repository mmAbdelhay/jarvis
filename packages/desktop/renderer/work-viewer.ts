// B3 Task 4 (R-B3-4): a view-only share. The viewer shows what a contact
// shares as plain text (textContent only; the daemon already stripped escapes
// and control characters) and offers only Stop: there is no way to type into
// it. The banner is the owner's side: "Sharing <title> with @login".
import type { WorkShare, WorkViewingText } from "../src/core/collab-work.js";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function stopButton(label: string, onClick: () => void): HTMLButtonElement {
  const b = el("button", "settings-add", label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

export function renderWorkViewer(
  viewing: WorkViewingText,
  onStop: (id: string) => void,
): HTMLElement {
  const box = el("section", "work-viewer");
  const head = el("div", "work-viewer-head");
  head.append(
    el("span", "work-viewer-title", `@${viewing.login} is sharing ${viewing.title} (view only)`),
  );
  if (viewing.state === "live") {
    head.append(stopButton("Stop viewing", () => onStop(viewing.id)));
  } else {
    head.append(el("span", "settings-note", "Sharing stopped"));
  }
  const text = el("pre", "work-viewer-text", viewing.text);
  box.append(head, text);
  return box;
}

export function renderShareBanner(
  shares: readonly WorkShare[],
  onStop: (id: string) => void,
): HTMLElement | undefined {
  if (shares.length === 0) return undefined;
  const banner = el("div", "work-share-banner");
  for (const share of shares) {
    const row = el("div", "work-share-row");
    row.append(
      el("span", undefined, `Sharing ${share.title} with @${share.login}`),
      stopButton("Stop sharing", () => onStop(share.id)),
    );
    banner.append(row);
  }
  return banner;
}
