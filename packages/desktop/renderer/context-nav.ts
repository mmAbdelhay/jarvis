import { action, element, icon, t } from "./context-ui.js";
import { currentView, onViewChange } from "./views.js";
import { openPanel } from "./context-switcher.js";

export type Command = { label: string; run: () => void; hint?: string };
const pages = ["session", "reviews", "tracker", "people", "todos", "office"];
const pinKey = "jarvis.nav.pins.v1";

function pinsAtStartup(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(pinKey) ?? "null");
    if (Array.isArray(saved))
      return [...new Set(saved.filter((k) => pages.includes(k)))].slice(0, 5);
  } catch {
    /* A window without browser storage still has a working menu. */
  }
  return ["session", "reviews", "tracker"];
}

export function wireContextNavigation(commands: () => Command[], office: () => void) {
  const nav = document.querySelector<HTMLElement>(".topbar .nav");
  const end = document.querySelector<HTMLElement>(".topbar .status-group");
  const brand = document.getElementById("scope-home");
  const settings = document.getElementById("nav-settings");
  if (!nav || !end || !brand || !settings) return;
  const tile = (key: string) => document.getElementById(`nav-${key}`);
  const name = (key: string) => tile(key)?.getAttribute("aria-label") ?? key;
  brand.onclick = () => tile("dashboard")?.click();
  const officeTile = action("", office, "nav-btn nav-tile");
  officeTile.id = "nav-office";
  officeTile.setAttribute("aria-label", t("Office", "المكتب"));
  officeTile.title = t("Office", "المكتب");
  const image = document.querySelector("#nav-menu-office svg")?.cloneNode(true) ?? icon("building");
  officeTile.append(image, element("span", "nav-label", officeTile.title));
  const hands = document.getElementById("nav-office-dot");
  if (hands) officeTile.append(hands);
  const more = action("", () => openMore(), "nav-btn nav-tile");
  more.id = "scope-more";
  more.setAttribute("aria-label", t("More", "المزيد"));
  more.title = t("More", "المزيد");
  more.setAttribute("aria-haspopup", "dialog");
  more.append(icon("more"), element("span", "nav-label", more.title));
  nav.insertBefore(officeTile, settings);
  nav.insertBefore(more, settings);
  const pins = pinsAtStartup();
  const reflect = () => {
    const view = currentView();
    brand.classList.toggle("scope-home-on", view === "dashboard");
    officeTile.classList.toggle("nav-btn--on", view === "office");
    more.classList.toggle("nav-btn--on", pages.includes(view) && !pins.includes(view));
    if (view === "office") tile("workspace")?.classList.remove("nav-btn--on");
    for (const key of pages) {
      const page = tile(key);
      if (page) {
        page.hidden = !pins.includes(key);
        page.style.order = String(pins.indexOf(key) + 1);
      }
    }
  };
  reflect();
  onViewChange(reflect);
  function toggle(key: string) {
    const i = pins.indexOf(key);
    if (i < 0) pins.push(key);
    else pins.splice(i, 1);
    try {
      localStorage.setItem(pinKey, JSON.stringify(pins));
    } catch {
      /* Window-only choice. */
    }
    reflect();
  }
  function openMore() {
    const panel = element("div", "scope-menu");
    const dialog = openPanel(more, more.title, panel);
    dialog.classList.add("scope-more-panel");
    const draw = () => {
      panel.replaceChildren();
      for (const group of [false, true]) {
        const keys = group ? pins : pages.filter((key) => !pins.includes(key));
        if (!keys.length) continue;
        panel.append(
          element(
            "div",
            "settings-nav-group",
            group ? t("Pinned to top bar", "مثبتة في الأعلى") : t("In More", "في المزيد"),
          ),
        );
        for (const key of keys) {
          const line = element("div", "scope-inline");
          const link = action(name(key), () => {
            dialog.close();
            tile(key)?.click();
          });
          const mark = tile(key)?.querySelector("svg")?.cloneNode(true);
          if (mark) link.prepend(mark);
          const count = tile(key)?.querySelector<HTMLElement>(".nav-count:not([hidden])");
          if (count?.textContent) link.append(element("small", "", count.textContent));
          const pin = action(
            group ? t("Unpin", "إلغاء التثبيت") : t("Pin", "تثبيت"),
            () => {
              toggle(key);
              draw();
              panel.querySelector<HTMLButtonElement>(`[data-pin="${key}"]`)?.focus();
            },
            "scope-link",
          );
          pin.dataset["pin"] = key;
          pin.title = group
            ? t("Move to More", "نقل إلى المزيد")
            : t("Pin to top bar", "تثبيت في الأعلى");
          pin.setAttribute("aria-label", `${pin.title} · ${name(key)}`);
          pin.prepend(icon("pin"));
          pin.disabled = !group && pins.length >= 5;
          line.append(link, pin);
          panel.append(line);
        }
      }
      if (pins.length >= 5)
        panel.append(
          element(
            "div",
            "scope-note",
            t("Unpin a page to make room.", "ألغِ تثبيت صفحة لإتاحة مساحة."),
          ),
        );
    };
    draw();
  }
  for (const key of pages) {
    const button = tile(key);
    if (!button) continue;
    const move = (e: Event) => {
      if (!pins.includes(key)) return;
      e.preventDefault();
      const item = action(t("Move to More", "نقل إلى المزيد"), () => {
        toggle(key);
        dialog.close();
        more.focus();
      });
      const dialog = openPanel(button, name(key), item);
      dialog.classList.add("scope-move-panel");
    };
    button.addEventListener("contextmenu", move);
    button.addEventListener("keydown", (e) => {
      if (e.shiftKey && e.key === "F10") move(e);
    });
  }
  const search = action("", palette, "scope-search");
  search.id = "scope-search";
  search.title = t("Command palette", "لوحة الأوامر");
  search.setAttribute("aria-label", search.title);
  search.setAttribute("aria-haspopup", "dialog");
  search.append(
    icon("search"),
    element("kbd", "", navigator.platform.includes("Mac") ? "⌘ K" : "Ctrl K"),
  );
  end.prepend(search);
  function palette() {
    if (document.querySelector("dialog[open]")) return;
    const panel = element("div", "scope-menu");
    const input = element("input", "scope-input");
    input.autofocus = true;
    input.type = "search";
    input.placeholder = t(
      "Search pages, sessions, tabs and environments",
      "ابحث عن الصفحات والجلسات والألسنة والبيئات",
    );
    input.setAttribute("aria-label", input.placeholder);
    const results = element("div", "scope-results");
    panel.append(input, results);
    const dialog = openPanel(search, search.title, panel, true);
    dialog.classList.add("scope-palette");
    const items: Command[] = ["workspace", ...pages, "dashboard", "settings"].map((key) => ({
      label: name(key),
      run: () => tile(key)?.click(),
    }));
    items.push(...commands());
    function draw() {
      const words = input.value.toLowerCase().trim().split(/\s+/);
      results.replaceChildren();
      for (const cmd of items) {
        if (!words.every((w) => `${cmd.label} ${cmd.hint ?? ""}`.toLowerCase().includes(w)))
          continue;
        const row = action(cmd.label, () => {
          dialog.close();
          cmd.run();
        });
        if (cmd.hint) row.append(element("small", "", cmd.hint));
        results.append(row);
      }
      if (!results.childElementCount)
        results.append(element("p", "scope-note", t("No matches", "لا توجد نتائج")));
    }
    input.oninput = draw;
    input.onkeydown = (e) => {
      if (e.key === "Enter") results.querySelector("button")?.click();
    };
    draw();
  }
  document.addEventListener("keydown", (e) => {
    if (
      (e.ctrlKey || e.metaKey) &&
      !e.altKey &&
      !e.shiftKey &&
      e.key.toLowerCase() === "k" &&
      !e.defaultPrevented &&
      !(
        e.target instanceof HTMLElement &&
        e.target.closest("input,textarea,[contenteditable=true],.xterm")
      )
    ) {
      e.preventDefault();
      palette();
    }
  });
}
