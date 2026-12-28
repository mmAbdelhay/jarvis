// Settings → Work from your phone: what a phone sent, per project, and taking it. Nothing is
// merged until the owner presses a button here; a phone cannot.
import type { CopyArrived, CopyArrivedBranch } from "@jarvis/wire";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { renderUnified } from "./changes.js";

const ui = () => MESSAGES.phoneWorkUi(PRIMARY_LANGUAGE);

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

function button(text: string, onClick: () => void, className = "phone-level"): HTMLButtonElement {
  const node = el("button", className, text) as HTMLButtonElement;
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

let reads = 0;

export async function openPhoneWork(failure?: string): Promise<void> {
  const host = document.getElementById("settings-phone-work");
  if (host === null) return;
  const title = document.getElementById("settings-work-title");
  if (title !== null) title.textContent = ui().title;
  const read = ++reads;
  const found: CopyArrived[] = [];
  try {
    for (const { project } of await window.jarvis.listProjectAccess()) {
      const answer = await window.jarvis.copyArrived(project);
      // A folder that is not a repository has nothing to show.
      if (answer.ok && answer.items.length > 0) found.push(answer);
    }
  } catch {
    host.replaceChildren(warning(ui().loadFailed));
    return;
  }
  // A later call has newer answers.
  if (read !== reads) return;
  host.replaceChildren(
    note(ui().intro),
    ...(failure === undefined ? [] : [warning(failure)]),
    ...(found.length === 0 ? [note(ui().none)] : []),
    ...found.flatMap((arrived) => arrived.items.map((item) => card(arrived, item))),
  );
}

function card(arrived: CopyArrived, item: CopyArrivedBranch): HTMLElement {
  const text = ui();
  const { project, currentBranch, clean } = arrived;
  const node = el("div", "phone-card");
  const head = el("div", "phone-card-head");
  head.append(
    el("bdi", "phone-card-name", project),
    el("bdi", "phone-tag", `${item.from} · ${item.branch}`),
  );
  node.append(head);

  const commits = el("ul", "phone-refused");
  for (const commit of item.commits) {
    const row = el("li", "");
    row.append(el("bdi", "", commit.subject), el("span", "", ` · ${commit.author}`));
    commits.append(row);
  }
  node.append(note(item.merged ? text.merged : text.ahead(item.ahead)), commits);

  for (const file of item.files) {
    const diff = el("div", "phone-work-diff");
    const open = button(
      "",
      () => {
        if (diff.childElementCount > 0) {
          diff.replaceChildren();
          return;
        }
        void window.jarvis
          .copyFileDiff(project, item.from, item.branch, file.path)
          .then((answer) => {
            if (!answer.ok) diff.replaceChildren(warning(answer.text));
            else if (answer.diff.hunks.length === 0) diff.replaceChildren(note(text.noDiff));
            else diff.replaceChildren(renderUnified(answer.diff));
          })
          .catch(() => diff.replaceChildren(warning(text.loadFailed)));
      },
      "phone-work-file",
    );
    open.append(
      el("bdi", "mono", file.path),
      el("span", "", `+${file.insertions} −${file.deletions}`),
    );
    node.append(open, diff);
  }

  if (item.conflicts) {
    node.append(warning(text.conflicts));
    for (const path of item.conflictFiles) node.append(el("bdi", "settings-note mono", path));
  }

  /** Shown until the answer, so one press is one take. */
  const act = (work: () => Promise<{ ok: boolean; text?: string }>) => {
    for (const control of node.querySelectorAll<HTMLButtonElement>("button")) {
      control.disabled = true;
    }
    void work()
      .then((answer) => openPhoneWork(answer.ok ? undefined : answer.text))
      .catch(() => openPhoneWork(text.actionFailed));
  };
  const reviewed = { from: item.from, branch: item.branch, sha: item.sha };
  const actions = el("div", "phone-work-actions");

  if (!item.merged) {
    if (currentBranch !== null) {
      const merge = button(text.merge(currentBranch), () =>
        act(() => window.jarvis.copyTake(project, { ...reviewed, mode: "merge" })),
      );
      merge.disabled = !clean || item.conflicts;
      actions.append(merge);
    }
    const name = document.createElement("input");
    name.type = "text";
    name.className = "mono";
    name.value = `phone/${item.branch}`;
    name.setAttribute("aria-label", text.branchName);
    actions.append(
      name,
      button(text.newBranch, () =>
        act(() =>
          window.jarvis.copyTake(project, { ...reviewed, mode: "branch", name: name.value.trim() }),
        ),
      ),
    );
  }

  const discard = button(text.discard, () => {
    if (discard.textContent !== text.discardSure) {
      discard.textContent = text.discardSure;
      return;
    }
    act(() => window.jarvis.copyDiscard(project, item.from, item.branch));
  });
  actions.append(discard);
  if (!item.merged && !clean) node.append(note(text.dirty));
  node.append(actions);
  return node;
}
