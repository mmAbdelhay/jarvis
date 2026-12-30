import type { Session } from "@jarvis/core";
import { contextPath } from "../src/project-context.js";
import type { RepositoryRequest } from "../src/repository-tools.js";
import { contextFor, contextKey, openPanel } from "./context-switcher.js";
import { action, element, icon, t } from "./context-ui.js";

export function multipleRepositories(key: string) {
  return !!contextFor(key)?.project.additionalRepositories?.length;
}

export const agentTitle = () => t("Start agent", "بدء وكيل");

export async function chooseRepositories(
  project: string,
  target:
    | { kind: "agent"; open: (session: Session) => void }
    | { kind: "changes"; sessionId?: string; open: (id: string) => void }
    | { kind: "terminal" },
) {
  const context = contextFor(project);
  if (!context || project !== contextKey()) return;
  const { kind } = target;
  const title =
    kind === "agent"
      ? agentTitle()
      : kind === "changes"
        ? t("Git changes", "تغييرات Git")
        : t("Open terminal", "فتح الطرفية");
  const base = {
    project,
    ...(target.kind === "changes" && target.sessionId ? { sessionId: target.sessionId } : {}),
  };
  const panel = element("div", "scope-form");
  const header = element("div", "scope-field");
  header.append(element("h2", "", title), element("div", "scope-note", contextPath(context)));
  const status = element("div", "scope-note", t("Checking repositories…", "جارٍ فحص المستودعات…"));
  status.setAttribute("role", "status");
  const controls = element("div", "scope-controls");
  const dialog = openPanel(
    document.getElementById("window-context") ?? document.body,
    title,
    panel,
    true,
  );
  dialog.classList.remove("scope-popup");
  dialog.classList.add("repo-dialog");
  const cancel = action(t("Cancel", "إلغاء"), () => dialog.close(), "settings-add");
  controls.append(cancel);
  panel.append(header, status, controls);
  const active = () => dialog.open && contextKey() === project;
  const error = (message: string) => {
    status.className = "scope-error";
    status.textContent = message;
  };
  const data = await window.jarvis
    .repositoryTools({ ...base, kind: "inspect" })
    .catch(() => undefined);
  if (!active()) return;
  if (!data) return error(t("Could not check repositories.", "تعذر فحص المستودعات."));
  if (!data.ok) return error(data.text);
  if (data.value.kind !== "inspect") return;
  const { repositories, agents, isolate } = data.value;
  status.textContent = "";
  let pending = false;
  dialog.addEventListener(
    "click",
    (event) => {
      if (pending && event.target === dialog) event.stopImmediatePropagation();
    },
    true,
  );
  dialog.oncancel = (event) => {
    if (pending) event.preventDefault();
  };
  const body = element("fieldset", "repo-list");
  status.before(body);
  async function submit(input: RepositoryRequest) {
    if (pending || !active()) return;
    pending = true;
    body.disabled = true;
    controls.querySelectorAll("button").forEach((b) => {
      b.disabled = true;
    });
    status.className = "scope-note";
    status.textContent = t("Opening…", "جارٍ الفتح…");
    try {
      const result = await window.jarvis.repositoryTools(input);
      if (!active()) return;
      if (!result.ok) return error(result.text);
      dialog.close();
      if (result.value.kind === "agent" && target.kind === "agent")
        target.open(result.value.session);
      if (result.value.kind === "changes" && target.kind === "changes")
        target.open(result.value.id);
    } catch {
      error(t("Could not open the selection.", "تعذر فتح الاختيار."));
    } finally {
      pending = false;
      body.disabled = false;
      controls.querySelectorAll("button").forEach((b) => {
        b.disabled = false;
      });
    }
  }
  const agent = element("select", "scope-input");
  const checks = new Map<string, HTMLInputElement>();
  const isolated = element("input", "");
  const selected = () => [...checks].filter(([, input]) => input.checked).map(([id]) => id);
  const launch = action(
    title,
    () =>
      void submit({
        ...base,
        kind: "agent",
        agent: agent.value,
        ids: selected(),
        isolated: isolated.checked,
      }),
    "settings-add scope-primary",
  );
  const help = element("div", "scope-note");
  const update = () => {
    const chosen = agents.find((a) => a.id === agent.value);
    const ids = selected();
    launch.disabled =
      !chosen || ids.length === 0 || (!chosen.subset && ids.length !== repositories.length);
    help.textContent = !chosen
      ? t(
          "Configure a direct Codex or Claude CLI without extra arguments.",
          "اضبط أمر Codex أو Claude مباشرة بدون معاملات إضافية.",
        )
      : !chosen.subset
        ? t(
            "Claude needs all repositories. Use Codex to choose a subset.",
            "يتطلب Claude جميع المستودعات. استخدم Codex لاختيار بعضها.",
          )
        : t(
            "Starts in the first selection. Codex can write to selected folders and may read other files.",
            "يبدأ في أول مجلد مختار. يمكن لـ Codex الكتابة في المجلدات المحددة وقد يقرأ ملفات أخرى.",
          );
  };
  if (kind === "agent") {
    for (const account of agents) agent.add(new Option(account.id, account.id));
    agent.onchange = update;
    const field = element("label", "scope-field", t("Agent", "الوكيل"));
    field.append(agent);
    body.append(field, help);
  }
  const list = element("div", "scope-field");
  for (const repo of repositories) {
    const available = repo.branch !== undefined;
    const row =
      kind === "agent"
        ? element("label", "scope-row repo-option")
        : action("", () => void submit({ ...base, kind, id: repo.id }), "scope-row repo-option");
    if (row instanceof HTMLButtonElement) {
      row.disabled = !available;
      row.append(icon("folder"));
    } else {
      const box = element("input", "");
      box.type = "checkbox";
      box.disabled = !available;
      box.checked = available;
      box.onchange = update;
      checks.set(repo.id, box);
      row.append(box);
    }
    const info = element("span", "repo-info");
    info.title = repo.path;
    info.append(element("strong", "", repo.name), element("small", "scope-note", repo.path));
    row.append(
      info,
      element(
        "span",
        available ? "repo-branch" : "scope-error",
        available ? repo.branch || t("No commits", "بدون حفظ") : t("Unavailable", "غير متاح"),
      ),
    );
    if (kind !== "agent") row.append(icon("arrow"));
    list.append(row);
  }
  body.append(list);
  if (kind === "agent") {
    const label = element(
      "label",
      "scope-inline",
      t("Create a separate worktree in each repository", "إنشاء شجرة عمل منفصلة في كل مستودع"),
    );
    isolated.type = "checkbox";
    isolated.checked = isolate;
    isolated.disabled = isolate;
    label.prepend(isolated);
    body.append(label);
    controls.append(launch);
    update();
  }
  body.querySelector<HTMLElement>("button:enabled,select")?.focus();
}
