// Settings → Phone access → Secrets on phone: what may be kept on the phone, by name. A value
// never reaches this window. Each change is saved at once, on this computer only.
import type {
  SecretFileRow,
  SecretsDesktopView,
  SecretsSignins,
  SetupChoices,
  SetupDesktopView,
  SetupPart,
} from "@jarvis/wire";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { renderPhoneAssistant } from "./phone-assistant.js";
import { renderPhoneBuilder } from "./phone-builder.js";
import { button, check, el, note, toggled, warning } from "./phone-parts-ui.js";

// The same rule as the core's isProductionName, which refuses an unconfirmed one anyway.
const PRODUCTION = /(^|[^a-z])(prod|production|live)([^a-z]|$)/i;

const ui = () => MESSAGES.secretsUi(PRIMARY_LANGUAGE);

type Save = (work: () => Promise<SecretsDesktopView>) => void;

/** A production name is sent only after a second, separate press. */
function agree(after: HTMLElement, name: string, yes: () => void): void {
  after.parentElement?.querySelector(".phone-secret-confirm")?.remove();
  const row = el("div", "phone-secret-row phone-secret-confirm");
  row.append(
    el("span", "settings-note settings-note--warning", ui().production),
    button(ui().confirmProduction(name), yes),
  );
  after.after(row);
}

function adder(placeholder: string, text: string, add: (value: string, row: HTMLElement) => void) {
  const row = el("div", "phone-secret-row");
  const input = document.createElement("input");
  input.type = "text";
  input.dir = "ltr";
  input.placeholder = placeholder;
  input.setAttribute("aria-label", placeholder);
  const press = () => {
    const value = input.value.trim();
    if (value !== "") add(value, row);
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") press();
  });
  row.append(input, button(text, press));
  return row;
}

function projectCard(project: SecretsDesktopView["projects"][number], save: Save): HTMLElement {
  const text = ui();
  const card = el("div", "phone-card");
  card.append(
    el("bdi", "phone-card-name", project.project),
    check(text.projectSwitch, project.on, (on) =>
      save(() => window.jarvis.secretsSetProject(project.project, { on })),
    ),
  );
  if (!project.allowed) card.append(note(text.liveOnly));
  if (!project.on && project.files.every((file) => !file.ticked)) return card;

  const ticked = project.files.filter((file) => file.ticked).map((file) => file.path);
  const tick = (path: string, confirmed = false) =>
    save(() =>
      window.jarvis.secretsSetProject(project.project, {
        files: [...ticked, path],
        ...(confirmed ? { confirmed: [path] } : {}),
      }),
    );
  const row = (file: SecretFileRow) => {
    const line = check(el("bdi", "", file.path), file.ticked, (on, box) => {
      if (!on) {
        save(() =>
          window.jarvis.secretsSetProject(project.project, {
            files: ticked.filter((path) => path !== file.path),
          }),
        );
      } else if (file.production) {
        box.checked = false;
        agree(line, file.path, () => tick(file.path, true));
      } else tick(file.path);
    });
    if (file.production) line.append(el("span", "phone-tag", text.production));
    if (file.problem !== undefined) {
      line.append(el("span", "settings-note settings-note--warning", text.problem[file.problem]));
    }
    return line;
  };
  if (project.files.length === 0) card.append(note(text.noFiles));
  card.append(
    ...project.files.map(row),
    adder(text.filePlaceholder, text.addFile, (path, after) => {
      if (PRODUCTION.test(path)) agree(after, path, () => tick(path, true));
      else tick(path);
    }),
  );
  return card;
}

function signinsCard(view: SecretsDesktopView, save: Save): HTMLElement {
  const text = ui();
  const chosen = view.signins;
  const set = (patch: Partial<SecretsSignins> & { confirmed?: string[] }) =>
    save(() => window.jarvis.secretsSetSignins(patch));
  const card = el("div", "phone-card");
  card.append(el("div", "phone-card-name", text.signins), el("div", "lbl", text.github));
  // A chosen account gh no longer lists can still be unticked.
  const logins = [...new Set([...view.accounts.map((a) => a.login), ...chosen.github])];
  if (logins.length === 0) card.append(note(text.noAccounts));
  for (const login of logins) {
    const line = check(el("bdi", "", login), chosen.github.includes(login), (on) =>
      set({
        github: on ? [...chosen.github, login] : chosen.github.filter((entry) => entry !== login),
      }),
    );
    if (view.accounts.find((a) => a.login === login)?.sendable !== true) {
      line.append(el("span", "settings-note", text.signInOnPhone));
    }
    card.append(line);
  }
  card.append(
    check(text.npm, chosen.npm, (npm) => set({ npm })),
    check(text.composer, chosen.composer, (composer) => set({ composer })),
    el("div", "lbl", text.env),
  );
  for (const name of chosen.env) {
    const line = el("div", "phone-secret-row");
    line.append(
      el("bdi", "", name),
      button(text.remove, () => set({ env: chosen.env.filter((entry) => entry !== name) })),
    );
    card.append(line);
  }
  card.append(
    adder(text.namePlaceholder, text.addName, (name, after) => {
      const env = [...chosen.env, name];
      if (PRODUCTION.test(name)) agree(after, name, () => set({ env, confirmed: [name] }));
      else set({ env });
    }),
    note(text.notes),
  );
  return card;
}

const setupUi = () => MESSAGES.setupUi(PRIMARY_LANGUAGE);

/** Kept across the redraw that follows each tick. */
let shellFilter = "";
let shellScroll = 0;

/** A long list: searched, grouped by whether it can run on the phone, ticked all at once. */
function shellPicker(
  setup: SetupDesktopView,
  set: (patch: Partial<SetupChoices>) => void,
  tagged: (row: HTMLElement, tag: string, extra?: string) => HTMLElement,
): HTMLElement {
  const text = setupUi();
  const all = setup.available.shell;
  const box = el("div", "phone-setup-shell");
  const search = document.createElement("input");
  search.type = "search";
  search.dir = "auto";
  search.value = shellFilter;
  search.placeholder = text.search;
  search.setAttribute("aria-label", text.search);
  const count = el("span", "settings-note", text.ticked(setup.shell.length, all.length));
  const list = el("div", "phone-setup-list");
  list.addEventListener("scroll", () => {
    shellScroll = list.scrollTop;
  });

  const row = (entry: (typeof all)[number]) => {
    const ticked = setup.shell.includes(entry.name);
    const line = check(el("bdi", "", entry.name), ticked, (on) =>
      set({ shell: toggled(setup.shell, entry.name, on) }),
    );
    // What can never run there cannot be ticked; a ticked one can still be unticked.
    const input = line.querySelector("input") as HTMLInputElement;
    input.disabled = !ticked && entry.problem !== undefined && entry.problem !== "mac";
    const why = entry.problem === undefined ? undefined : text.problem[entry.problem];
    return tagged(line, text.kind[entry.kind], why);
  };
  const fill = () => {
    const found = all.filter((entry) =>
      entry.name.toLowerCase().includes(shellFilter.trim().toLowerCase()),
    );
    const groups = [
      [text.works, found.filter((entry) => entry.problem === undefined)],
      [text.worksNot, found.filter((entry) => entry.problem !== undefined)],
    ] as const;
    list.replaceChildren(
      ...groups.flatMap(([title, entries]) =>
        entries.length === 0 ? [] : [el("div", "phone-setup-group", title), ...entries.map(row)],
      ),
      ...(found.length === 0 ? [note(text.noMatch)] : []),
    );
  };
  search.addEventListener("input", () => {
    shellFilter = search.value;
    fill();
  });

  const usable = all.filter((entry) => entry.problem === undefined).map((entry) => entry.name);
  const bar = el("div", "phone-secret-row");
  bar.append(
    button(text.tickAll, () => set({ shell: [...new Set([...setup.shell, ...usable])] })),
    button(text.untickAll, () => set({ shell: [] })),
    count,
  );
  fill();
  box.append(search, bar, list);
  requestAnimationFrame(() => {
    list.scrollTop = shellScroll;
  });
  return box;
}

/** Names only; folded, since it can be long. */
function listed(title: string, lines: [string, string][]): HTMLElement {
  const box = document.createElement("details");
  box.className = "phone-setup-left";
  const head = document.createElement("summary");
  head.textContent = `${title} (${lines.length})`;
  const list = el("ul", "phone-refused");
  for (const [name, why] of lines) {
    const line = el("li", "");
    line.append(el("bdi", "", name), `: ${why}`);
    list.append(line);
  }
  box.append(head, list);
  return box;
}

/** What "Send everything" ticks: each ticked account's whole folder, the shortcuts that work on
 *  the phone, and git. What is ticked already stays. */
export function everything(setup: SetupDesktopView): SetupChoices {
  const { available } = setup;
  const ticked = new Set(
    available.agents
      .filter((agent) => setup.agents.includes(agent.id))
      .map((agent) => `${agent.cli} ${agent.folder}`),
  );
  const usable = available.shell.filter((e) => e.problem === undefined).map((e) => e.name);
  return {
    on: true,
    agents: setup.agents,
    shell: [...new Set([...setup.shell, ...usable])],
    folders: {
      ...setup.folders,
      ...Object.fromEntries(
        available.folders
          .filter((folder) => ticked.has(`${folder.cli} ${folder.folder}`))
          .map((folder) => [folder.id, folder.parts]),
      ),
    },
    git: setup.git || available.git,
  };
}

function hasEverything(setup: SetupDesktopView): boolean {
  const all = everything(setup);
  return (
    all.shell.length === setup.shell.length &&
    all.git === setup.git &&
    Object.entries(all.folders).every(([id, parts]) =>
      parts.every((part) => setup.folders[id]?.includes(part)),
    )
  );
}

function setupCard(setup: SetupDesktopView, save: Save): HTMLElement {
  const text = setupUi();
  const set = (patch: Partial<SetupChoices>) => save(() => window.jarvis.secretsSetTerminal(patch));
  const card = el("div", "phone-card phone-setup");
  card.append(
    el("div", "phone-card-name", text.title),
    note(text.intro),
    check(text.send, setup.on, (on) => set({ on })),
  );
  if (!setup.on) return card;
  const tagged = (row: HTMLElement, tag: string, extra?: string) => {
    row.append(el("span", "phone-tag", tag));
    if (extra !== undefined) {
      row.append(el("span", "settings-note settings-note--warning", extra));
    }
    return row;
  };
  const { available } = setup;

  card.append(el("div", "lbl", text.agents));
  if (available.agents.length === 0) card.append(note(text.noAgents));
  for (const agent of available.agents) {
    const row = check(el("bdi", "", agent.id), setup.agents.includes(agent.id), (on) =>
      set({ agents: toggled(setup.agents, agent.id, on) }),
    );
    row.append(el("bdi", "settings-note", `${agent.command} · ${agent.folder}`));
    card.append(tagged(row, agent.cli));
  }

  if (setup.agents.length > 0) {
    if (hasEverything(setup)) card.append(note(text.everythingOn));
    else {
      const all = button(text.everything, () => set(everything(setup)));
      all.classList.add("primary");
      card.append(all);
    }
    card.append(note(text.everythingNote));
  }

  card.append(el("div", "lbl", text.shell));
  if (available.shell.length === 0) card.append(note(text.noShell));
  else card.append(shellPicker(setup, set, tagged));

  for (const folder of available.folders) {
    const chosen = setup.folders[folder.id] ?? [];
    const head = el("div", "lbl", text.folder(folder.id));
    head.append(" ", el("bdi", "settings-note", folder.folder));
    const parts = el("div", "phone-setup-parts");
    card.append(head, parts);
    for (const part of folder.parts) {
      parts.append(
        check(text.part[part], chosen.includes(part), (on) =>
          set({
            folders: { ...setup.folders, [folder.id]: toggled(chosen, part, on) as SetupPart[] },
          }),
        ),
      );
    }
  }
  if (available.git) card.append(check(text.git, setup.git, (git) => set({ git })));

  if (setup.skipped.length > 0) {
    const lines = setup.skipped.map((e): [string, string] => [e.name, text.why[e.why]]);
    card.append(listed(text.skipped, lines));
  }
  if (setup.hooks.length > 0) {
    const lines = setup.hooks.map((e): [string, string] => [e.name, text.hook[e.why]]);
    card.append(listed(text.hooks, lines));
  }
  return card;
}

function phoneCard(phone: SecretsDesktopView["phones"][number], save: Save): HTMLElement {
  const text = ui();
  const card = el("div", "phone-card");
  const names = (items: typeof phone.waiting) => {
    const list = el("ul", "phone-refused");
    for (const item of items) {
      const line = el("li", "");
      line.append(
        el("bdi", "", item.project === undefined ? item.target : `${item.project}/${item.target}`),
      );
      list.append(line);
    }
    return list;
  };
  if (phone.waiting.length > 0) {
    card.append(
      el("div", "phone-card-name", text.waiting(phone.name)),
      names(phone.waiting),
      phone.removed ? warning(text.removedNote) : note(text.waitingNote),
    );
  }
  if (phone.kept.length > 0) card.append(note(`${phone.name}: ${text.kept}`), names(phone.kept));
  if (phone.removed) {
    card.append(
      button(text.dismiss, () => save(() => window.jarvis.secretsForget(phone.deviceId))),
    );
  }
  return card;
}

function show(host: HTMLElement, view: SecretsDesktopView, failed = false): void {
  const save: Save = (work) => {
    for (const control of host.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
      "button, input",
    )) {
      control.disabled = true;
    }
    void work().then(
      (next) => show(host, next),
      () => show(host, view, true),
    );
  };
  host.replaceChildren(
    setupCard(view.setup, save),
    el("div", "lbl", ui().title),
    note(ui().intro),
    ...(failed ? [warning(ui().saveFailed)] : []),
    ...view.phones.map((phone) => phoneCard(phone, save)),
    signinsCard(view, save),
    ...view.projects.map((project) => projectCard(project, save)),
  );
}

/** The builder's accounts take their whole setup along: parts and guides alone would be half. */
async function withSetup(accounts: readonly string[]): Promise<SecretsDesktopView> {
  const { setup } = await window.jarvis.secretsView();
  const agents = [...new Set([...setup.agents, ...accounts])];
  return window.jarvis.secretsSetTerminal(everything({ ...setup, agents }));
}

/** "Set up a phone" (devices-setup.ts): the Linux a phone works with while this computer is off. */
export async function renderPhoneLinux(host: HTMLElement): Promise<void> {
  const chosen = (accounts: readonly string[]) => {
    void withSetup(accounts).catch(() => {
      host.append(warning(ui().saveFailed));
    });
  };
  // A Jarvis built from source has no recipes: it can still choose what a paired phone installs.
  const view = await window.jarvis.phoneSetupView().catch(() => undefined);
  await (view === undefined || view.catalog.length === 0
    ? renderPhoneBuilder(host, chosen)
    : renderPhoneAssistant(host, view, chosen));
}

export async function renderPhoneSecrets(host: HTMLElement): Promise<void> {
  const choices = el("div", "phone-secrets");
  host.replaceChildren(choices);
  try {
    show(choices, await window.jarvis.secretsView());
  } catch {
    choices.replaceChildren(warning(ui().loadFailed));
  }
}
