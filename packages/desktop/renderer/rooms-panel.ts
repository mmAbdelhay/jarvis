import type { Contact } from "@jarvis/core";
import type { RoomMessage, RoomTask } from "../src/core/rooms-api.js";
import type {
  RoomPerson,
  RoomStatus,
  RoomsListEntry,
  RoomsUpdate,
} from "../src/core/rooms-remote.js";
import type { RendererApi } from "../src/ipc.js";
import { watchContacts } from "./collab-contacts.js";

// The Rooms panel (A2 Task 2): each project's rooms, hosted here or joined on a contact's
// Jarvis, the selected room's messages and task board, and a "post as me" box.
//
// Room titles, member names and message text are other people's (and agents') writing: all of
// it is assigned with textContent, bidi/invisible marks are dropped, and list rows are capped.
// The post box and the new-room input are created once and never rebuilt, so a rooms:update
// push or a poll never drops what is being typed.

type Api = Pick<
  RendererApi,
  | "roomsList"
  | "roomsMessages"
  | "roomsTasks"
  | "roomsPost"
  | "roomsCreate"
  | "roomsJoin"
  | "roomsLeave"
  | "collabContacts"
  | "onRooms"
  | "onCollab"
>;

const DROP_PATTERN = /[\u{061C}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matches control code points to strip them, not an accidental escape.
const FOLD_PATTERN = /[\x00-\x1F\x7F-\x9F\s]+/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matches control code points to strip them, not an accidental escape.
const BODY_CONTROLS = /[\x00-\x08\x0B-\x1F\x7F-\x9F]/g;
const LIST_MAX = 60;
const POLL_MS = 5_000;
const MAX_POST = 8000;
const TITLE_MAX = 80;
const OFFLINE_BANNER = "Host offline — showing saved history";

/** One line for a list row: controls folded, bidi dropped, capped with an ellipsis. */
function line(raw: string, max = LIST_MAX): string {
  const folded = raw.replace(DROP_PATTERN, "").replace(FOLD_PATTERN, " ").trim();
  const chars = [...folded];
  return chars.length <= max ? folded : `${chars.slice(0, max - 1).join("")}…`;
}

/** Full message text for the detail view: newlines and tabs kept, other controls and bidi gone. */
function body(raw: string): string {
  return raw.replace(DROP_PATTERN, "").replace(BODY_CONTROLS, "");
}

/** R-A2-1 names: `host.user` is the hosting Jarvis's person and `host.<agent>` its agents; a
 *  contact's person and agent are resolved by the daemon (memberName(), which may hash) into
 *  `people`. `host` is set when viewing a contact's room (its members then read `@host` and
 *  `@host's agent`); `me` is our person's member name there. Anything else shows raw. */
export function displayName(
  sender: string,
  host: string | undefined,
  me?: string,
  people: readonly RoomPerson[] = [],
): string {
  if (me !== undefined && sender === me) return "me";
  if (sender === "host.user") return host === undefined ? "me" : `@${line(host, 40)}`;
  // A login never contains a dot, so only the host's own agents are named `host.<id>`.
  if (host !== undefined && sender.startsWith("host.")) return `@${line(host, 40)}'s agent`;
  const p = people.find((x) => x.name === sender);
  if (p !== undefined) {
    const who = `@${line(p.login, 40)}`;
    return p.kind === "user" ? who : `${who} (agent)`;
  }
  return sender;
}

function notAllowedBanner(host: string): string {
  return `You no longer have access to @${line(host, 40)}'s rooms for this project`;
}

function ago(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const m = Math.max(0, Math.round((Date.now() - t) / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

function clock(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** An IPC rejection's own text, without Electron's "Error invoking remote method" wrapper. */
function reason(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : "";
  const text = raw.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");
  return text === "" ? fallback : line(text, 300);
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

type Selected = { projectKey: string; host?: string; roomId: string; title: string };
const draftKey = (sel: Selected): string => `${sel.host ?? ""}\n${sel.roomId}`;

export function renderRoomsPanel(root: HTMLElement, api: Api): () => void {
  let disposed = false;
  let rooms: RoomsListEntry[] | undefined;
  let contacts: Contact[] = [];
  let projectKey: string | undefined;
  let error: string | undefined;
  let selected: Selected | undefined;
  let messages: RoomMessage[] = [];
  let tasks: RoomTask[] = [];
  let people: RoomPerson[] = [];
  // What was typed per room ("host\nroomId"), so switching rooms never carries a draft across.
  const drafts = new Map<string, string>();
  let detailStatus: { stale: boolean; status: RoomStatus } = { stale: false, status: "ready" };
  let showTasks = false;
  let sending = false;
  let polling = false;

  // Fixed layout: only listBox and detailBox are rebuilt.
  const head = el("div", "lbl", "Rooms");
  const errorLine = el("div", "settings-note settings-note--warning");
  const projectRow = el("div", "settings-row rooms-project");
  const projectSelect = el("select", "collab-control");
  projectRow.append(el("span", "settings-note", "Project"), projectSelect);
  const listBox = el("div", "rooms-list");
  const createBox = el("div", "settings-row rooms-create");
  const titleInput = el("input", "collab-control");
  titleInput.type = "text";
  titleInput.maxLength = TITLE_MAX;
  titleInput.placeholder = "Room title";
  createBox.append(
    titleInput,
    button("New room…", () => create()),
  );
  const detailBox = el("div", "rooms-detail");
  const post = el("div", "rooms-post");
  const postBox = el("textarea", "collab-control");
  postBox.rows = 2;
  postBox.placeholder = "post as me…";
  const sendButton = button("Send", () => send());
  const postError = el("div", "settings-note settings-note--warning rooms-post-error");
  post.append(postBox, sendButton, postError);
  root.replaceChildren(head, errorLine, projectRow, listBox, detailBox, post);

  const fail = (text: string): void => {
    if (disposed) return;
    error = text;
    render();
  };

  projectSelect.addEventListener("change", () => {
    projectKey = projectSelect.value;
    select(undefined);
  });

  const entry = (): RoomsListEntry | undefined => rooms?.find((r) => r.key === projectKey);
  const meFor = (host: string | undefined): string | undefined =>
    host === undefined ? undefined : entry()?.remote.find((r) => r.host === host)?.me;

  function roomRow(sel: Selected, meta: string, closed: boolean): HTMLElement {
    const row = el("div", "settings-row rooms-room");
    const on = selected?.roomId === sel.roomId && selected.host === sel.host;
    if (on) row.classList.add("rooms-room--on");
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.append(el("span", "rooms-dot", closed ? "○" : "●"));
    const title = el(
      "bdi",
      "rooms-room-title",
      line(sel.title === "" ? sel.roomId.slice(0, 8) : sel.title),
    );
    row.append(title);
    if (meta !== "") row.append(el("span", "settings-note", meta));
    const open = (): void => select(sel);
    row.addEventListener("click", open);
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter") open();
    });
    return row;
  }

  function renderList(): void {
    const children: HTMLElement[] = [];
    if (rooms === undefined) {
      children.push(el("span", "settings-note", "Loading…"));
    } else if (rooms.length === 0) {
      children.push(el("span", "settings-note", "No projects with a git remote yet."));
    }
    const e = entry();
    if (e !== undefined) {
      children.push(el("div", "settings-note rooms-group", "Hosted by me"));
      const hosted = e.hosted?.rooms ?? [];
      if (hosted.length === 0) children.push(el("span", "settings-note", "No rooms yet."));
      const members = e.hosted?.members.length ?? 0;
      for (const r of hosted) {
        const meta = `${members} member${members === 1 ? "" : "s"} · last msg ${ago(r.lastActivity)}`;
        children.push(
          roomRow({ projectKey: e.key, roomId: r.id, title: r.title }, meta, r.closed !== null),
        );
      }
      for (const remote of e.remote) {
        const group = el("div", "settings-row rooms-group");
        group.append(
          el("bdi", undefined, `@${line(remote.host, 40)}'s rooms`),
          el("span", `rooms-status rooms-status--${remote.status}`, `● ${remote.status}`),
          button("Leave", () =>
            act(() => api.roomsLeave({ projectKey: e.key, host: remote.host }), "Couldn't leave."),
          ),
        );
        children.push(group);
        if (remote.status === "host-offline") {
          children.push(el("div", "settings-note settings-note--warning", OFFLINE_BANNER));
        } else if (remote.status === "not-allowed") {
          children.push(
            el("div", "settings-note settings-note--warning", notAllowedBanner(remote.host)),
          );
        }
        if (remote.restartAgents) {
          children.push(el("div", "settings-note", "restart agent to pick up room changes"));
        }
        for (const r of remote.rooms) {
          children.push(
            roomRow(
              { projectKey: e.key, host: remote.host, roomId: r.id, title: r.title },
              `last msg ${ago(r.lastActivity)}`,
              r.closed,
            ),
          );
        }
      }
      const joined = new Set(e.remote.map((r) => r.host.toLowerCase()));
      for (const c of contacts) {
        if (c.state !== "active" || joined.has(c.login.toLowerCase())) continue;
        children.push(
          button(`Join @${line(c.displayLogin, 40)}'s rooms`, () =>
            act(async () => {
              const out = await api.roomsJoin({ projectKey: e.key, host: c.login });
              if (!out.ok) fail(`Couldn't join: ${out.reason}.`);
            }, "Couldn't join."),
          ),
        );
      }
    }
    listBox.replaceChildren(...children);
    createBox.hidden = e === undefined;
    if (e !== undefined) listBox.append(createBox);
  }

  function renderDetail(): void {
    const sel = selected;
    post.hidden = sel === undefined;
    if (sel === undefined) {
      detailBox.replaceChildren();
      return;
    }
    const top = el("div", "settings-row");
    top.append(
      el("bdi", "rooms-detail-title", line(sel.title === "" ? sel.roomId.slice(0, 8) : sel.title)),
    );
    top.append(
      button(`Tasks (${tasks.length})`, () => {
        showTasks = !showTasks;
        renderDetail();
      }),
    );
    const children: HTMLElement[] = [top];
    if (detailStatus.status === "not-allowed" && sel.host !== undefined) {
      children.push(el("div", "settings-note settings-note--warning", notAllowedBanner(sel.host)));
    } else if (detailStatus.stale) {
      children.push(el("div", "settings-note settings-note--warning", OFFLINE_BANNER));
    }
    if (showTasks) {
      const board = el("div", "rooms-tasks");
      if (tasks.length === 0) board.append(el("span", "settings-note", "No tasks."));
      for (const t of tasks) {
        const holder =
          t.holder === undefined
            ? ""
            : ` · ${displayName(t.holder, sel.host, meFor(sel.host), people)}`;
        board.append(
          el(
            "div",
            "rooms-task",
            `#${t.number} [${t.status}${t.blocked ? ", blocked" : ""}] ${line(t.title, 200)}${holder}`,
          ),
        );
      }
      children.push(board);
    }
    const list = el("div", "rooms-messages");
    if (messages.length === 0) list.append(el("span", "settings-note", "No messages yet."));
    const me = meFor(sel.host);
    for (const m of messages) {
      const row = el("div", "rooms-message");
      row.append(
        el(
          "span",
          "rooms-message-meta",
          `[${clock(m.at)}] ${displayName(m.from, sel.host, me, people)}: `,
        ),
        el("bdi", "rooms-message-text", body(m.text)),
      );
      list.append(row);
    }
    children.push(list);
    detailBox.replaceChildren(...children);
  }

  function render(): void {
    if (disposed) return;
    errorLine.textContent = error ?? "";
    errorLine.hidden = error === undefined;
    const keys = (rooms ?? []).map((r) => r.key);
    if (projectKey === undefined || !keys.includes(projectKey)) projectKey = keys[0];
    projectSelect.replaceChildren(
      ...(rooms ?? []).map((r) => {
        const o = el("option", undefined, `${line(r.project, 40)} — ${r.key}`);
        o.value = r.key;
        return o;
      }),
    );
    if (projectKey !== undefined) projectSelect.value = projectKey;
    projectRow.hidden = (rooms ?? []).length === 0;
    renderList();
    renderDetail();
  }

  function act(action: () => Promise<unknown>, message: string): void {
    error = undefined;
    render();
    action()
      .then(() => api.roomsList().then(apply))
      .catch((e: unknown) => fail(reason(e, message)));
  }

  async function load(sel: Selected, since: number): Promise<void> {
    const where = {
      projectKey: sel.projectKey,
      ...(sel.host === undefined ? {} : { host: sel.host }),
      roomId: sel.roomId,
    };
    const [m, t] = await Promise.all([
      api.roomsMessages(since === 0 ? where : { ...where, since }),
      api.roomsTasks(where),
    ]);
    if (disposed || selected !== sel) return;
    const last = messages.at(-1)?.seq ?? 0;
    messages = since === 0 ? m.messages : [...messages, ...m.messages.filter((x) => x.seq > last)];
    tasks = t.tasks;
    const known = new Map(people.map((p) => [p.name, p]));
    for (const p of [...m.people, ...t.people]) known.set(p.name, p);
    people = [...known.values()].slice(-200);
    detailStatus = { stale: m.stale, status: m.status };
    renderDetail();
  }

  function select(sel: Selected | undefined): void {
    if (selected !== undefined) {
      const text = postBox.value;
      if (text === "") drafts.delete(draftKey(selected));
      else drafts.set(draftKey(selected), text);
    }
    selected = sel;
    postBox.value = sel === undefined ? "" : (drafts.get(draftKey(sel)) ?? "");
    messages = [];
    tasks = [];
    people = [];
    detailStatus = { stale: false, status: "ready" };
    postError.textContent = "";
    render();
    if (sel !== undefined) {
      load(sel, 0).catch((e: unknown) => fail(reason(e, "Couldn't read the room.")));
    }
  }

  function create(): void {
    const key = projectKey;
    const title = titleInput.value.trim();
    if (key === undefined || title === "") {
      fail("Give the room a title.");
      return;
    }
    error = undefined;
    api
      .roomsCreate({ projectKey: key, title })
      .then(async ({ roomId }) => {
        titleInput.value = "";
        apply(await api.roomsList());
        select({ projectKey: key, roomId, title });
      })
      .catch((e: unknown) => fail(reason(e, "Couldn't create the room.")));
  }

  function send(): void {
    const sel = selected;
    if (sel === undefined || sending) return;
    const text = postBox.value;
    if (text.trim() === "") return;
    if (text.length > MAX_POST) {
      postError.textContent = `Messages are at most ${MAX_POST} characters.`;
      return;
    }
    sending = true;
    sendButton.disabled = true;
    postError.textContent = "";
    api
      .roomsPost({
        projectKey: sel.projectKey,
        ...(sel.host === undefined ? {} : { host: sel.host }),
        roomId: sel.roomId,
        text,
      })
      .then(() => {
        if (selected === sel && postBox.value === text) postBox.value = "";
        else if (drafts.get(draftKey(sel)) === text) drafts.delete(draftKey(sel));
        return load(sel, messages.at(-1)?.seq ?? 0);
      })
      .catch((e: unknown) => {
        // Nothing is queued: the text stays in the box for another try.
        postError.textContent = reason(e, "Couldn't send.");
      })
      .finally(() => {
        sending = false;
        sendButton.disabled = false;
      });
  }
  postBox.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
  });

  const apply = (update: RoomsUpdate): void => {
    if (disposed) return;
    rooms = update.rooms;
    render();
  };

  api.onRooms(apply);
  render();
  api
    .roomsList()
    .then(apply)
    .catch(() => fail("Couldn't read rooms."));
  // Contacts are read again on every collab push and whenever the panel comes into view: at
  // startup collab may not be ready yet, and a contact added later must get its Join button.
  const stopContacts = watchContacts(root, api, (list) => {
    if (disposed) return;
    contacts = list;
    render();
  });

  // No socket to the room: the selected room is read again every few seconds while visible.
  const timer = setInterval(() => {
    const sel = selected;
    if (disposed || polling || sel === undefined || document.hidden) return;
    polling = true;
    load(sel, messages.at(-1)?.seq ?? 0)
      .catch(() => undefined)
      .finally(() => {
        polling = false;
      });
  }, POLL_MS);

  return () => {
    disposed = true;
    stopContacts();
    clearInterval(timer);
  };
}
