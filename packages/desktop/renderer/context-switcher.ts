import type { JarvisConfig } from "../src/config.js";
import { PERSONAL_PROJECT } from "../src/personal.js";
import {
  contextList,
  contextPath,
  projectContexts,
  safeEnvironment,
  type Context,
  type ProjectContexts,
} from "../src/project-context.js";
import { action, element, envDot, icon, t } from "./context-ui.js";
import { setHostedOverlay } from "./views.js";

let tree: ProjectContexts = { version: 1, organizations: [] };
let byKey = new Map<string, Context>();
let active = "";
export function contextFor(key: string) {
  return byKey.get(key);
}
export function confirmContext(key: string) {
  const c = contextFor(key);
  return (
    key === active ||
    !c?.environment.production ||
    window.confirm(`${t("Open Production?", "فتح بيئة الإنتاج؟")}\n${contextPath(c)}`)
  );
}
export function scopedWindow() {
  return document.getElementById("window-context") !== null;
}
export function contextKey() {
  return scopedWindow() ? active : "";
}
export function setContextConfig(config: Pick<JarvisConfig, "projects" | "contexts">) {
  if (!config.projects || !scopedWindow()) return;
  tree = projectContexts(config);
  byKey = new Map(contextList(tree).map((c) => [c.environment.key, c]));
  if (active) publishContext(active);
}
function last(key: string): string | undefined {
  try {
    return localStorage.getItem(`jarvis.scope.v1.${key}`) ?? undefined;
  } catch {
    return undefined;
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(`jarvis.scope.v1.${key}`, value);
  } catch {
    /* storage is optional */
  }
}
export function startupContext(keys: string[]): string {
  const saved = last("active");
  if (saved === PERSONAL_PROJECT) return saved;
  const target = saved && keys.includes(saved) ? contextFor(saved) : undefined;
  const safe = target && safeEnvironment(target.project, saved);
  if (safe && keys.includes(safe.key)) return safe.key;
  return keys.find((key) => contextFor(key)?.environment.production === false) ?? PERSONAL_PROJECT;
}
export function publishContext(key: string) {
  const trigger = document.getElementById("window-context");
  if (!trigger || !key) return;
  const changed = key !== active;
  active = key;
  const c = contextFor(key);
  const personal = t("Personal browser", "المتصفح الشخصي");
  const name = c
    ? contextPath(c) +
      (c.environment.production && !/^production$/i.test(c.environment.name)
        ? ` · ${t("Production", "الإنتاج")}`
        : "")
    : key === PERSONAL_PROJECT
      ? personal
      : key;
  trigger.title = name;
  trigger.setAttribute("aria-label", name);
  trigger.classList.toggle("scope-production", !!c?.environment.production);
  trigger.replaceChildren();
  if (c) {
    const { organization, project, environment } = c;
    const org = element("bdi", "scope-org", organization.name);
    if (
      tree.organizations.some(
        (o) => o !== organization && o.projects.some((p) => p.name === project.name),
      )
    )
      org.classList.add("scope-required");
    trigger.append(
      org,
      element("bdi", "scope-project", project.name),
      envDot(environment.production),
      element("bdi", "scope-env", environment.name),
    );
    if (environment.production) {
      trigger.append(icon("shield"));
      if (!/^production$/i.test(environment.name))
        trigger.append(element("span", "", t("Production", "الإنتاج")));
    } else {
      remember(`project.${project.environments[0]?.key}`, key);
      remember("active", key);
    }
  } else {
    if (key === PERSONAL_PROJECT) remember("active", key);
    trigger.append(element("bdi", "scope-project", name));
  }
  trigger.append(icon("arrow"));
  if (changed) window.dispatchEvent(new CustomEvent("jarvis:context", { detail: key }));
}

export function openPanel(
  anchor: HTMLElement,
  label: string,
  content: HTMLElement,
  center = false,
) {
  const dialog = element("dialog", "scope-dialog scope-popup");
  dialog.setAttribute("aria-label", label);
  dialog.append(content);
  const rect = anchor.getBoundingClientRect();
  const overlay = `context-${anchor.id}`;
  setHostedOverlay(overlay, true);
  dialog.addEventListener(
    "close",
    () => {
      setHostedOverlay(overlay, false);
      dialog.remove();
    },
    { once: true },
  );
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLSelectElement || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
    const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    e.preventDefault();
    const next = e.key === "ArrowDown" ? i + 1 : i <= 0 ? buttons.length - 1 : i - 1;
    buttons[next % buttons.length]?.focus();
  });
  document.body.append(dialog);
  dialog.showModal();
  if (!center) {
    dialog.style.margin = "0";
    dialog.style.top = `${rect.bottom + 6}px`;
    const x = document.documentElement.dir === "rtl" ? rect.right - dialog.offsetWidth : rect.left;
    dialog.style.left = `${Math.max(8, Math.min(x, innerWidth - dialog.offsetWidth - 8))}px`;
  }
  return dialog;
}

export function wireContextPicker(select: HTMLSelectElement, choose: (key: string) => void) {
  const trigger = document.getElementById("window-context");
  if (!trigger) return;
  trigger.onclick = () => {
    const panel = element("div", "scope-menu");
    const input = element("input", "scope-input");
    input.type = "search";
    input.autofocus = true;
    input.placeholder = t("Find a project or environment", "ابحث عن مشروع أو بيئة");
    input.setAttribute("aria-label", input.placeholder);
    const results = element("div", "scope-results");
    const manage = action(
      t("Manage organizations and projects", "إدارة المؤسسات والمشاريع"),
      () => {
        dialog.close();
        document.getElementById("nav-settings")?.click();
        document.getElementById("settings-context-link")?.click();
      },
      "scope-row scope-add",
    );
    panel.append(input, results, manage);
    const dialog = openPanel(trigger, input.placeholder, panel);
    const opened = new Set([contextFor(select.value)?.project]);
    function pick(key: string) {
      dialog.close();
      choose(key);
    }
    function draw() {
      const words = input.value.toLowerCase().trim().split(/\s+/);
      const match = (s: string) => words.every((w) => s.toLowerCase().includes(w));
      results.replaceChildren();
      const keys = new Set([...select.options].map((o) => o.value));
      for (const org of tree.organizations) {
        const block = element("div", "scope-group");
        for (const p of org.projects) {
          const list = p.environments.filter(
            (e) => keys.has(e.key) && match([org.name, p.name, e.name].join(" ")),
          );
          if (!list.length) continue;
          const line = element("div", "scope-inline");
          const open = opened.has(p) || input.value.trim() !== "";
          const toggle = action(
            "",
            () => {
              if (open) opened.delete(p);
              else opened.add(p);
              input.value = "";
              draw();
              input.focus();
            },
            "scope-toggle",
          );
          toggle.setAttribute("aria-label", p.name);
          toggle.setAttribute("aria-expanded", String(open));
          toggle.append(icon("arrow"));
          const project = action(p.name, () => {
            const target = safeEnvironment(p, last(`project.${p.environments[0]?.key}`));
            if (target && keys.has(target.key)) pick(target.key);
            else {
              opened.add(p);
              draw();
            }
          });
          project.prepend(icon("folder"));
          line.append(toggle, project);
          block.append(line);
          if (!open) continue;
          for (const e of list) {
            const item = action(e.name, () => pick(e.key), "scope-row scope-choice");
            item.prepend(envDot(e.production));
            if (e.production) {
              item.append(icon("shield"));
              if (e.name.toLowerCase() !== t("Production", "الإنتاج").toLowerCase())
                item.append(element("small", "scope-warning", t("Production", "الإنتاج")));
            }
            if (e.key === select.value) item.setAttribute("aria-current", "true");
            block.append(item);
          }
        }
        if (block.childElementCount) {
          block.prepend(element("div", "settings-nav-group", org.name));
          results.append(block);
        }
      }
      for (const option of select.options) {
        if (!byKey.has(option.value) && match(option.textContent ?? ""))
          results.append(action(option.text, () => pick(option.value)));
      }
      if (!results.childElementCount)
        results.append(element("p", "scope-note", t("No matches", "لا توجد نتائج")));
    }
    input.oninput = draw;
    input.onkeydown = (e) => {
      if (e.key === "Enter") {
        const choices = results.querySelectorAll<HTMLButtonElement>(".scope-choice");
        if (choices.length === 1) choices[0]?.click();
        else results.querySelector<HTMLButtonElement>(".scope-row")?.focus();
      }
    };
    draw();
  };
}
