// The fix room as a People-pane view (design/collab/beta2/fix-room.html, screen 6): it covers the
// PR thread's column until the Thread button puts the thread back. Header (members, agents),
// findings with their place and status, the room's stream and a box to post as you. Reads and
// posts go through `{ fix: team }`; the host's room id never reaches the renderer.
import type { FixRoomView } from "../src/core/fix-rooms.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { cleanText } from "./collab-text.js";
import { bdi } from "./collab-ui.js";
import { type FixApi, openConnectPicker } from "./fix-room-dialogs.js";
import { clock, el } from "./people-shared.js";
import { fixRoomHeader, groupTasks, whoIs } from "./room-view.js";

const T = () => MESSAGES.fixRoomUi(PRIMARY_LANGUAGE);
const POLL_MS = 5_000;

export type FixPaneOpts = {
  team: string;
  /** The PR thread's conversation and first message: who could still be added is asked there. */
  conv: string;
  root: string;
  /** The room as the People view last drew it (undefined: it went away). */
  view(): FixRoomView | undefined;
  me: string | undefined;
  fail(text: string): void;
  /** After a members change or a disconnect: the People view should read again. */
  changed(): void;
  /** The Thread button: the thread comes back. */
  onThread(): void;
};

export type FixPane = { el: HTMLElement; refresh(): void; dispose(): void };

/** A finding's title carries its place ("src/auth/session.ts:88"): split it out for the list. */
export function splitLoc(title: string): { title: string; loc?: string } {
  const m =
    /(?:^|[\s([])((?:[\w.@-]+\/)*[\w.@-]+\.[A-Za-z0-9]{1,8}(?::\d{1,6})?)(?=[\s)\].,;:]|$)/.exec(
      title,
    );
  const loc = m?.[1];
  if (loc === undefined) return { title };
  const rest = title
    .replace(loc, "")
    .replace(/\s*[·\-–—,:]\s*$/, "")
    .replace(/^\s*[·\-–—,:]\s*/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return { title: rest === "" ? title : rest, loc };
}

export function mountFixRoomPane(api: FixApi, o: FixPaneOpts): FixPane {
  const t = T();
  const box = el("section", "fixroom-pane");
  box.setAttribute("aria-label", t.roomButton);
  const head = el("div", "fixroom-panel-head");
  const findings = el("div", "fixroom-findings");
  const stream = el("div", "room-stream fixroom-stream");
  stream.setAttribute("role", "log");
  const input = el("textarea", "room-input");
  input.rows = 1;
  input.dir = "auto";
  input.placeholder = t.postAsYou;
  input.setAttribute("aria-label", t.postAsYou);
  const post = el("button", "people-btn people-btn--pri", t.post);
  post.type = "button";
  const err = el("div", "room-post-error");
  const composer = el("div", "room-composer");
  composer.append(input, post, err);
  box.append(head, findings, stream, composer);

  /** People the host could still add (a member of the chat with agent-chat on the project). */
  let candidates: string[] = [];
  let messages: Awaited<ReturnType<FixApi["roomsMessages"]>>["messages"] = [];
  let tasks: Awaited<ReturnType<FixApi["roomsTasks"]>>["tasks"] = [];
  let people: Awaited<ReturnType<FixApi["roomsMessages"]>>["people"] = [];
  let disposed = false;
  /** A closed room read from the copy kept while joined: when it was taken, or that none was. */
  let asOf: number | undefined;
  let notKept = false;

  const run = (p: Promise<unknown>): void => {
    p.then(
      () => {
        o.changed();
        paint();
      },
      () => o.fail(t.changeFailed),
    );
  };

  const readCandidates = (): void => {
    if (o.view()?.hosted !== true) return;
    api.fixroomOpenOptions({ conv: o.conv, root: o.root }).then(
      (res) => {
        if (disposed || "error" in res) return;
        candidates = res.members.filter((m) => m.role === "ok").map((m) => m.login);
        paint();
      },
      () => undefined,
    );
  };

  const findingRow = (task: (typeof tasks)[number]): HTMLElement => {
    const row = el("div", "fixroom-finding");
    const { title, loc } = splitLoc(cleanText(task.title, 160));
    const name = el("span", "fixroom-finding-title");
    name.dir = "auto";
    name.append(el("span", "fixroom-finding-num mono", `#${task.number}`), " ", title);
    row.append(name);
    if (loc !== undefined) row.append(el("span", "fixroom-finding-loc mono", loc));
    const human = task.human === true;
    const state = human ? "human" : task.blocked ? "blocked" : task.status;
    row.append(
      el("span", `fixroom-st fixroom-st--${state}`, t.taskStatus(task.status, task.blocked, human)),
    );
    return row;
  };

  const paint = (): void => {
    if (disposed) return;
    const view = o.view();
    if (view === undefined) {
      head.replaceChildren(el("div", "fixroom-note", t.closedLine));
      composer.remove();
      return;
    }
    head.replaceChildren(
      fixRoomHeader(view, {
        candidates: candidates.filter((c) => c !== view.host && !view.members.includes(c)),
        setMembers: (members) =>
          run(api.fixroomSetMembers({ team: o.team, members }).then(readCandidates)),
        disconnect: (sessionId) => run(api.fixroomDisconnect({ sessionId })),
        connectAgent: () =>
          openConnectPicker(api, {
            team: o.team,
            title: view.title,
            fail: o.fail,
            onConnected: o.changed,
          }),
        onThread: o.onThread,
      }),
    );
    // A closed room is read-only: no composer at all (a `display` rule would beat `hidden`).
    if (view.state === "closed") composer.remove();
    else if (!composer.isConnected) box.append(composer);
    findings.replaceChildren(el("div", "room-lbl", t.findings));
    const g = groupTasks(tasks);
    for (const task of [...g.doing, ...g.todo, ...g.done].sort((a, b) => a.number - b.number)) {
      findings.append(findingRow(task));
    }
    const near = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 60;
    stream.replaceChildren(
      ...(asOf !== undefined && asOf > 0 ? [el("div", "room-note", t.historyAsOf(asOf))] : []),
      ...(messages.length === 0
        ? [el("div", "room-note", notKept ? t.noHistoryKept : t.noMessages)]
        : messages.map((m) => {
            const who = whoIs(m.from, view.host, undefined, people, o.me);
            const row = el("div", "room-msg");
            const body = el("div", "room-msg-body");
            const h = el("div", "room-msg-head");
            h.append(bdi(who.label), el("span", "room-time mono", clock(m.at)));
            const text = el("div", "room-msg-text", cleanText(m.text, 8000));
            text.dir = "auto";
            body.append(h, text);
            row.append(body);
            return row;
          })),
    );
    if (near) stream.scrollTop = stream.scrollHeight;
  };

  const read = async (): Promise<void> => {
    const [m, tk] = await Promise.all([
      api.roomsMessages({ fix: o.team }),
      api.roomsTasks({ fix: o.team }),
    ]);
    if (disposed) return;
    messages = m.messages;
    tasks = tk.tasks;
    asOf = m.asOf;
    notKept = m.notKept === true;
    const known = new Map(people.map((p) => [p.name, p]));
    for (const p of [...m.people, ...tk.people]) known.set(p.name, p);
    people = [...known.values()];
    paint();
  };

  let sending = false;
  const send = (): void => {
    const text = input.value;
    if (sending || text.trim() === "") return;
    sending = true;
    post.disabled = true;
    err.textContent = "";
    api
      .roomsPost({ fix: o.team, text })
      .then(
        () => {
          input.value = "";
          return read();
        },
        () => {
          err.textContent = t.postFailed;
        },
      )
      .finally(() => {
        sending = false;
        post.disabled = false;
      });
  };
  post.addEventListener("click", send);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });

  paint();
  readCandidates();
  read().catch(() => {
    err.textContent = t.readFailed;
  });
  const timer = setInterval(() => {
    if (!box.isConnected) return;
    read().catch(() => undefined);
  }, POLL_MS);

  return {
    el: box,
    refresh: paint,
    dispose() {
      disposed = true;
      clearInterval(timer);
      box.remove();
    },
  };
}
