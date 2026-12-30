// "Move work" at the laptop: the button in the Workspace and the list in Settings → Work from your
// phone. The two machines cannot reach each other, so a press here is noted and the phone app
// carries it when it is open; this says where each project is and what is still waiting.
import type { WorkKept, WorkOverview, WorkPreview, WorkSide } from "@jarvis/wire";
import type { ProjectAccessEntry } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { createModal, type Modal } from "./collab-modal.js";
import { latestRemoteStatus, onRemoteStatusChange } from "./remote-status.js";
import { machineTag, noteOverview, phone, phoneHolds } from "./where.js";

type Row = WorkOverview["projects"][number];

const RECENT_MS = 3 * 24 * 3_600_000;
const MAX_RECENT = 5;
const SHOWN_FILES = 12;
const SHOWN_CHATS = 10;
const ui = () => MESSAGES.moveWorkUi(PRIMARY_LANGUAGE);

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const note = (text: string): HTMLElement => el("div", "settings-note", text);
const warning = (text: string): HTMLElement => {
  const node = el("div", "settings-note settings-note--warning", text);
  node.setAttribute("role", "alert");
  return node;
};
function button(text: string, onClick: () => void, primary = false): HTMLButtonElement {
  const node = el(
    "button",
    primary ? "phone-level phone-level--primary" : "phone-level",
    text,
  ) as HTMLButtonElement;
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}
const when = (at: number): string => new Date(at).toLocaleString(PRIMARY_LANGUAGE);

type Found = { rows: Row[]; levels: Map<string, ProjectAccessEntry["phone"]> };

async function read(): Promise<Found> {
  const [overview, access] = await Promise.all([
    window.jarvis.moveOverview(),
    window.jarvis.listProjectAccess(),
  ]);
  if (!overview.ok) throw new Error(overview.reason);
  noteOverview(overview);
  return {
    rows: overview.projects,
    levels: new Map(access.map((entry) => [entry.project, entry.phone])),
  };
}

const mayGo = (level: string | undefined, to: WorkSide): boolean =>
  to === "phone" ? level !== "live" && level !== undefined : level === "edit" || level === "full";

/** One project: where it is, what waits, and the buttons. `again` draws everything anew. */
function card(row: Row, level: string | undefined, again: (failure?: string) => void): HTMLElement {
  const text = ui();
  const { project, place, ask, kept } = row;
  const node = el("div", "phone-card");
  const head = el("div", "phone-card-head");
  head.append(el("bdi", "phone-card-name", project));
  const away = place?.here === false;
  if (phone() !== undefined) head.append(machineTag(away ? "phone" : "laptop"));
  node.append(head);
  if (level === "live" || level === undefined) {
    node.append(note(text.live));
    return node;
  }
  if (place !== null) {
    const where = place.here ? text.here : text.there(place.device);
    node.append(note(`${where} ${text.since(when(place.at))}.`));
  }

  const act = (work: () => Promise<{ ok: boolean; text?: string }>): void => {
    for (const control of node.querySelectorAll<HTMLButtonElement>("button")) {
      control.disabled = true;
    }
    work()
      .then((answer) => again(answer.ok ? undefined : answer.text))
      .catch(() => again(text.failed));
  };
  const cancel = (label: string) =>
    button(label, () => act(() => window.jarvis.moveCancelAsk(project)));
  const actions = el("div", "phone-work-actions");

  if (ask?.state === "waiting" || ask?.state === "moving") {
    node.append(note(ask.state === "moving" ? text.moving : text.waiting));
    actions.append(cancel(text.cancel));
  } else if (ask?.state === "both") {
    const { to } = ask;
    const again = { project, to, beside: true, ...(ask.chats ? { chats: ask.chats } : {}) };
    node.append(warning(text.both(ask.text ?? "", to)));
    actions.append(
      button(text.keepBoth(ask.text ?? ""), () => act(() => window.jarvis.moveAsk([again])), true),
      cancel(text.notNow),
    );
  } else {
    if (ask?.state === "failed") node.append(warning(ask.text || text.failed));
    const details = el("div", "move-work-details");
    if (!away) {
      actions.append(
        button(
          text.toPhone(phone()?.name),
          () => {
            // What the last press answered is about that one.
            node.parentElement?.querySelector(":scope > .settings-note--warning")?.remove();
            if (details.childElementCount > 0) details.replaceChildren();
            else void preview(project, details, act);
          },
          true,
        ),
      );
    }
    // Work begun on the phone was never moved, so it is offered wherever the phone may hold it.
    if (mayGo(level, "laptop") && (away || phoneHolds(project) !== false)) {
      actions.append(
        button(
          text.toLaptop,
          () => act(() => window.jarvis.moveAsk([{ project, to: "laptop" }])),
          away,
        ),
      );
    }
    node.append(actions, details);
  }
  if (actions.parentElement === null) node.append(actions);
  if (kept.length > 0) node.append(keptList(project, kept, act));
  return node;
}

function keptList(
  project: string,
  kept: readonly WorkKept[],
  act: (work: () => Promise<{ ok: boolean; text?: string }>) => void,
): HTMLElement {
  const text = ui();
  const list = el("div", "move-work-kept");
  list.append(el("div", "phone-refused-title", text.keptTitle));
  for (const entry of kept) {
    const row = el("div", "phone-work-actions");
    const drop = button(text.drop, () => {
      if (drop.textContent !== text.dropSure) drop.textContent = text.dropSure;
      else act(() => window.jarvis.moveDrop(project, entry.id));
    });
    row.append(
      note(`${text.kept(entry.kind, entry.branch, entry.files)} · ${when(entry.at)}`),
      button(text.putBack, () => act(() => window.jarvis.moveRestore(project, entry.id))),
      drop,
    );
    list.append(row);
  }
  return list;
}

/** What would go to the phone, with the chats to choose, and the button that asks for it. */
async function preview(
  project: string,
  host: HTMLElement,
  act: (work: () => Promise<{ ok: boolean; text?: string }>) => void,
): Promise<void> {
  const text = ui();
  host.replaceChildren(note(text.reading));
  let shown: WorkPreview;
  try {
    const answer = await window.jarvis.movePreview(project);
    if (!answer.ok) {
      host.replaceChildren(warning(answer.text));
      return;
    }
    shown = answer;
  } catch {
    host.replaceChildren(warning(text.failed));
    return;
  }
  const list = (items: readonly string[], max: number): HTMLElement => {
    const files = el("ul", "phone-refused");
    for (const item of items.slice(0, max)) files.append(el("li", "mono", item));
    if (items.length > max) files.append(el("li", "", text.more(items.length - max)));
    return files;
  };
  host.replaceChildren(
    note(text.branch(shown.branch ?? "")),
    note(shown.files.length === 0 ? text.noFiles : text.files(shown.files.length)),
    list(shown.files, SHOWN_FILES),
  );
  if (shown.agent !== "idle") host.append(warning(text.agent(shown.agent)));
  const boxes: { id: string; box: HTMLInputElement }[] = [];
  const now = Date.now();
  if (shown.chats.length > 0) host.append(el("div", "phone-refused-title", text.chats));
  shown.chats.slice(0, SHOWN_CHATS).forEach((chat, index) => {
    const line = el("label", "phone-runner");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = index < MAX_RECENT && now - chat.updatedAt < RECENT_MS;
    line.append(
      box,
      el("bdi", "", chat.summary || chat.sessionId),
      el("span", "settings-note", when(chat.updatedAt)),
    );
    boxes.push({ id: chat.sessionId, box });
    host.append(line);
  });
  const stays = [...new Set([...shown.left, ...shown.ignoredFiles])];
  if (stays.length > 0) {
    host.append(el("div", "phone-refused-title", text.stays), list(stays, SHOWN_FILES));
  }
  host.append(note(text.staysNote));
  if (shown.elsewhere > 0) host.append(note(text.elsewhere(shown.elsewhere)));
  const actions = el("div", "phone-work-actions");
  actions.append(
    button(
      text.move,
      () =>
        act(() =>
          window.jarvis.moveAsk([
            {
              project,
              to: "phone",
              chats: boxes.filter(({ box }) => box.checked).map(({ id }) => id),
            },
          ]),
        ),
      true,
    ),
  );
  host.append(actions);
}

/** Bumped by each draw, so a slow answer never draws over a later one. */
const draws = new WeakMap<HTMLElement, number>();

/** `first`: the project the dialog was opened from, over the others. */
async function draw(host: HTMLElement, first?: string, failure?: string): Promise<void> {
  const text = ui();
  const turn = (draws.get(host) ?? 0) + 1;
  draws.set(host, turn);
  let found: Found;
  try {
    found = await read();
  } catch {
    if (draws.get(host) === turn) host.replaceChildren(warning(text.failed));
    return;
  }
  if (draws.get(host) !== turn) return;
  const again = (next?: string): void => void draw(host, first, next);
  const rows = [...found.rows].sort(
    (a, b) => Number(b.project === first) - Number(a.project === first),
  );
  const all = el("div", "phone-work-actions");
  if (first === undefined) {
    for (const to of ["phone", "laptop"] as const) {
      const items = rows.filter(
        ({ project, place, ask }) =>
          mayGo(found.levels.get(project), to) &&
          ask === null &&
          (to === "phone" ? place?.here !== false : place?.here === false),
      );
      if (items.length < 2) continue;
      const label = to === "phone" ? text.allToPhone : text.allToLaptop;
      const press = button(label, () => {
        const sure = text.allSure(items.length);
        if (press.textContent !== sure) {
          press.textContent = sure;
          return;
        }
        press.disabled = true;
        window.jarvis
          .moveAsk(items.map(({ project }) => ({ project, to })))
          .then((answer) => again(answer.ok ? undefined : answer.text))
          .catch(() => again(text.failed));
      });
      all.append(press);
    }
  }
  host.replaceChildren(
    note(text.intro),
    ...(failure === undefined ? [] : [warning(failure)]),
    ...(all.childElementCount > 0 ? [all] : []),
    ...(rows.length === 0 ? [note(text.none)] : []),
    ...rows.map((row) => card(row, found.levels.get(row.project), again)),
  );
}

/** Settings → Work from your phone. */
export async function openMoveWork(): Promise<void> {
  const host = document.getElementById("settings-move-work");
  if (host !== null) await draw(host);
}

let modal: { shown: Modal; body: HTMLElement; title: HTMLElement } | undefined;
let modalProject: string | undefined;

export function openMoveWorkFor(project: string): void {
  if (modal === undefined) {
    const host = el("div", "move-work-scrim");
    host.hidden = true;
    const dialog = el("div", "move-work-dialog");
    const title = el("h2", "move-work-title");
    title.id = "move-work-title";
    dialog.setAttribute("aria-labelledby", title.id);
    dialog.tabIndex = -1;
    const body = el("div", "settings-rows");
    const foot = el("div", "phone-work-actions");
    foot.append(button(ui().close, () => modal?.shown.hide()));
    dialog.append(title, body, foot);
    host.append(dialog);
    document.body.append(host);
    host.addEventListener("click", (event) => {
      if (event.target === host) modal?.shown.hide();
    });
    const shown = createModal({
      host,
      dialog,
      hostKey: "move-work",
      onClose: () => {
        modalProject = undefined;
      },
    });
    modal = { shown, body, title };
  }
  modalProject = project;
  modal.title.textContent = ui().title;
  modal.shown.show();
  void draw(modal.body, project);
}

/** The Workspace button: there once a phone is paired. */
export function wireMoveWork(selectedProject: () => string): void {
  const press = document.getElementById("workspace-move-work") as HTMLButtonElement | null;
  if (press === null) return;
  press.textContent = ui().button;
  press.title = ui().title;
  const show = (): void => {
    press.hidden = !(latestRemoteStatus()?.devices ?? []).some((device) => device.client !== "web");
  };
  show();
  onRemoteStatusChange(show);
  press.addEventListener("click", () => {
    if (selectedProject() !== "") openMoveWorkFor(selectedProject());
  });
  window.jarvis.onMoveChanged(() => {
    if (modal !== undefined && modalProject !== undefined) void draw(modal.body, modalProject);
    const list = document.getElementById("settings-move-work");
    // Only a list that was opened: Settings draws its own when it is.
    if (list !== null && list.childElementCount > 0) void draw(list);
  });
}
