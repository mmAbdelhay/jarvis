// Settings → Phone access → "Build your phone". One press takes the suggestions; choosing by hand
// is the same page opened up. What is saved goes with the next sync, after a yes on the phone.
import type {
  PartUse,
  PartsChoices,
  PartsFound,
  PartsView,
  PhoneGuide,
  PhonePack,
  PhonePart,
} from "@jarvis/wire";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { button, check, el, note, toggled, warning } from "./phone-parts-ui.js";

const ui = () => MESSAGES.builderUi(PRIMARY_LANGUAGE);

/** Download sizes of the packs, in MB, rounded: a guide for choosing, not a promise. */
const PACK_MB: Record<PhonePack, number> = {
  php: 276,
  go: 114,
  browser: 366,
  editor: 173,
  copilot: 183,
  codex: 154,
};

type Draft = {
  accounts: string[];
  projects: string[];
  found?: PartsFound;
  ticked: string[];
  guides: Record<string, PhoneGuide>;
  /** What the accounts' AI named in this window. */
  asked?: PhonePart[];
};

const suggestedByAi = (part: PhonePart) => part.uses.every((use) => use.reason !== undefined);
const goes = (part: PhonePart) => part.kind === "ready" || part.kind === "own";
const nameOf = (part: PhonePart): string =>
  part.kind === "ready" ? ui().packs[part.pack] : part.kind === "own" ? part.package.name : part.id;

const unique = (names: string[]) => [...new Set(names)];
const whose = (use: PartUse): string =>
  use.by === "project"
    ? use.project
    : use.by === "skill" || use.by === "tool"
      ? use.name
      : use.account;

/** "shop-api, release-notes and 3 more": enough to recognise why. */
function reasons(part: PhonePart): string {
  const names = unique(part.uses.map(whose));
  return names.length <= 3
    ? names.join(", ")
    : `${names.slice(0, 3).join(", ")} +${names.length - 3}`;
}

export function renderPhoneBuilder(
  host: HTMLElement,
  saved: (accounts: readonly string[]) => void,
): Promise<void> {
  const text = ui();
  let view: PartsView;

  const card = (...children: (Node | string)[]) => {
    const box = el("div", "phone-card phone-setup phone-builder");
    box.append(el("div", "phone-card-name", text.title), ...children);
    host.replaceChildren(box);
    return box;
  };
  const primary = (label: string, press: () => void) => {
    const node = button(label, press);
    node.classList.add("primary");
    return node;
  };
  const row = (...children: Node[]) => {
    const line = el("div", "phone-secret-row");
    line.append(...children);
    return line;
  };

  const fresh = (): Draft => ({
    accounts: view.saved?.accounts ?? view.accounts.map((account) => account.id),
    projects:
      view.saved?.projects ??
      view.projects.filter((entry) => entry.held).map((entry) => entry.name),
    ticked: view.saved?.ticked ?? [],
    guides: view.saved?.guides ?? {},
  });

  /** Asks again with the ticks as they are, so the guides speak of what really goes. */
  async function look(draft: Draft, ticked?: string[]): Promise<Draft> {
    const { accounts, projects } = draft;
    const found = await window.jarvis.partsFind({
      accounts,
      projects,
      ...(ticked === undefined ? {} : { ticked }),
      ...(draft.asked === undefined ? {} : { extra: draft.asked }),
    });
    const known = new Set(view.saved?.parts.map((part) => part.id));
    const suggested = found.parts
      .filter(
        (part) =>
          goes(part) &&
          (view.saved?.ticked.includes(part.id) || (!known.has(part.id) && !suggestedByAi(part))),
      )
      .map((part) => part.id);
    const guides = Object.fromEntries(
      Object.entries(found.guides).map(([id, { guide }]) => {
        // What was typed in this window and not saved yet wins as well.
        const typed = new Map(
          (draft.guides[id]?.lines ?? [])
            .filter((line) => line.edited)
            .map((line) => [line.id, line]),
        );
        return [id, { lines: guide.lines.map((line) => typed.get(line.id) ?? { ...line }) }];
      }),
    );
    return { ...draft, found, ticked: ticked ?? suggested, guides };
  }

  function working(): void {
    const line = note(text.looking);
    line.setAttribute("role", "status");
    card(line);
  }
  function attempt(work: () => Promise<void>, back: (problem: HTMLElement) => void): void {
    working();
    void work().catch(() => back(warning(text.failed)));
  }

  async function send(draft: Draft): Promise<"ok" | "secret"> {
    const choices: PartsChoices = {
      accounts: draft.accounts,
      projects: draft.projects,
      parts: draft.found?.parts ?? [],
      ticked: draft.ticked,
      guides: draft.guides,
    };
    const answer = await window.jarvis.partsSave(choices);
    if (!answer.ok && answer.reason === "secret") return "secret";
    if (!answer.ok) throw new Error(answer.reason);
    view = { ...view, saved: choices };
    saved(choices.accounts);
    return "ok";
  }

  function start(draft: Draft, problem?: HTMLElement): void {
    const box = card(note(text.intro), ...(problem ? [problem] : []));
    const quick = primary(text.quick, () =>
      attempt(
        async () => {
          const next = await look(draft);
          if ((await send(next)) === "secret") choose(next, warning(text.secret));
          else done();
        },
        (why) => start(draft, why),
      ),
    );
    const own = button(text.choose, () =>
      attempt(
        async () => choose(await look(draft)),
        (why) => start(draft, why),
      ),
    );
    const allow = () => {
      quick.disabled = own.disabled = draft.accounts.length === 0;
    };
    box.append(el("div", "lbl", text.accounts));
    const accounts = el("div", "phone-setup-parts");
    for (const { id } of view.accounts) {
      accounts.append(
        check(el("bdi", "", id), draft.accounts.includes(id), (on) => {
          draft.accounts = toggled(draft.accounts, id, on);
          allow();
        }),
      );
    }
    box.append(accounts, el("div", "lbl", text.projects));
    const projects = el("div", "phone-setup-parts");
    for (const { name, held } of view.projects) {
      const line = check(el("bdi", "", name), held && draft.projects.includes(name), (on) => {
        draft.projects = toggled(draft.projects, name, on);
      });
      if (!held) {
        (line.querySelector("input") as HTMLInputElement).disabled = true;
        line.append(el("span", "settings-note", text.live));
      }
      projects.append(line);
    }
    box.append(projects, row(quick, own));
    allow();
  }

  function choose(draft: Draft, problem?: HTMLElement): void {
    const found = draft.found as PartsFound;
    const box = card(...(problem ? [problem] : []));
    const size = el("div", "phone-builder-size");
    size.setAttribute("role", "status");
    const total = () => {
      const going = found.parts.filter((part) => draft.ticked.includes(part.id));
      const mb = going.reduce((n, part) => n + (part.kind === "ready" ? PACK_MB[part.pack] : 0), 0);
      size.textContent = text.size(mb, going.filter((part) => part.kind === "own").length);
    };
    const partRow = (part: PhonePart) => {
      const label = el("span", "phone-builder-part");
      const ai = suggestedByAi(part);
      label.append(el("bdi", "", nameOf(part)), el("span", "settings-note", reasons(part)));
      if (ai) label.append(el("bdi", "settings-note", part.uses[0]?.reason ?? ""));
      // What an AI only guesses is not said to break anything.
      const skills = ai
        ? []
        : unique(part.uses.flatMap((use) => (use.by === "skill" ? [use.name] : [])));
      const loss = el("span", "settings-note settings-note--warning");
      const say = (on: boolean) => {
        loss.textContent = on || skills.length === 0 ? "" : text.stops(skills.length);
      };
      say(draft.ticked.includes(part.id));
      const line = check(label, draft.ticked.includes(part.id), (on) => {
        draft.ticked = toggled(draft.ticked, part.id, on);
        say(on);
        total();
        void look(draft, draft.ticked).then(
          (next) => {
            draft.guides = next.guides;
            guides.replaceChildren(...guideCards(draft));
          },
          () => undefined,
        );
      });
      line.append(
        el("span", "phone-tag", part.kind === "ready" ? text.ready : text.own),
        ...(ai ? [el("span", "phone-tag", text.byAi)] : []),
        ...(view.saved && found.fresh.includes(part.id)
          ? [el("span", "phone-tag phone-tag--on", text.fresh)]
          : []),
        loss,
      );
      return line;
    };
    const can = found.parts.filter(goes);
    const byProject = (part: PhonePart) =>
      part.uses.some((use) => use.by === "project" || use.by === "account");
    for (const [title, parts] of [
      [text.groups.project, can.filter((part) => !suggestedByAi(part) && byProject(part))],
      [text.groups.skill, can.filter((part) => !suggestedByAi(part) && !byProject(part))],
      [text.suggested, can.filter(suggestedByAi)],
    ] as const) {
      if (parts.length > 0) box.append(el("div", "lbl", title), ...parts.map(partRow));
    }
    if (can.length === 0) box.append(note(text.nothing));
    const ask = askCard(draft);
    if (ask) box.append(ask.node);

    const cannot = found.parts.filter((part) => !goes(part));
    if (cannot.length > 0) {
      const closed = el("details", "phone-setup-left");
      const head = el("summary", "", `${text.cannot} (${cannot.length})`);
      const list = el("ul", "phone-refused");
      for (const part of cannot) {
        const why = part.kind === "impossible" ? text[part.why] : text.docker;
        list.append(el("li", "", `${why} (${reasons(part)})`));
      }
      closed.append(head, list);
      box.append(closed);
    }

    const guides = el("div", "phone-builder-guides");
    guides.append(...guideCards(draft));
    box.append(el("div", "lbl", text.guides), note(text.guidesNote), guides, size);
    box.append(
      row(
        primary(text.send, () =>
          attempt(
            async () => {
              ask?.stop();
              if ((await send(draft)) === "secret") choose(draft, warning(text.secret));
              else done();
            },
            (why) => choose(draft, why),
          ),
        ),
        button(text.back, () => {
          ask?.stop();
          if (view.saved) done();
          else start(draft);
        }),
      ),
    );
    total();
  }

  /** The optional second look: nothing is asked until this is pressed. */
  function askCard(draft: Draft) {
    const names = view.accounts
      .filter(({ id, cli }) => cli === "claude" && draft.accounts.includes(id))
      .map(({ id }) => id);
    if (names.length === 0) return undefined;
    const node = el("div", "phone-builder-ask");
    let running = false;
    const stop = () => {
      if (running) void window.jarvis.partsCancel();
    };
    const offer = (...lines: Node[]) =>
      node.replaceChildren(
        ...lines,
        row(button(text.ask(names.join(", ")), press)),
        note(text.askNote),
      );
    async function press(): Promise<void> {
      running = true;
      const status = note(text.asking);
      status.setAttribute("role", "status");
      node.replaceChildren(status, row(button(text.cancelAsk, stop)));
      try {
        const answer = await window.jarvis.partsAsk({
          accounts: draft.accounts,
          projects: draft.projects,
        });
        running = false;
        // The person has moved on.
        if (!node.isConnected) return;
        const lines = answer.accounts
          .filter((account) => account.state !== "ok")
          .map(({ id, state }) => note(text.askState[state](id)));
        const known = new Set(draft.found?.parts.map((part) => part.id));
        const fresh = answer.parts.filter((part) => !known.has(part.id));
        if (fresh.length === 0) {
          offer(...(lines.length > 0 ? lines : [note(text.none)]));
          return;
        }
        draft.asked = [...(draft.asked ?? []), ...fresh];
        const next = await look(draft, draft.ticked);
        if (!node.isConnected) return;
        const news = el("div", "phone-builder-news");
        news.setAttribute("role", "status");
        news.append(note(text.added(fresh.length)), ...lines);
        choose(next, news);
      } catch {
        running = false;
        offer(warning(text.failed));
      }
    }
    offer();
    return { node, stop };
  }

  function guideCards(draft: Draft): HTMLElement[] {
    return draft.accounts.map((id) => {
      const box = el("details", "phone-setup-left");
      box.append(el("summary", "", id));
      const written = draft.found?.guides[id]?.guide.lines ?? [];
      let heading: string | undefined;
      for (const line of draft.guides[id]?.lines ?? []) {
        const field = el("label", "phone-builder-line");
        const title = line.skill ?? text.general;
        const head = el("span", "settings-note", title);
        head.classList.toggle("sr-only", title === heading);
        heading = title;
        const area = document.createElement("textarea");
        area.value = line.text;
        area.rows = Math.min(6, Math.ceil(line.text.length / 90) + 1);
        area.maxLength = 2_000;
        const mine = el("span", "phone-tag", text.edited);
        const undo = button(text.undo, () => {
          const first = written.find((entry) => entry.id === line.id && entry.edited !== true);
          if (first) line.text = area.value = first.text;
          delete line.edited;
          show();
        });
        const foot = row(mine, undo);
        const show = () => {
          foot.hidden = line.edited !== true;
          undo.hidden =
            line.edited !== true || !written.some((e) => e.id === line.id && e.edited !== true);
        };
        area.addEventListener("input", () => {
          line.text = area.value;
          line.edited = true;
          show();
        });
        show();
        field.append(head, area);
        box.append(field, foot);
      }
      return box;
    });
  }

  function done(news?: string): void {
    const choices = view.saved as PartsChoices;
    card(
      note(text.sent),
      note(text.summary(choices.ticked.length, Object.keys(choices.guides).length)),
      ...(news === undefined ? [] : [note(news)]),
      row(
        button(text.again, () =>
          attempt(
            async () => {
              const next = await look(fresh());
              const count =
                (next.found?.fresh.length ?? 0) +
                Object.values(next.found?.guides ?? {}).reduce((n, g) => n + g.changes.length, 0);
              if (count === 0) done(text.none);
              else {
                const news = note(text.changed(count));
                news.setAttribute("role", "status");
                choose(next, news);
              }
            },
            () => done(text.failed),
          ),
        ),
        button(text.change, () => start(fresh())),
      ),
    );
  }

  return window.jarvis.partsView().then(
    (first) => {
      view = first;
      if (view.saved === null) start(fresh());
      else done();
    },
    () => void card(warning(text.failed)),
  );
}
