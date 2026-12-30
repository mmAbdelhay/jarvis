import type { JarvisConfig } from "../src/config.js";
import {
  type Context,
  type Repository,
  projectRepositories,
  validRepositoryPath,
  repositoryPathKey,
  type Organization,
  type ContextProject,
  type Environment,
  contextList,
  projectContexts,
  sameName,
  newContextKey,
} from "../src/project-context.js";
import { action, element, envDot, icon, t } from "./context-ui.js";

type Selection = { org: string; project?: string; env?: string };
type Options = {
  config: Pick<JarvisConfig, "projects" | "contexts">;
  browse: (input: HTMLInputElement) => HTMLElement;
  changed: () => void;
  projectRow: (project: ContextProject) => HTMLElement;
  connections: (target: Context) => HTMLElement;
};
const projectKey = (p: ContextProject) => p.environments[0]?.key;
const createOrg = () => t("Add organization", "إضافة مؤسسة");
const createProject = () => t("Add project", "إضافة مشروع");
const createEnv = () => t("Add environment", "إضافة بيئة");
const prod = () => t("Production", "الإنتاج");

function inputField(title: string, initial = "") {
  const label = element("label", "scope-field", title);
  const input = element("input", "scope-input");
  input.value = initial;
  input.required = true;
  input.dir = "auto";
  label.append(input);
  return { label, input };
}

function editRepository(options: Options, project: ContextProject, repo?: Repository) {
  const title = repo ? t("Edit repository", "تعديل المستودع") : t("Add repository", "إضافة مستودع");
  const dialog = element("dialog", "scope-dialog");
  dialog.setAttribute("aria-label", title);
  const form = element("form", "scope-form");
  const name = inputField(t("Name", "الاسم"), repo?.name);
  const folder = inputField(t("Repository folder", "مجلد المستودع"), repo?.path);
  const row = element("div", "scope-inline");
  folder.input.placeholder = "~/projects/…";
  row.append(folder.input, options.browse(folder.input));
  folder.label.append(row);
  const error = element("div", "scope-error");
  error.setAttribute("role", "alert");
  const controls = element("div", "scope-controls");
  const submit = element("button", "settings-add scope-primary", repo ? t("Save", "حفظ") : title);
  submit.type = "submit";
  controls.append(
    action(t("Cancel", "إلغاء"), () => dialog.close(), "settings-add"),
    submit,
  );
  form.append(
    element("h2", "", title),
    element(
      "div",
      "scope-note",
      `${project.name} · ${t("Shared by all environments", "مشترك بين جميع البيئات")}`,
    ),
    name.label,
    folder.label,
    error,
    controls,
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    const value = name.input.value.trim();
    const path = folder.input.value.trim();
    const others = projectRepositories(
      options.config.projects[projectKey(project) ?? ""] ?? "",
      project,
    ).filter((r) => r !== repo);
    if (!value || sameName(others, value)) {
      error.textContent = t("Choose a unique repository name.", "اختر اسماً فريداً للمستودع.");
      name.input.focus();
      return;
    }
    if (
      !validRepositoryPath(path) ||
      others.some((r) => repositoryPathKey(r.path) === repositoryPathKey(path))
    ) {
      error.textContent = t(
        "Use a different folder with a full path or ~/…",
        "استخدم مجلداً آخر بمسار كامل أو ~/…",
      );
      folder.input.focus();
      return;
    }
    if (repo) Object.assign(repo, { name: value, path });
    else {
      project.additionalRepositories ??= [];
      project.additionalRepositories.push({ id: crypto.randomUUID(), name: value, path });
    }
    dialog.close();
    options.changed();
  };
  dialog.append(form);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  name.input.select();
}

function repositories(options: Options, project: ContextProject) {
  const list = element("div", "scope-field");
  for (const repo of project.additionalRepositories ?? []) {
    const row = element("div", "scope-inline");
    const edit = action(repo.name, () => editRepository(options, project, repo));
    edit.prepend(icon("folder"));
    edit.append(element("small", "scope-note", repo.path));
    const remove = action(
      t("Unlink", "فصل"),
      () => {
        project.additionalRepositories =
          project.additionalRepositories?.filter((r) => r !== repo) ?? [];
        if (!project.additionalRepositories.length) delete project.additionalRepositories;
        options.changed();
      },
      "scope-link scope-danger",
    );
    remove.title = t(
      "Remove from this project. Files stay on disk.",
      "إزالة من المشروع مع إبقاء الملفات على القرص.",
    );
    row.append(edit, remove);
    list.append(row);
  }
  list.append(addRow(t("Add repository", "إضافة مستودع"), () => editRepository(options, project)));
  return list;
}

function editDialog(
  options: Options,
  org?: Organization,
  project?: ContextProject,
  rename?: { name: string },
  siblings?: { name: string }[],
) {
  const config = options.config;
  const tree = config.contexts;
  if (!tree) return;
  const dialog = element("dialog", "scope-dialog");
  const form = element("form", "scope-form");
  const title = rename
    ? project
      ? t("Edit environment", "تعديل البيئة")
      : t("Rename", "تغيير الاسم")
    : project
      ? createEnv()
      : org
        ? createProject()
        : createOrg();
  form.append(element("h2", "", title));
  dialog.setAttribute("aria-label", title);
  if (org)
    form.append(
      element("div", "scope-note", [org.name, project?.name].filter(Boolean).join(" / ")),
    );
  const name = inputField(t("Name", "الاسم"), rename?.name);
  name.input.autofocus = true;
  form.append(name.label);
  const path = inputField(t("Repository folder", "مجلد المستودع"));
  if (!rename && org && !project) {
    const row = element("div", "scope-inline");
    path.input.placeholder = "~/projects/…";
    row.append(path.input, options.browse(path.input));
    path.label.append(row);
    form.append(
      path.label,
      element(
        "div",
        "scope-note",
        t("Starts with one Default environment.", "يبدأ ببيئة افتراضية واحدة."),
      ),
    );
  }
  const production = element("input", "");
  if (project && (!rename || "production" in rename)) {
    production.checked = !!(rename && "production" in rename && rename.production);
    production.type = "checkbox";
    const label = element("label", "scope-inline", t("Production environment", "بيئة إنتاج"));
    label.prepend(production);
    name.input.addEventListener("input", () => {
      if (/^(prod|production|live|الإنتاج)$/i.test(name.input.value.trim()))
        production.checked = true;
    });
    form.append(label);
    if (!rename)
      form.append(
        element(
          "div",
          "scope-note",
          t(
            "Shares project repositories. Starts with separate tabs and no connections.",
            "مستودعات المشروع مشتركة. تبدأ البيئة بألسنة مستقلة وبدون اتصالات.",
          ),
        ),
      );
  }
  const error = element("div", "scope-error");
  error.setAttribute("role", "alert");
  const controls = element("div", "scope-controls");
  const submit = element("button", "settings-add scope-primary", rename ? t("Save", "حفظ") : title);
  submit.type = "submit";
  controls.append(
    action(t("Cancel", "إلغاء"), () => dialog.close(), "settings-add"),
    submit,
  );
  form.append(error, controls);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = name.input.value.trim();
    const peers = siblings ?? project?.environments ?? org?.projects ?? tree.organizations;
    if (
      !value ||
      sameName(
        peers.filter((p) => p !== rename),
        value,
      )
    ) {
      error.textContent = t(
        "Choose a unique name at this level.",
        "اختر اسماً فريداً في هذا المستوى.",
      );
      name.input.focus();
      return;
    }
    if (rename) {
      if ("production" in rename) {
        if (
          rename.production &&
          !production.checked &&
          !window.confirm(
            t("Remove Production safeguards from this environment?", "إلغاء حماية بيئة الإنتاج؟"),
          )
        )
          return;
        rename.production = production.checked;
      }
      rename.name = value;
    } else if (!org) {
      const id = crypto.randomUUID();
      tree.organizations.push({ id, name: value, projects: [] });
      selectTarget({ org: id });
    } else if (!project) {
      const folder = path.input.value.trim();
      if (!folder) {
        path.input.focus();
        return;
      }
      const key = newContextKey(config.projects, value);
      config.projects = { ...config.projects, [key]: folder };
      org.projects.push({
        name: value,
        environments: [{ key, name: "Default", production: false }],
      });
      selectTarget({ org: org.id, project: key });
    } else {
      const base = projectKey(project);
      if (!base || !config.projects[base]) return;
      const key = newContextKey(
        config.projects,
        `${project.name} @ ${value}-${crypto.randomUUID().slice(0, 8)}`,
      );
      config.projects = { ...config.projects, [key]: config.projects[base] };
      project.environments.push({ name: value, key, production: production.checked });
      selectTarget({ org: org.id, project: base, env: key });
    }
    dialog.close();
    options.changed();
  });
  dialog.append(form);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
  name.input.select();
}

let selected: Selection | undefined;
const expanded = new Set<string>();
function selectTarget(target: Selection) {
  selected = target;
  expanded.add(`org:${target.org}`);
  if (target.project) expanded.add(`project:${target.project}`);
  document.getElementById("settings-context-link")?.click();
}

export function openEnvironmentSettings(target: Context) {
  selectTarget({
    org: target.organization.id,
    project: projectKey(target.project),
    env: target.environment.key,
  });
}

export function prepareContextSettings(config: Pick<JarvisConfig, "projects" | "contexts">): void {
  if (!document.getElementById("settings-context-tree")) return;
  config.contexts = projectContexts(config);
  const key = (document.getElementById("workspace-project") as HTMLSelectElement | null)?.value;
  const active = contextList(config.contexts).find((item) => item.environment.key === key);
  selected = active
    ? { org: active.organization.id, project: projectKey(active.project), env: key }
    : undefined;
  expanded.clear();
  if (selected) {
    expanded.add(`org:${selected.org}`);
    expanded.add(`project:${selected.project}`);
  }
}

function addRow(label: string, fn: () => void, parent?: string) {
  const b = action(label, fn, "scope-row scope-add");
  b.prepend(icon("plus"));
  b.setAttribute("aria-haspopup", "dialog");
  if (parent) b.title = parent;
  return b;
}

export function renderContextSettings(options: Options): boolean {
  const tree = options.config.contexts;
  const nav = document.getElementById("settings-context-tree");
  const content = document.getElementById("settings-projects");
  const add = document.getElementById("settings-project-add");
  const title = document.getElementById("settings-context-title");
  if (!nav || !tree || !content || !add || !title) return false;
  const org = tree.organizations.find((o) => o.id === selected?.org) ?? tree.organizations[0];
  const project = org?.projects.find((p) => projectKey(p) === selected?.project);
  const environment = project?.environments.find((e) => e.key === selected?.env);
  if (org && !selected) expanded.add(`org:${org.id}`);
  const visit = (o: Organization, p?: ContextProject, e?: Environment) => {
    selectTarget({ org: o.id, project: p && projectKey(p), env: e?.key });
    renderContextSettings(options);
    nav.querySelector<HTMLElement>('[aria-current="location"]')?.focus({ preventScroll: true });
  };
  const node = (
    name: string,
    on: boolean,
    run: () => void,
    type: "building" | "folder" | Environment,
  ) => {
    const b = action("", run);
    const label = element("bdi", "scope-name", name);
    b.append(typeof type === "string" ? icon(type) : envDot(type.production), label);
    if (typeof type !== "string" && type.production) {
      b.append(icon("shield"));
      b.title = prod();
    }
    if (on) b.setAttribute("aria-current", "location");
    return b;
  };
  const branch = (id: string, row: HTMLElement, items: HTMLElement[]) => {
    const group = element("div", "scope-branch");
    const line = element("div", "scope-inline");
    const children = element("div", "scope-children");
    children.append(...items);
    const toggle = action(
      "",
      () => {
        if (expanded.has(id)) expanded.delete(id);
        else expanded.add(id);
        sync();
      },
      "scope-toggle",
    );
    toggle.append(icon("arrow"));
    const sync = () => {
      children.hidden = !expanded.has(id);
      toggle.setAttribute("aria-expanded", String(!children.hidden));
      toggle.setAttribute(
        "aria-label",
        (children.hidden ? t("Expand ", "توسيع ") : t("Collapse ", "طي ")) + row.textContent,
      );
    };
    sync();
    line.append(toggle, row);
    group.append(line, children);
    return group;
  };
  nav.replaceChildren(element("div", "settings-nav-group", t("Organizations", "المؤسسات")));
  for (const o of tree.organizations) {
    const items: HTMLElement[] = o.projects.map((p) => {
      const children = p.environments.map((e) =>
        node(e.name, environment === e, () => visit(o, p, e), e),
      );
      children.push(addRow(createEnv(), () => editDialog(options, o, p), `${o.name} / ${p.name}`));
      return branch(
        `project:${projectKey(p)}`,
        node(p.name, project === p && !environment, () => visit(o, p), "folder"),
        children,
      );
    });
    items.push(addRow(createProject(), () => editDialog(options, o), o.name));
    nav.append(
      branch(
        `org:${o.id}`,
        node(o.name, o === org && !project, () => visit(o), "building"),
        items,
      ),
    );
  }
  nav.append(addRow(createOrg(), () => editDialog(options)));
  content.replaceChildren();
  const subject = environment ?? project ?? org;
  title.textContent = subject?.name ?? t("Organizations", "المؤسسات");
  add.hidden = !!environment;
  add.textContent = `+ ${project ? createEnv() : org ? createProject() : createOrg()}`;
  add.onclick = () => editDialog(options, org, project);
  if (!org || !subject) {
    content.append(
      element(
        "p",
        "scope-note",
        t("Add an organization to start grouping projects.", "أضف مؤسسة لتنظيم المشاريع."),
      ),
    );
    return true;
  }
  const bar = element("div", "scope-crumbs");
  if (project)
    bar.append(
      action(org.name, () => visit(org), "scope-link"),
      icon("arrow"),
    );
  if (environment && project)
    bar.append(
      action(project.name, () => visit(org, project), "scope-link"),
      icon("arrow"),
    );
  bar.append(
    element(
      "span",
      "",
      environment
        ? t("Environment", "البيئة")
        : project
          ? t("Project", "المشروع")
          : t("Organization", "المؤسسة"),
    ),
  );
  const rename = action(
    environment ? t("Edit environment", "تعديل البيئة") : t("Rename", "تغيير الاسم"),
    () =>
      editDialog(
        options,
        environment ? org : undefined,
        environment ? project : undefined,
        subject,
        environment ? project?.environments : project ? org.projects : tree.organizations,
      ),
    "scope-link",
  );
  bar.append(rename);
  content.append(bar);
  if (environment && project) {
    const active = (document.getElementById("workspace-project") as HTMLSelectElement | null)
      ?.value;
    const status = element(
      "div",
      "scope-note",
      active === environment.key
        ? t("Active workspace", "مساحة العمل الحالية")
        : t(
            "Editing settings only. Your workspace stays open.",
            "تعديل الإعدادات فقط. تبقى مساحة عملك مفتوحة.",
          ),
    );
    if (environment.production) status.prepend(element("strong", "scope-warning", `${prod()} · `));
    if (active !== environment.key) {
      const link = action(
        t("Open workspace", "فتح مساحة العمل"),
        () => {
          window.dispatchEvent(
            new CustomEvent("jarvis:open-workspace", { detail: environment.key }),
          );
        },
        "scope-link",
      );
      status.append(" ", link);
    }
    content.append(status, options.connections({ organization: org, project, environment }));
  } else if (project) {
    const picker = element("select", "scope-input");
    for (const o of tree.organizations) picker.add(new Option(o.name, o.id, false, o === org));
    picker.setAttribute("aria-label", t("Organization", "المؤسسة"));
    picker.addEventListener("change", () => {
      const next = tree.organizations.find((o) => o.id === picker.value);
      if (!next || next === org) return;
      if (sameName(next.projects, project.name)) {
        picker.value = org.id;
        picker.setCustomValidity(
          t(
            "That organization already has a project with this name.",
            "يوجد مشروع بهذا الاسم في المؤسسة.",
          ),
        );
        picker.reportValidity();
        return;
      }
      org.projects = org.projects.filter((p) => p !== project);
      next.projects.push(project);
      selectTarget({ org: next.id, project: projectKey(project) });
      options.changed();
    });
    const parent = element("label", "scope-field", t("Organization", "المؤسسة"));
    parent.append(picker);
    content.append(
      parent,
      element("h3", "", t("Repositories", "المستودعات")),
      element(
        "div",
        "scope-note",
        t(
          "The primary folder and linked repositories are shared by all environments.",
          "تتشارك جميع البيئات المجلد الأساسي والمستودعات المرتبطة.",
        ),
      ),
      options.projectRow(project),
      repositories(options, project),
      element("h3", "", t("Environments", "البيئات")),
    );
    for (const e of project.environments)
      content.append(node(e.name, environment === e, () => visit(org, project, e), e));
  } else {
    content.append(element("h3", "", t("Projects", "المشاريع")));
    for (const p of org.projects)
      content.append(node(p.name, false, () => visit(org, p), "folder"));
  }
  return true;
}
