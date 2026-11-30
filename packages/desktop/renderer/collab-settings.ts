import type { CallKind, CollabProject, Contact, Role } from "@jarvis/core";
import type { IncomingRequest, Presence } from "../src/core/collab-peer.js";
import type { CollabStatus, CollabUpdate } from "../src/core/collab-service.js";
import type { RendererApi } from "../src/ipc.js";

// The Settings "Collaboration" panel: GitHub sign-in, invite links, adding
// someone from their link, and the contact list.
//
// No innerHTML anywhere below. Logins and the invite's `name` come from
// another person's invite (attacker-controlled display text): everything is
// assigned via textContent, and names are stripped of bidi/invisible/control
// characters first — the same approach as sanitizeDeviceName in
// packages/remote/src/devices.ts, whose regexes are copied here because the
// renderer must not import @jarvis/remote.

type Api = Pick<
  RendererApi,
  | "collabStatus"
  | "collabSignIn"
  | "collabCancelSignIn"
  | "collabSignOut"
  | "collabCreateInvite"
  | "collabPreviewInvite"
  | "collabAcceptInvite"
  | "collabContacts"
  | "collabSetRole"
  | "collabProjects"
  | "collabRequests"
  | "collabApprove"
  | "collabDecline"
  | "collabPresence"
  | "collabRemoveContact"
  | "collabBlock"
  | "onCollab"
>;

const MAX_NAME_LENGTH = 64;
const DROP_PATTERN = /[\u{061C}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matches control code points to strip them, not an accidental escape.
const FOLD_PATTERN = /[\x00-\x1F\x7F-\x9F\s]+/g;

/** Display-safe text: bidi/invisible marks dropped, control runs folded to a
 *  single space, trimmed and capped. */
function clean(raw: string, max = MAX_NAME_LENGTH): string {
  const folded = raw.replace(DROP_PATTERN, "").replace(FOLD_PATTERN, " ").trim();
  return [...folded].slice(0, max).join("").trim();
}

const MAX_ERROR_LENGTH = 300;
// Copied from @jarvis/wire (GITHUB_LOGIN_PATTERN): the renderer imports no values from it.
const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

const DAY_MS = 86_400_000;

const FAILURE_COPY: Record<string, (who: string) => string> = {
  malformed: () => "That isn't a complete Jarvis invite link.",
  expired: () => "This invite has expired; ask for a new one.",
  "too-long": () => "This invite's expiry is too far away; ask for a new one.",
  self: () => "That's your own invite.",
  "already-contact": () => "Already in your contacts.",
  blocked: () => "You blocked this person.",
  "unknown-key": (who) => `This invite's key isn't on ${who}'s GitHub account any more.`,
  "bad-signature": (who) => `This invite was not signed by ${who} — don't trust it.`,
  "github-unreachable": () => "Couldn't reach GitHub to check this invite; try again.",
};

/** A failed preview carries no login, so the one the invite itself claims is
 *  read (best effort, display only) for the "@login" in the copy. */
function claimedLogin(uri: string): string {
  try {
    const body = uri.slice(uri.indexOf("#") + 1).split(".")[0] ?? "";
    const b64 = body.replace(/-/g, "+").replace(/_/g, "/");
    const parsed: unknown = JSON.parse(atob(b64));
    if (typeof parsed === "object" && parsed !== null && "login" in parsed) {
      const login = (parsed as { login: unknown }).login;
      if (typeof login === "string" && GITHUB_LOGIN_PATTERN.test(login)) return `@${login}`;
    }
  } catch {
    // Unreadable: fall through to the generic wording.
  }
  return "that person";
}

const RENDEZVOUS_LABEL = {
  ready: "Online",
  connecting: "Connecting…",
  offline: "Offline — can't reach the rendezvous",
  unconfigured: "No rendezvous configured",
  replaced: "Another Jarvis is using this identity on the rendezvous",
} as const;

const ROLE_OPTIONS: readonly (readonly [Role | "", string])[] = [
  ["", "none"],
  ["viewer", "viewer"],
  ["chat", "chat"],
  ["agent-chat", "agent-chat"],
  ["propose-edits", "propose-edits"],
  ["live-edit", "live-edit"],
];

const PRESENCE_REFRESH_MS = 60_000;

function stateLabel(state: Contact["state"]): string {
  switch (state) {
    case "pending-outgoing":
      return "pending — waiting for them";
    case "pending-incoming":
      return "wants to connect";
    case "active":
      return "connected";
    case "blocked":
      return "blocked";
  }
}

function expiresIn(exp: number): string {
  const days = Math.max(1, Math.round((exp - Date.now()) / DAY_MS));
  return `expires in ${days} day${days === 1 ? "" : "s"}`;
}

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

type PreviewState =
  | { kind: "idle" }
  | { kind: "ok"; uri: string; login: string; name?: string }
  | { kind: "failed"; text: string };

/** B2: placing a call (call-window.ts); called from the button's click. */
export type CallStarter = { start(logins: string[], kind: CallKind): void };

/** Others in a group call: R-B2-2's 4 participants, me included. */
const MAX_GROUP_OTHERS = 3;

export function renderCollabSettings(root: HTMLElement, api: Api, calls?: CallStarter): () => void {
  let disposed = false;
  /** Active contacts ticked for a group call. */
  const group = new Set<string>();
  let status: CollabStatus | undefined;
  let contacts: Contact[] = [];
  let invite: { uri: string; exp: number } | undefined;
  let preview: PreviewState = { kind: "idle" };
  let draft = "";
  let error: string | undefined;
  let requests: IncomingRequest[] = [];
  let presence: Presence = {};
  /** The contact whose per-project roles are open, and the projects list. */
  let projectsFor: string | undefined;
  let projects: CollabProject[] = [];
  /** Logins whose Approve/Decline is in flight (buttons disabled meanwhile). */
  const busy = new Set<string>();
  let requestError: string | undefined;

  const fail = (what: string): void => {
    if (disposed) return;
    error = what;
    render();
  };
  const copy = (text: string): void => {
    error = undefined;
    try {
      navigator.clipboard.writeText(text).catch(() => fail("Couldn't copy to the clipboard."));
    } catch {
      fail("Couldn't copy to the clipboard.");
    }
  };
  /** Runs an api call; any rejection becomes a short inline message. */
  const run = (action: () => Promise<unknown>, message: string): void => {
    error = undefined;
    render();
    let pending: Promise<unknown>;
    try {
      pending = action();
    } catch {
      fail(message);
      return;
    }
    pending.catch(() => fail(message));
  };

  const statusLine = (): HTMLElement => {
    const row = el("div", "settings-row");
    const s = status;
    if (s === undefined) {
      row.append(el("span", "settings-note", "Loading…"));
      return row;
    }
    switch (s.state) {
      case "unconfigured":
        row.append(
          el(
            "span",
            "settings-note",
            s.error !== undefined
              ? clean(s.error, MAX_ERROR_LENGTH)
              : "Add collab.githubClientId to jarvis.yaml — see Collaboration guide",
          ),
        );
        break;
      case "signed-out":
        if (s.error !== undefined)
          row.append(el("span", "settings-note", clean(s.error, MAX_ERROR_LENGTH)));
        row.append(
          button("Sign in with GitHub", () =>
            run(async () => {
              error = undefined;
              await api.collabSignIn();
            }, "Couldn't start sign-in."),
          ),
        );
        break;
      case "signing-in":
        row.append(el("span", undefined, "Enter code "));
        row.append(el("code", "mono", s.userCode));
        row.append(el("span", undefined, ` at ${s.verificationUri.replace(/^https?:\/\//, "")} `));
        row.append(button("Copy", () => copy(s.userCode)));
        row.append(button("Cancel", () => run(() => api.collabCancelSignIn(), "Couldn't cancel.")));
        break;
      case "signed-in":
        row.append(
          el(
            "span",
            undefined,
            `@${clean(s.login)}  ·  ${
              s.keyPublished ? `key ${s.fp} published ✓` : `key ${s.fp} not published`
            }`,
          ),
        );
        if (!s.keyPublished)
          row.append(
            el(
              "span",
              "settings-note settings-note--warning",
              "key not published — it may be attached to another GitHub account",
            ),
          );
        row.append(el("span", "settings-note", RENDEZVOUS_LABEL[s.rendezvous]));
        row.append(button("Sign out", () => run(() => api.collabSignOut(), "Couldn't sign out.")));
        break;
    }
    return row;
  };

  const inviteBlock = (): HTMLElement => {
    const box = el("div", "settings-rows");
    box.append(el("div", "lbl", "Invite someone"));
    const row = el("div", "settings-row");
    const create = button("Create invite link", () =>
      run(async () => {
        const made = await api.collabCreateInvite({});
        if (disposed) return;
        invite = made;
        error = undefined;
        render();
      }, "Couldn't create an invite."),
    );
    create.disabled = status?.state !== "signed-in";
    row.append(create);
    box.append(row);
    if (invite !== undefined) {
      const link = invite;
      const out = el("div", "settings-row");
      out.append(el("code", "mono settings-remote-pair-code", link.uri));
      out.append(button("Copy", () => copy(link.uri)));
      out.append(el("span", "settings-note", expiresIn(link.exp)));
      box.append(out);
    }
    return box;
  };

  const addBlock = (): HTMLElement => {
    const box = el("div", "settings-rows");
    box.append(el("div", "lbl", "Add someone"));
    const row = el("div", "settings-row");
    const input = el("input", "mono collab-control");
    input.type = "text";
    input.autocomplete = "off";
    input.placeholder = "paste invite link…";
    input.value = draft;
    input.addEventListener("input", () => {
      draft = input.value;
      // A checked link must not be addable after its text was edited.
      if (preview.kind !== "idle") {
        preview = { kind: "idle" };
        render();
      }
    });
    row.append(input);
    row.append(
      button("Check", () => {
        const uri = input.value.trim();
        draft = input.value;
        run(async () => {
          const result = await api.collabPreviewInvite({ uri });
          if (disposed) return;
          error = undefined;
          if (result.ok) {
            preview = {
              kind: "ok",
              uri,
              login: clean(result.displayLogin),
              ...(result.name === undefined ? {} : { name: clean(result.name) }),
            };
          } else {
            const text = FAILURE_COPY[result.reason]?.(claimedLogin(uri));
            preview = { kind: "failed", text: text ?? "That invite can't be used." };
          }
          render();
        }, "Couldn't check that invite.");
      }),
    );
    box.append(row);
    if (preview.kind === "failed") box.append(el("div", "settings-note", preview.text));
    if (preview.kind === "ok") {
      const ok = preview;
      const line = el("div", "settings-row");
      const who = el("bdi", undefined, `@${ok.login}`);
      line.append(who, el("span", undefined, " — verified on GitHub ✓"));
      if (ok.name !== undefined && ok.name !== "") {
        line.append(
          el("span", "settings-note", "  (name they gave: "),
          el("bdi", "settings-note", ok.name),
          el("span", "settings-note", ")"),
        );
      }
      line.append(
        button("Add", () =>
          run(async () => {
            const result = await api.collabAcceptInvite({ uri: ok.uri });
            if (disposed) return;
            if (!result.ok) {
              preview = {
                kind: "failed",
                text: FAILURE_COPY[result.reason]?.(`@${ok.login}`) ?? "That invite can't be used.",
              };
            } else {
              contacts = [
                ...contacts.filter((c) => c.login !== result.contact.login),
                result.contact,
              ];
              preview = { kind: "idle" };
              draft = "";
              error = undefined;
            }
            render();
          }, "Couldn't add that contact."),
        ),
      );
      box.append(line);
    }
    return box;
  };

  const decide = (login: string, call: () => Promise<void>): void => {
    busy.add(login);
    requestError = undefined;
    render();
    const done = (failed: boolean): void => {
      busy.delete(login);
      if (disposed) return;
      if (failed) requestError = "Couldn't update that request.";
      render();
    };
    let pending: Promise<void>;
    try {
      pending = call();
    } catch {
      done(true);
      return;
    }
    pending.then(
      () => done(false),
      () => done(true),
    );
  };

  const requestsBlock = (): HTMLElement => {
    const box = el("div", "settings-rows");
    // No heading (and no box) when there is nothing to answer.
    if (requests.length === 0 && requestError === undefined) return box;
    box.append(el("div", "lbl", "Requests"));
    for (const r of requests) {
      const row = el("div", "settings-row");
      row.append(
        el("bdi", undefined, `@${clean(r.displayLogin)}`),
        el("span", undefined, " wants to connect"),
      );
      if (r.name !== undefined && clean(r.name) !== "") {
        row.append(el("bdi", "settings-note", clean(r.name)));
      }
      const inFlight = busy.has(r.login);
      const approve = button("Approve", () =>
        decide(r.login, () => api.collabApprove({ login: r.login })),
      );
      const decline = button(
        "Decline",
        () => decide(r.login, () => api.collabDecline({ login: r.login })),
        " settings-add--danger",
      );
      approve.disabled = inFlight;
      decline.disabled = inFlight;
      row.append(approve, decline);
      box.append(row);
    }
    if (requestError !== undefined)
      box.append(el("div", "settings-note settings-note--warning", requestError));
    return box;
  };

  /** Role choices in flight, so a re-render keeps the select on the choice. */
  const pendingRoles = new Map<string, string>();
  const setProjectRole = (c: Contact, key: string, role: Role | null): void => {
    const slot = `${c.login}\0${key}`;
    pendingRoles.set(slot, role ?? "");
    const clear = (): void => {
      pendingRoles.delete(slot);
      render();
    };
    run(async () => {
      try {
        await api.collabSetRole({ login: c.login, projectId: key, role });
      } finally {
        clear();
      }
    }, "Couldn't update that role.");
  };

  const projectsBlock = (c: Contact): HTMLElement => {
    const box = el("div", "settings-rows");
    if (projects.length === 0) box.append(el("div", "settings-note", "No projects."));
    for (const p of projects) {
      const row = el("div", "settings-row");
      row.append(el("bdi", undefined, clean(p.name)));
      const key = p.key;
      if (key === undefined) {
        row.append(el("span", "settings-note", "No git remote — rooms unavailable"));
        box.append(row);
        continue;
      }
      const current = pendingRoles.get(`${c.login}\0${key}`) ?? c.roles[key] ?? "";
      const select = el("select", "collab-control");
      select.setAttribute("aria-label", `Role for ${clean(p.name)}`);
      for (const [value, label] of ROLE_OPTIONS) {
        const option = el("option", undefined, label);
        option.value = value;
        select.append(option);
      }
      select.value = current;
      select.addEventListener("change", () =>
        setProjectRole(c, key, select.value === "" ? null : (select.value as Role)),
      );
      row.append(select);
      if (current === "agent-chat") {
        row.append(
          el(
            "span",
            "settings-note",
            `Let @${clean(c.displayLogin)}'s agents join rooms for ${clean(p.name)}`,
          ),
        );
      }
      box.append(row);
    }
    return box;
  };

  const contactsBlock = (): HTMLElement => {
    const box = el("div", "settings-rows");
    box.append(el("div", "lbl", "Contacts"));
    for (const login of [...group]) {
      if (!contacts.some((c) => c.login === login && c.state === "active")) group.delete(login);
    }
    if (calls !== undefined && group.size >= 2) {
      const row = el("div", "settings-row");
      const logins = [...group];
      row.append(
        button("Group voice call", () => calls.start(logins, "audio")),
        button("Group video call", () => calls.start(logins, "video")),
      );
      box.append(row);
    }
    for (const c of contacts) {
      const row = el("div", "settings-row");
      const online = presence[c.login] === "online";
      const dot = el(
        "span",
        online ? "collab-dot collab-dot--online" : "collab-dot",
        online ? "●" : "○",
      );
      dot.style.color = online ? "#2e9e4f" : "#8a8a8a";
      dot.setAttribute("role", "img");
      dot.setAttribute("aria-label", online ? "online" : "offline");
      row.append(dot);
      row.append(el("bdi", undefined, `@${clean(c.displayLogin)}`));
      if (c.name !== undefined && clean(c.name) !== "") {
        row.append(el("bdi", "settings-note", clean(c.name)));
      }
      row.append(el("span", "settings-note", stateLabel(c.state)));
      row.append(
        button("Remove", () => {
          if (!window.confirm(`Remove @${clean(c.displayLogin)} from your contacts?`)) return;
          run(() => api.collabRemoveContact({ login: c.login }), "Couldn't update that contact.");
        }),
        button(
          "Block",
          () => {
            const who = `@${clean(c.displayLogin)}`;
            if (
              !window.confirm(
                `Block ${who}? They won't be able to message, call or join your rooms.`,
              )
            )
              return;
            run(() => api.collabBlock({ login: c.login }), "Couldn't update that contact.");
          },
          " settings-add--danger",
        ),
      );
      if (c.state === "active" && calls !== undefined) {
        const pick = el("input", "call-pick");
        pick.type = "checkbox";
        pick.checked = group.has(c.login);
        pick.disabled = !pick.checked && group.size >= MAX_GROUP_OTHERS;
        pick.setAttribute("aria-label", `Include @${clean(c.displayLogin)} in a group call`);
        pick.addEventListener("change", () => {
          if (pick.checked) group.add(c.login);
          else group.delete(c.login);
          render();
        });
        row.prepend(pick);
        row.append(
          button("Call", () => calls.start([c.login], "audio")),
          button("Video", () => calls.start([c.login], "video")),
        );
      }
      if (c.state === "active") {
        row.append(
          button("Projects…", () => {
            if (projectsFor === c.login) {
              projectsFor = undefined;
              render();
              return;
            }
            projectsFor = c.login;
            projects = [];
            render();
            api
              .collabProjects()
              .then((list) => {
                if (disposed || projectsFor !== c.login) return;
                projects = list;
                render();
              })
              .catch(() => fail("Couldn't read projects."));
          }),
        );
      }
      box.append(row);
      if (c.state === "active" && projectsFor === c.login) box.append(projectsBlock(c));
    }
    return box;
  };

  function render(): void {
    if (disposed) return;
    const children: HTMLElement[] = [el("div", "lbl", "Collaboration"), statusLine()];
    if (error !== undefined)
      children.push(el("div", "settings-note settings-note--warning", error));
    children.push(requestsBlock(), inviteBlock(), addBlock(), contactsBlock());
    const hadFocus =
      root.contains(document.activeElement) && document.activeElement?.tagName === "INPUT";
    root.replaceChildren(...children);
    // A push mid-typing must not drop the caret out of the paste box.
    if (hadFocus) root.querySelector("input")?.focus();
  }

  const apply = (update: CollabUpdate): void => {
    if (disposed) return;
    if ("contacts" in update) contacts = update.contacts;
    else if ("requests" in update) requests = update.requests;
    else if ("presence" in update) presence = update.presence;
    else status = update;
    render();
  };

  api.onCollab(apply);
  render();
  api
    .collabStatus()
    .then(apply)
    .catch(() => fail("Couldn't read collaboration status."));
  api
    .collabContacts()
    .then((list) => apply({ contacts: list }))
    .catch(() => fail("Couldn't read contacts."));

  api
    .collabRequests()
    .then((list) => apply({ requests: list }))
    .catch(() => fail("Couldn't read requests."));

  // Opening the panel, then every minute while it is visible, asks for
  // presence: that is what triggers the on-demand dials to contacts.
  const refreshPresence = (): void => {
    if (disposed || document.hidden) return;
    api
      .collabPresence()
      .then((p) => apply({ presence: p }))
      .catch(() => {});
  };
  refreshPresence();
  const timer = setInterval(refreshPresence, PRESENCE_REFRESH_MS);

  return () => {
    disposed = true;
    clearInterval(timer);
  };
}
