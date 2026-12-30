import type { DbGateConnection } from "@jarvis/platform";
import type { JarvisConfig } from "../src/config.js";
import {
  canLink,
  contextList,
  contextPath,
  localConnections,
  type Context,
  type DatabaseLink,
} from "../src/project-context.js";
import { action, element, t } from "./context-ui.js";

type Server = { owner: Context; connection: DbGateConnection };
const title = ({ owner, connection }: Server) =>
  [connection.label || connection.id, owner.project.name, owner.environment.name].join(" · ");

export function environmentDatabases(
  config: JarvisConfig,
  target: Context,
  renderRow: (index: number, connection: DbGateConnection) => HTMLElement,
  create: () => void,
  changed: () => void,
) {
  const group = element("div", "settings-rows scope-connections");
  const env = target.environment;
  const all = config.contexts ? contextList(config.contexts) : [];
  const local = localConnections(config.databases, env.key) ?? [];
  const links = env.databaseLinks ?? [];
  const sourceOf = (server: Server) => server.owner.environment.key;
  const match = (server: Server, link: DatabaseLink) =>
    link.id === server.connection.id && link.source === sourceOf(server);
  const available = all.flatMap((owner) =>
    (localConnections(config.databases, owner.environment.key) ?? [])
      .filter((c) => canLink(target, owner, c.id))
      .map((connection) => ({ owner, connection })),
  );
  const eligible = available.filter(
    (s) => sourceOf(s) !== env.key && !links.some((link) => match(s, link)),
  );
  const add = t("+ Add connection", "+ إضافة اتصال");
  const edit = t("Edit selection", "تعديل الاختيار");

  function store(old?: DatabaseLink, next?: DatabaseLink) {
    const remaining = links.filter((l) => l !== old);
    if (next) remaining.push(next);
    if (remaining.length) env.databaseLinks = remaining;
    else delete env.databaseLinks;
    changed();
  }

  function choose(server?: Server, existing?: DatabaseLink) {
    if (!server && !eligible.length) return create();
    const dialog = element("dialog", "scope-dialog");
    const form = element("form", "scope-form");
    const heading = server ? edit : t("Add connection", "إضافة اتصال");
    dialog.setAttribute("aria-label", heading);
    form.append(element("h2", "", heading), element("div", "scope-note", contextPath(target)));
    const picker = element("select", "scope-input");
    picker.setAttribute("aria-label", t("Existing connection", "اتصال موجود"));
    if (server) form.append(element("strong", "", title(server)));
    else {
      for (const item of eligible) picker.add(new Option(title(item)));
      form.append(
        picker,
        action(
          t("+ Create a new connection", "+ إنشاء اتصال جديد"),
          () => {
            dialog.close();
            create();
          },
          "scope-link",
        ),
      );
    }
    const selected = () => server ?? eligible[picker.selectedIndex];
    const own = server?.owner.environment.key === env.key;
    const field = element(
      "label",
      "scope-field",
      own
        ? t(
            "Additional database names, one per line",
            "أسماء قواعد بيانات إضافية، اسم واحد لكل سطر",
          )
        : t("Database names, one per line", "أسماء قواعد البيانات، اسم واحد لكل سطر"),
    );
    const names = element("textarea", "scope-input");
    names.value = existing?.names.join("\n") ?? "";
    names.rows = 4;
    names.dir = "auto";
    names.autofocus = !!server;
    field.append(names);
    const note = element("p", "scope-note");
    const update = () => {
      const connection = selected()?.connection;
      field.hidden = connection?.engine === "sqlite";
      note.textContent = field.hidden
        ? (connection?.file ?? "SQLite")
        : own && connection?.database
          ? t("Already connected to ", "متصل بالفعل بقاعدة ") + connection.database
          : t(
              "This list controls what appears in DbGate. Server permissions still apply.",
              "تحدد القائمة ما يظهر في DbGate. تسري صلاحيات الخادم.",
            );
    };
    picker.onchange = update;
    update();
    const error = element("div", "scope-error");
    error.setAttribute("role", "alert");
    const controls = element("div", "scope-controls");
    const submit = element("button", "settings-add scope-primary", t("Save", "حفظ"));
    submit.type = "submit";
    controls.append(
      action(t("Cancel", "إلغاء"), () => dialog.close(), "settings-add"),
      submit,
    );
    form.append(field, note, error, controls);
    form.onsubmit = (event) => {
      event.preventDefault();
      const item = selected();
      if (!item) return;
      const sqlite = item.connection.engine === "sqlite";
      const list = sqlite
        ? []
        : [
            ...new Set(
              names.value
                .split(/\r?\n/)
                .map((v) => v.trim())
                .filter((v) => v && (!own || v !== item.connection.database)),
            ),
          ];
      if (!list.length && !sqlite && !own) {
        error.textContent = t(
          "Enter at least one database name.",
          "أدخل اسم قاعدة بيانات واحدة على الأقل.",
        );
        names.focus();
        return;
      }
      dialog.close();
      store(
        existing,
        own && !list.length
          ? undefined
          : { source: sourceOf(item), id: item.connection.id, names: list },
      );
    };
    dialog.append(form);
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }

  const head = element("div", "settings-section-head");
  head.append(
    element("h3", "", t("Databases", "قواعد البيانات")),
    action(add, () => choose(), "settings-add"),
  );
  group.append(head);
  if (!local.length && !links.length)
    group.append(
      element(
        "p",
        "scope-note",
        t(
          "No connections assigned. Adding one switches DbGate to configured connections for this environment.",
          "لا توجد اتصالات محددة. تؤدي إضافة اتصال إلى استخدام الاتصالات المعدة لهذه البيئة في DbGate.",
        ),
      ),
    );
  local.forEach((connection, i) => {
    const server = { owner: target, connection };
    const link = links.find((l) => match(server, l));
    const used = all.filter(
      (c) => c.environment !== env && c.environment.databaseLinks?.some((l) => match(server, l)),
    );
    const row = renderRow(i, connection);
    row.querySelector('label[data-field="project"]')?.remove();
    const details = element("details", "scope-server");
    const caption = element("summary", "");
    const refresh = () => {
      caption.textContent = [
        connection.label || connection.id,
        connection.engine,
        connection.database,
        ...(link?.names ?? []),
      ]
        .filter(Boolean)
        .join(" · ");
    };
    refresh();
    row.addEventListener("change", refresh);
    details.open = !connection.host && !connection.file && !connection.database;
    details.append(caption);
    if (used.length) {
      details.append(
        element(
          "div",
          "scope-note",
          t("Also used by ", "مستخدم أيضًا في ") + used.map(contextPath).join(", "),
        ),
      );
      row.querySelector(".settings-row-remove")?.remove();
    }
    const controls = element("div", "scope-crumbs");
    if (connection.engine !== "sqlite")
      controls.append(
        action(
          link ? edit : t("+ Add database names", "+ إضافة أسماء قواعد بيانات"),
          () => choose(server, link),
          "scope-link",
        ),
      );
    const share = element(
      "label",
      "scope-inline",
      t("Share in this organization", "مشاركة داخل هذه المؤسسة"),
    );
    const check = element("input", "");
    check.type = "checkbox";
    check.checked = !!env.sharedConnections?.includes(connection.id);
    check.disabled = used.some((c) => c.project !== target.project);
    check.onchange = () => {
      const ids = new Set(env.sharedConnections);
      if (check.checked) ids.add(connection.id);
      else ids.delete(connection.id);
      if (ids.size) env.sharedConnections = [...ids];
      else delete env.sharedConnections;
      changed();
    };
    share.prepend(check);
    controls.append(share);
    details.append(row, controls);
    group.append(details);
  });
  for (const link of links) {
    if (link.source === env.key) continue;
    const server = available.find((s) => match(s, link));
    const row = element("div", "scope-server scope-crumbs");
    row.append(
      element("strong", "", server ? title(server) : link.id),
      element("span", "", link.names.join(" · ")),
    );
    if (server) row.append(action(edit, () => choose(server, link), "scope-link"));
    row.append(action(t("Unlink", "إلغاء الربط"), () => store(link), "scope-link"));
    group.append(row);
  }
  if (local.length || links.length)
    group.append(
      element(
        "p",
        "scope-note",
        t(
          "Restart Jarvis to apply changes to an open database client.",
          "أعد تشغيل جارفس لتطبيق تغييرات الاتصالات المفتوحة.",
        ),
      ),
    );
  return group;
}
