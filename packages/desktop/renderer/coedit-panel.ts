import type { CollabProject } from "@jarvis/core";
import type { CoeditStatus } from "../src/core/collab-coedit.js";
import type { RendererApi } from "../src/ipc.js";

// The Settings "Live session" panel (B4): start sharing files of a project for live co-editing
// in Jarvis's editor, invite and kick contacts, end; join or leave sessions others shared.
//
// No innerHTML anywhere below. Logins, project keys and paths in a status come from other
// people (an invitation's owner, a session's peers): everything is assigned via textContent,
// after bidi/invisible/control characters are stripped (the same rules as collab-settings.ts).

type Api = Pick<
  RendererApi,
  | "coeditStatus"
  | "coeditStart"
  | "coeditInvite"
  | "coeditKick"
  | "coeditEnd"
  | "coeditJoin"
  | "coeditLeave"
  | "coeditOpen"
  | "collabProjects"
  | "onCoedit"
>;

const DROP_PATTERN = /[\u{061C}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matches control code points to strip them, not an accidental escape.
const FOLD_PATTERN = /[\x00-\x1F\x7F-\x9F\s]+/g;
const MAX_LOGIN_CHARS = 64;
const MAX_PATH_CHARS = 200;
const MAX_LISTED_FILES = 20;
const MAX_START_FILES = 64;
// Copied from @jarvis/wire (GITHUB_LOGIN_PATTERN): the renderer imports no values from it.
const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

function clean(raw: string, max: number): string {
  const folded = raw.replace(DROP_PATTERN, "").replace(FOLD_PATTERN, " ").trim();
  return [...folded].slice(0, max).join("").trim();
}
const who = (login: string): string => `@${clean(login, MAX_LOGIN_CHARS)}`;

/** Everyone in a joined session but this laptop: the owner first, then the other participants. */
export function alsoHere(j: {
  owner: string;
  me?: string;
  peers: readonly { login: string }[];
}): string[] {
  const me = j.me?.toLowerCase();
  const seen = new Set<string>();
  const out: string[] = [];
  for (const login of [j.owner, ...j.peers.map((p) => p.login)]) {
    const key = login.toLowerCase();
    if (key === me || seen.has(key)) continue;
    seen.add(key);
    out.push(login);
  }
  return out;
}
const path = (p: string): string => clean(p, MAX_PATH_CHARS);

const START_COPY: Record<string, string> = {
  "signed-out": "Sign in with GitHub first (Collaboration).",
  "no-project": "That project isn't available.",
  "no-project-key": "That project has no git remote, so it can't be shared.",
  "already-sharing": "That project is already being shared.",
  "no-files": "No files to share — open some in the editor, or list their paths.",
  "too-large": "Those files are too large to share together.",
  "file-refused": "A file can't be shared",
};
const INVITE_COPY: Record<string, string> = {
  "no-session": "That session has ended.",
  "no-contact": "Not one of your contacts.",
  "no-role": "Give them the live-edit role for this project first (Collaboration → Projects…).",
  offline: "They're offline.",
  ended: "That session has ended.",
  full: "The session is full.",
  self: "That's you.",
  already: "Already invited.",
};
const JOIN_COPY: Record<string, string> = {
  "no-invitation": "That invitation has expired.",
  "signed-out": "Sign in with GitHub first (Collaboration).",
  "no-local-project": "You need a local checkout of this project, added to Jarvis.",
  already: "Already in that session.",
  offline: "The owner is offline.",
  timeout: "The owner didn't answer.",
  ended: "That session has ended.",
  "not-invited": "You're no longer invited.",
  "no-role": "You no longer have the live-edit role for this project.",
  full: "The session is full.",
  mismatch: "The owner's files didn't match the invitation, so you left.",
  unknown: "The owner refused.",
};

const JOINED_PROBLEM_COPY: Record<string, string> = {
  unsynced: "not taken by the owner; reopen the file to get your text back",
  waiting: "waiting for the owner",
};

const PROBLEM_COPY: Record<string, string> = {
  "too-large": "too large",
  claims: "too many editor connections",
  refused: "refused",
  error: "document error; rebuilt from its text",
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, onClick: () => void, extra = ""): HTMLButtonElement {
  const b = el("button", `settings-add${extra}`, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

export const OPEN_HINT = "Couldn't open it. Open Jarvis's editor; shared files open automatically.";

export function renderCoeditPanel(root: HTMLElement, api: Api): () => void {
  let disposed = false;
  let status: CoeditStatus = { owned: [], joined: [], invitations: [] };
  let projects: CollabProject[] = [];
  let project: string | undefined;
  let paths = "";
  const inviteDrafts = new Map<string, string>();
  let error: string | undefined;

  const fail = (what: string): void => {
    if (disposed) return;
    error = what;
    render();
  };
  const run = (action: () => Promise<string | undefined>, message: string): void => {
    error = undefined;
    render();
    let pending: Promise<string | undefined>;
    try {
      pending = action();
    } catch {
      fail(message);
      return;
    }
    pending.then(
      (problem) => {
        if (problem !== undefined) fail(problem);
      },
      () => fail(message),
    );
  };

  // Each shared file opens in Jarvis's editor, where the coedit extension binds it to the session.
  const fileList = (sid: string, files: readonly string[]): HTMLElement => {
    const box = el("div", "settings-row coedit-files");
    for (const file of files.slice(0, MAX_LISTED_FILES)) {
      const b = button(
        path(file),
        () =>
          run(async () => {
            const r = await api.coeditOpen({ sid, file });
            return r.ok ? undefined : OPEN_HINT;
          }, OPEN_HINT),
        " mono coedit-file",
      );
      b.title = `Open ${path(file)} in Jarvis's editor`;
      box.append(b);
    }
    const more = files.length - MAX_LISTED_FILES;
    if (more > 0) box.append(el("span", "settings-note", `and ${more} more`));
    return box;
  };

  const startBlock = (): HTMLElement => {
    const box = el("div", "settings-rows");
    box.append(el("div", "lbl", "Share for live editing"));
    const keyed = projects.filter((p) => p.key !== undefined);
    if (project === undefined || !keyed.some((p) => p.name === project)) project = keyed[0]?.name;
    const row = el("div", "settings-row");
    const select = el("select", "collab-control");
    for (const p of keyed) {
      const opt = el("option", undefined, clean(p.name, MAX_PATH_CHARS));
      opt.value = p.name;
      select.append(opt);
    }
    if (project !== undefined) select.value = project;
    select.addEventListener("change", () => {
      project = select.value;
    });
    row.append(select);
    const area = el("textarea", "mono collab-control");
    area.rows = 3;
    area.placeholder = "paths, one per line — empty shares the files open in the editor";
    area.value = paths;
    area.addEventListener("input", () => {
      paths = area.value;
    });
    row.append(area);
    const start = button("Start live session", () => {
      const name = project;
      if (name === undefined) return;
      const list = paths
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== "");
      if (list.length > MAX_START_FILES) {
        fail(`At most ${MAX_START_FILES} files.`);
        return;
      }
      run(async () => {
        const r = await api.coeditStart({ project: name, files: list.length > 0 ? list : "open" });
        if (r.ok) {
          paths = "";
          return undefined;
        }
        const base = START_COPY[r.reason] ?? "Couldn't start the session.";
        return r.file !== undefined ? `${base}: ${path(r.file)}` : base;
      }, "Couldn't start the session.");
    });
    start.disabled = project === undefined;
    row.append(start);
    box.append(row);
    if (keyed.length === 0)
      box.append(el("div", "settings-note", "No project with a git remote to share."));
    return box;
  };

  const ownedBlock = (o: CoeditStatus["owned"][number]): HTMLElement => {
    const box = el("div", "settings-rows");
    const head = el("div", "settings-row");
    head.append(el("bdi", undefined, `Sharing ${clean(o.project, MAX_PATH_CHARS)}`));
    head.append(
      button(
        "End session",
        () =>
          run(async () => {
            await api.coeditEnd({ sid: o.sid });
            return undefined;
          }, "Couldn't end the session."),
        " settings-add--danger",
      ),
    );
    box.append(head, fileList(o.sid, o.files));
    if (o.conflicts.length > 0)
      box.append(
        el(
          "div",
          "settings-note settings-note--warning",
          `Changed on disk: ${o.conflicts.slice(0, MAX_LISTED_FILES).map(path).join(", ")}`,
        ),
      );
    if (o.problems.length > 0)
      box.append(
        el(
          "div",
          "settings-note settings-note--warning",
          `Some edits weren't shared: ${o.problems
            .slice(0, MAX_LISTED_FILES)
            .map((p) => `${path(p.file)} (${PROBLEM_COPY[p.reason] ?? "refused"})`)
            .join(", ")}`,
        ),
      );
    for (const p of o.participants) {
      const row = el("div", "settings-row");
      row.append(el("bdi", undefined, who(p.login)));
      row.append(
        el(
          "span",
          "settings-note",
          p.state === "joined"
            ? "editing"
            : p.unanswered === true
              ? `invited — ${who(p.login)} must allow you (chat) on this project to see invites`
              : "invited",
        ),
      );
      row.append(
        button(
          "Kick",
          () =>
            run(async () => {
              await api.coeditKick({ sid: o.sid, login: p.login });
              return undefined;
            }, "Couldn't remove them."),
          " settings-add--danger",
        ),
      );
      box.append(row);
    }
    const inv = el("div", "settings-row");
    const input = el("input", "mono collab-control");
    input.type = "text";
    input.autocomplete = "off";
    input.placeholder = "GitHub login of a contact";
    input.value = inviteDrafts.get(o.sid) ?? "";
    input.addEventListener("input", () => inviteDrafts.set(o.sid, input.value));
    inv.append(input);
    inv.append(
      button("Invite", () => {
        const login = input.value.trim().replace(/^@/, "");
        if (!GITHUB_LOGIN_PATTERN.test(login)) {
          fail("Enter a contact's GitHub login.");
          return;
        }
        run(async () => {
          const r = await api.coeditInvite({ sid: o.sid, login });
          if (r.ok) {
            inviteDrafts.delete(o.sid);
            return undefined;
          }
          return INVITE_COPY[r.reason] ?? "Couldn't invite them.";
        }, "Couldn't invite them.");
      }),
    );
    box.append(inv);
    return box;
  };

  const joinedBlock = (j: CoeditStatus["joined"][number]): HTMLElement => {
    const box = el("div", "settings-rows");
    const head = el("div", "settings-row");
    head.append(el("bdi", undefined, `Editing with ${who(j.owner)}`));
    head.append(el("bdi", "settings-note", clean(j.projectKey, MAX_PATH_CHARS)));
    if (!j.ready) head.append(el("span", "settings-note", "syncing…"));
    head.append(
      button("Leave", () =>
        run(async () => {
          await api.coeditLeave({ sid: j.sid });
          return undefined;
        }, "Couldn't leave."),
      ),
    );
    box.append(head, fileList(j.sid, j.files));
    const others = alsoHere(j).map(who);
    if (others.length > 0)
      box.append(el("div", "settings-note", `Also here: ${others.join(", ")}`));
    const problems = j.problems ?? [];
    if (problems.length > 0)
      box.append(
        el(
          "div",
          "settings-note settings-note--warning",
          `Edits waiting: ${problems
            .slice(0, MAX_LISTED_FILES)
            .map((p) => `${path(p.file)} (${JOINED_PROBLEM_COPY[p.reason] ?? "waiting"})`)
            .join(", ")}`,
        ),
      );
    return box;
  };

  const invitationRow = (i: CoeditStatus["invitations"][number]): HTMLElement => {
    const row = el("div", "settings-row");
    row.append(el("bdi", undefined, `${who(i.owner)} invites you to edit`));
    row.append(el("bdi", "settings-note", clean(i.projectKey, MAX_PATH_CHARS)));
    row.append(el("span", "settings-note", `${i.files.length} file(s)`));
    row.append(
      button("Join", () =>
        run(async () => {
          const r = await api.coeditJoin({ sid: i.sid });
          return r.ok ? undefined : (JOIN_COPY[r.reason] ?? "Couldn't join.");
        }, "Couldn't join."),
      ),
    );
    return row;
  };

  function render(): void {
    if (disposed) return;
    const children: HTMLElement[] = [el("div", "lbl", "Live session")];
    if (error !== undefined)
      children.push(el("div", "settings-note settings-note--warning", error));
    for (const i of status.invitations) children.push(invitationRow(i));
    for (const j of status.joined) children.push(joinedBlock(j));
    for (const o of status.owned) children.push(ownedBlock(o));
    children.push(startBlock());
    const focused = document.activeElement;
    const hadFocus =
      focused !== null &&
      root.contains(focused) &&
      (focused.tagName === "INPUT" || focused.tagName === "TEXTAREA")
        ? focused.tagName.toLowerCase()
        : undefined;
    root.replaceChildren(...children);
    // A push mid-typing must not drop the caret out of the box being typed in.
    if (hadFocus !== undefined) (root.querySelector(hadFocus) as HTMLElement | null)?.focus();
  }

  const apply = (next: CoeditStatus): void => {
    if (disposed) return;
    status = next;
    render();
  };

  api.onCoedit(apply);
  render();
  api
    .coeditStatus()
    .then(apply)
    .catch(() => fail("Couldn't read live sessions."));
  api
    .collabProjects()
    .then((list) => {
      if (disposed) return;
      projects = list;
      render();
    })
    .catch(() => fail("Couldn't read projects."));

  return () => {
    disposed = true;
  };
}
