// The Inbox's review pane for one proposed edit (design/collab/Inbox.dc.html, right side): the
// header, a sensitive banner, one block per file and the Reject / Edit diff / Apply footer.
//
// Security behaviour kept from the old Settings panel, now without window.confirm:
//  - a diff that reaches into .git is refused and has no Apply button;
//  - a diff touching a file that can run code needs the reviewer to tick "I read the change to
//    <file>" before Apply; then workApprove carries confirmSensitive: true;
//  - Apply stays off until the whole diff has been seen (body loaded, nothing truncated);
//  - the tick belongs to the exact diff text it was given for, so editing the diff clears it.
// Every byte of the diff comes from another person: renderWorkDiff writes textContent only.
import type { WorkBody, WorkCard } from "../src/core/collab-work.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { cleanText } from "./collab-text.js";
import { icon } from "./collab-icons.js";
import { avatar, bdi } from "./collab-ui.js";
import { touchesGit } from "./inbox-items.js";
import { btn, el } from "./people-shared.js";
import { renderWorkDiff } from "./work-diff.js";

export type ReviewApi = Pick<RendererApi, "workBody" | "workApprove" | "workReject">;
export type ActResult = { ok: boolean; reason?: string };
export type ReviewHooks = {
  /** Runs a call for card `id` (busy flag, error line); resolves with its result. */
  act(id: string, call: () => Promise<ActResult>, quiet?: readonly string[]): Promise<ActResult>;
  isBusy(id: string): boolean;
  /** The pane's state changed in a way that needs a rebuild (a body arrived, a mode switched). */
  changed(): void;
};

type FileDiff = { path: string; add: number; del: number; text: string };

const T = () => MESSAGES.inboxUi(PRIMARY_LANGUAGE);

/** Splits a unified diff at its `diff --git` headers; counts + and - lines after the first hunk. */
export function splitFiles(diff: string): FileDiff[] {
  const files: FileDiff[] = [];
  let current:
    | { path: string; add: number; del: number; lines: string[]; inHunk: boolean }
    | undefined;
  const flush = (): void => {
    if (current !== undefined) {
      files.push({
        path: current.path,
        add: current.add,
        del: current.del,
        text: `${current.lines.join("\n")}\n`,
      });
    }
  };
  for (const line of diff.split("\n")) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (head !== null) {
      flush();
      current = { path: head[2] ?? "", add: 0, del: 0, lines: [line], inHunk: false };
      continue;
    }
    if (current === undefined) continue;
    current.lines.push(line);
    if (line.startsWith("@@")) current.inHunk = true;
    else if (current.inHunk && line.startsWith("+")) current.add++;
    else if (current.inHunk && line.startsWith("-")) current.del++;
  }
  flush();
  // The last block gets a trailing "" line from the final newline: trim it.
  return files.map((f) => ({ ...f, text: f.text.replace(/\n\n$/, "\n") }));
}

/**
 * Where the service found something sensitive in an edited diff but the card named nothing: the
 * paths the reviewer's edit added are the ones in question; all of them if none were added.
 */
function addedPaths(card: WorkCard, diff: string): string[] {
  const all = splitFiles(diff).map((f) => f.path);
  const known = new Set(card.paths ?? []);
  const added = all.filter((p) => !known.has(p));
  return added.length > 0 ? added : all;
}

export const totals = (files: readonly FileDiff[]): { add: number; del: number } => ({
  add: files.reduce((n, f) => n + f.add, 0),
  del: files.reduce((n, f) => n + f.del, 0),
});

export type Review = {
  /** The three parts of the main pane for one pending edit. */
  render(card: WorkCard): { head: HTMLElement; body: HTMLElement; foot: HTMLElement };
  /** Drop what is kept for cards that are gone. */
  prune(live: ReadonlySet<string>): void;
};

export function createReview(api: ReviewApi, hooks: ReviewHooks): Review {
  const bodies = new Map<string, { key: string; body: WorkBody | undefined; failed?: true }>();
  const fetching = new Set<string>();
  /** Cards whose diff is open for editing, with the reviewer's current text. */
  const editing = new Map<string, string>();
  /** The diff text a card's "I read the change" box was ticked for. */
  const ticks = new Map<string, string>();
  /** Cards where the service asked for the confirmation although the card named no sensitive file. */
  const needConfirm = new Set<string>();

  const bodyOf = (card: WorkCard): WorkBody | undefined => {
    const have = bodies.get(card.id);
    const key = card.state;
    if (have?.key !== key && !fetching.has(`${card.id}\n${key}`)) {
      fetching.add(`${card.id}\n${key}`);
      api
        .workBody({ id: card.id })
        .then((body) => bodies.set(card.id, { key, body }))
        .catch(() => bodies.set(card.id, { key, body: undefined, failed: true }))
        .finally(() => {
          fetching.delete(`${card.id}\n${key}`);
          hooks.changed();
        });
    }
    return have?.body;
  };

  return {
    prune(live) {
      for (const map of [bodies, editing, ticks] as Map<string, unknown>[]) {
        for (const id of map.keys()) if (!live.has(id)) map.delete(id);
      }
      for (const id of needConfirm) if (!live.has(id)) needConfirm.delete(id);
    },

    render(card) {
      const t = T();
      const body = bodyOf(card);
      const failed = bodies.get(card.id)?.failed === true && body === undefined;
      const original = body?.diff;
      const draft = editing.get(card.id);
      const isEditing = draft !== undefined;
      const current = (): string | undefined => editing.get(card.id) ?? original;
      const refusedOriginal = touchesGit(card, original);
      // An edit that adds a .git path is refused too, but can still be discarded.
      const refused = refusedOriginal || (draft !== undefined && touchesGit({}, draft));
      const files = original === undefined ? [] : splitFiles(original);
      const sensitiveNames = [...(card.sensitive ?? [])];
      const confirmNames =
        sensitiveNames.length > 0
          ? sensitiveNames
          : needConfirm.has(card.id)
            ? addedPaths(card, current() ?? "")
            : [];
      const gated = confirmNames.length > 0 && !refused;
      const sensitiveSet = new Set(sensitiveNames);

      // --- header
      const head = el("div", "inbox-main-head");
      const text = el("div", "inbox-main-text");
      text.append(el("div", "inbox-main-title", cleanText(card.title ?? "", 200)));
      const sub = el("div", "inbox-main-sub");
      const counts = el("span", "mono");
      const paint = (): void => {
        const f = splitFiles(current() ?? "");
        const sum = totals(f);
        counts.textContent = current() === undefined ? "" : `+${sum.add} −${sum.del}`;
      };
      paint();
      sub.append(
        `${t.proposedBy} `,
        bdi(`@${cleanText(card.login, 39)}`),
        " · ",
        Object.assign(el("span", "mono"), { textContent: cleanText(card.projectName, 80) }),
        " · ",
        counts,
      );
      text.append(sub);
      head.append(avatar(card.login, { size: "md" }), text, el("span", "mono inbox-keys", t.keys));

      // --- body
      const main = el("div", "inbox-main-body");
      let truncated = false;
      if (refused) {
        const banner = el("div", "inbox-banner inbox-banner--bad");
        banner.setAttribute("role", "alert");
        banner.append(icon("warning", 18), el("div", "inbox-banner-title", t.refusedBanner));
        main.append(banner);
      } else if (gated) {
        const banner = el("div", "inbox-banner");
        const copy = el("div");
        const title = el("div", "inbox-banner-title", `${t.sensitiveBannerTitle} `);
        for (const [i, name] of confirmNames.entries()) {
          if (i > 0) title.append(", ");
          const b = bdi(cleanText(name, 200));
          b.className = "mono";
          title.append(b);
        }
        copy.append(title, el("div", "inbox-banner-body", t.sensitiveBannerBody));
        banner.append(icon("warning", 18), copy);
        main.append(banner);
      }
      if (original === undefined) {
        if (failed) {
          const row = el("div", "inbox-hint inbox-hint--failed");
          row.setAttribute("role", "alert");
          row.append(
            el("span", undefined, `${t.diffFailed} `),
            btn(
              t.retry,
              () => {
                bodies.delete(card.id);
                hooks.changed();
              },
              "people-btn inbox-retry",
            ),
          );
          const retry = row.querySelector("button");
          if (retry !== null) retry.dataset["k"] = "retry-diff";
          main.append(row);
        } else if ([...fetching].some((k) => k.startsWith(`${card.id}\n`))) {
          main.append(el("div", "inbox-hint", t.loadingDiff));
        }
      } else if (isEditing) {
        const view = renderWorkDiff(draft, { editable: true });
        const area = view.element.querySelector("textarea");
        if (area !== null) area.dataset["k"] = "diff";
        area?.addEventListener("input", () => {
          editing.set(card.id, area.value);
          if (ticks.get(card.id) !== area.value) ticks.delete(card.id);
          paint();
          // The edit just started (or stopped) reaching into .git: the pane changes shape.
          if (touchesGit({}, area.value) !== refused) hooks.changed();
          sync();
        });
        main.append(view.element);
      } else {
        for (const f of files) {
          const block = el("section", "inbox-file");
          const bar = el("div", "inbox-file-bar");
          const sensitive = sensitiveSet.has(f.path);
          if (sensitive) bar.append(icon("warning", 14));
          const name = bdi(cleanText(f.path, 200));
          name.className = "mono inbox-file-name";
          bar.append(name);
          if (sensitive) bar.append(el("span", "inbox-file-tag", t.sensitiveTag.toUpperCase()));
          const stat = el("span", "mono inbox-file-stat");
          stat.append(
            Object.assign(el("span", "inbox-add"), { textContent: `+${f.add}` }),
            " ",
            Object.assign(el("span", "inbox-del"), { textContent: `−${f.del}` }),
          );
          bar.append(stat);
          const view = renderWorkDiff(f.text);
          if (view.truncated) truncated = true;
          block.append(bar, view.element);
          main.append(block);
        }
        if (files.length === 0 && original.trim() !== "") {
          const view = renderWorkDiff(original);
          if (view.truncated) truncated = true;
          main.append(view.element);
        }
        if (truncated) main.append(el("div", "inbox-hint", t.openEditHint));
      }

      // --- footer
      const foot = el("div", "inbox-main-foot");
      const label = el("label", "inbox-confirm");
      const box = el("input");
      box.type = "checkbox";
      if (gated) {
        label.append(box, el("span", undefined, `${t.readChange} `));
        for (const [i, name] of confirmNames.entries()) {
          if (i > 0) label.append(", ");
          const b = bdi(cleanText(name, 200));
          b.className = "mono";
          label.append(b);
        }
        label.querySelector("span")?.classList.add("inbox-confirm-text");
      } else {
        label.classList.add("inbox-confirm--none");
      }
      const reject = btn(
        t.reject,
        () => void hooks.act(card.id, () => api.workReject({ id: card.id })),
        "people-btn people-btn--danger inbox-reject",
      );
      foot.append(label, reject);
      const apply = btn("", () => void doApply(), "people-btn inbox-btn-good inbox-apply");
      if (!refusedOriginal) {
        foot.append(
          btn(
            isEditing ? t.discardEdits : t.editDiff,
            () => {
              if (isEditing) editing.delete(card.id);
              else if (original !== undefined) editing.set(card.id, original);
              hooks.changed();
            },
            "people-btn inbox-edit",
          ),
        );
      }
      if (!refused) foot.append(apply);

      function sync(): void {
        const diff = current();
        const ticked = ticks.get(card.id) === diff && diff !== undefined;
        box.checked = ticked;
        const n = splitFiles(diff ?? "").length;
        apply.textContent = hooks.isBusy(card.id) ? t.applying : t.apply(n);
        apply.disabled =
          hooks.isBusy(card.id) ||
          diff === undefined ||
          diff.trim() === "" ||
          truncated ||
          (gated && !ticked);
        reject.disabled = hooks.isBusy(card.id);
      }
      box.addEventListener("change", () => {
        const diff = current();
        if (box.checked && diff !== undefined) ticks.set(card.id, diff);
        else ticks.delete(card.id);
        sync();
      });

      async function doApply(): Promise<void> {
        const diff = current();
        if (diff === undefined || apply.disabled) return;
        const input: { id: string; editedDiff?: string; confirmSensitive?: true } = {
          id: card.id,
        };
        if (editing.has(card.id)) input.editedDiff = diff;
        // Only a box that was actually ticked for this exact text carries the confirmation.
        if (gated && ticks.get(card.id) === diff) input.confirmSensitive = true;
        const result = await hooks.act(card.id, () => api.workApprove(input), [
          "confirm-sensitive",
        ]);
        if (result.ok) {
          editing.delete(card.id);
          ticks.delete(card.id);
          needConfirm.delete(card.id);
        } else if (result.reason === "confirm-sensitive") {
          // An edited diff reached a file that can run code: ask for the tick instead of failing.
          needConfirm.add(card.id);
          ticks.delete(card.id);
          hooks.changed();
        }
      }

      sync();
      return { head, body: main, foot };
    },
  };
}
