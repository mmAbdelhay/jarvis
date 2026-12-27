// Small pieces the cards of Settings → Phone access are made of.
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export const note = (text: string) => el("div", "settings-note", text);
export const warning = (text: string) => {
  const node = el("div", "settings-note settings-note--warning", text);
  node.setAttribute("role", "alert");
  return node;
};

export function button(text: string, press: () => void): HTMLButtonElement {
  const node = el("button", "phone-level", text);
  node.type = "button";
  node.addEventListener("click", press);
  return node;
}

export function check(
  text: string | HTMLElement,
  checked: boolean,
  change: (checked: boolean, box: HTMLInputElement) => void,
): HTMLLabelElement {
  const row = el("label", "phone-secret-row");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = checked;
  box.addEventListener("change", () => change(box.checked, box));
  row.append(box, typeof text === "string" ? el("span", "", text) : text);
  return row;
}

export const toggled = (list: readonly string[], value: string, on: boolean) =>
  on ? [...list, value] : list.filter((entry) => entry !== value);
