// Settings → Phone access → "Set up a phone": the assistant puts the image together with the person,
// the laptop builds it and sends it over the charging cable. The talk and the list live here; what
// is built and sent lives in the core, so closing Settings stops nothing.
import type {
  PartsChoices,
  PartsView,
  PhoneImagePart,
  PhonePack,
  PhonePart,
  PhonePartState,
  PhoneSetupView,
  PhoneTalkLine,
} from "@jarvis/wire";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { goes, nameOf, reasons, suggestedByAi } from "./phone-builder.js";
import { type GuideDraft, guideCards } from "./phone-guide-cards.js";
import { encodeQr, qrToCanvas } from "./vendor/qr.js";
import { button, check, el, note, toggled, warning } from "./phone-parts-ui.js";

const ui = () => MESSAGES.assistantUi(PRIMARY_LANGUAGE);
const builder = () => MESSAGES.builderUi(PRIMARY_LANGUAGE);

const EVERY_MS = 1_000;
/** Every release with its APK, betas too. */
const APP_PAGE = "https://github.com/mmAbdelhay/jarvis/releases";
const mb = (bytes: number) => Math.round(bytes / 1e6);

type Line = PhoneTalkLine & { chips?: string[]; retry?: true };
type Talk = GuideDraft & {
  projects: string[];
  /** The Claude account that talks; undefined: by hand. */
  through?: string;
  list: PhonePart[];
  lines: Line[];
  thinking: boolean;
};
type Step = 0 | 1 | 2 | 3 | 4;

/** Kept while the window lives: Settings is drawn anew each time it opens. */
let kept: Talk | undefined;
let changing = false;
/** The phone that is ready has been seen: the next one may come. */
let another = false;
export function forgetTalk(): void {
  kept = undefined;
  changing = false;
  another = false;
}

const packOf = (part: PhonePart): PhonePack | undefined =>
  part.kind === "ready" ? part.pack : undefined;
const packPart = (pack: PhonePack): PhonePart => ({
  id: `pack:${pack}`,
  kind: "ready",
  pack,
  uses: [],
});

/** Where the core is: the talk is step 0 until something was built. */
export function stepOf(view: PhoneSetupView, talking: boolean): Step {
  if (view.send?.step === "ready") return talking ? 0 : 4;
  if (view.send !== undefined && view.send.step !== "stopped") return 3;
  if (view.build.running) return 1;
  if (talking || view.build.parts.length === 0) return 0;
  return view.build.parts.every(({ state }) => state.state === "ready") ? 2 : 1;
}

export async function renderPhoneAssistant(
  host: HTMLElement,
  first: PhoneSetupView,
  saved: (accounts: readonly string[]) => void,
): Promise<void> {
  const text = ui();
  const parts: PartsView = await window.jarvis.partsView();
  let view = first;
  let drawn = "";

  const card = el("div", "phone-card phone-setup phone-assistant");
  const steps = el("ol", "phone-assistant-steps");
  const body = el("div", "phone-assistant-body");
  const problem = el("div", "");
  card.append(el("div", "phone-card-name", text.title), steps, problem, body);
  host.replaceChildren(card);

  const primary = (label: string, press: () => void) => {
    const node = button(label, press);
    node.classList.add("phone-level--primary");
    return node;
  };
  const actions = (...children: Node[]) => {
    const line = el("div", "phone-work-actions");
    line.append(...children);
    return line;
  };
  const failed = () => problem.replaceChildren(warning(builder().failed));
  /** Presses that change the core: shown at once, not at the next look. */
  const act = (work: () => Promise<unknown>) => {
    problem.replaceChildren();
    void work().then(refresh, failed);
  };

  const catalogOf = (name: PhoneImagePart["name"]) =>
    view.catalog.find((entry) => entry.name === name);

  // ---- Talk ---------------------------------------------------------------------------------

  const ticked = (talk: Talk) => talk.list.map((part) => part.id);

  async function guidesFor(talk: Talk): Promise<void> {
    const found = await window.jarvis.partsFind({
      accounts: talk.accounts,
      projects: talk.projects,
      ticked: ticked(talk),
      extra: talk.list.filter((part) => part.uses.length > 0 && suggestedByAi(part)),
    });
    const guides = Object.fromEntries(
      Object.entries(found.guides).map(([id, { guide }]) => {
        const typed = new Map(
          (talk.guides[id]?.lines ?? []).filter((l) => l.edited).map((l) => [l.id, l]),
        );
        return [id, { lines: guide.lines.map((line) => typed.get(line.id) ?? { ...line }) }];
      }),
    );
    Object.assign(talk, { found, guides });
  }

  function start(): void {
    const claude = parts.accounts.filter(({ cli }) => cli === "claude").map(({ id }) => id);
    const talk: Talk = {
      accounts: parts.saved?.accounts ?? parts.accounts.map(({ id }) => id),
      projects:
        parts.saved?.projects ?? parts.projects.filter(({ held }) => held).map(({ name }) => name),
      ...(claude[0] === undefined ? {} : { through: claude[0] }),
      guides: parts.saved?.guides ?? {},
      list: [],
      lines: [],
      thinking: false,
    };
    const go = primary(text.begin, () => {
      go.disabled = true;
      go.textContent = builder().looking;
      problem.replaceChildren();
      void (async () => {
        const found = await window.jarvis.partsFind({
          accounts: talk.accounts,
          projects: talk.projects,
        });
        const before = new Set(parts.saved?.ticked);
        const known = new Set(parts.saved?.parts.map(({ id }) => id));
        talk.list = found.parts.filter(
          (part) =>
            goes(part) && (before.has(part.id) || (!known.has(part.id) && !suggestedByAi(part))),
        );
        talk.lines.push({
          me: false,
          text: text.read(talk.accounts.length, talk.projects.length),
        });
        const cannot = found.parts.filter((part) => part.kind === "impossible");
        if (cannot.length > 0) {
          const names = [...new Set(cannot.map(reasons))].join(", ");
          talk.lines.push({ me: false, text: text.cannot(names) });
        }
        await guidesFor(talk);
        kept = talk;
        if (talk.through === undefined) talk.lines.push({ me: false, text: text.byHand });
        else void ask(talk);
        draw(true);
      })().catch(() => {
        failed();
        start();
      });
    });
    const accounts = el("div", "phone-setup-parts");
    for (const { id } of parts.accounts) {
      accounts.append(
        check(el("bdi", "", id), talk.accounts.includes(id), (on) => {
          talk.accounts = toggled(talk.accounts, id, on);
          go.disabled = talk.accounts.length === 0;
        }),
      );
    }
    go.disabled = talk.accounts.length === 0;
    const projects = el("div", "phone-setup-parts");
    for (const { name, held } of parts.projects) {
      const line = check(el("bdi", "", name), held && talk.projects.includes(name), (on) => {
        talk.projects = toggled(talk.projects, name, on);
      });
      if (!held) {
        (line.querySelector("input") as HTMLInputElement).disabled = true;
        line.append(el("span", "settings-note", builder().live));
      }
      projects.append(line);
    }
    const through = el("label", "phone-secret-row", text.through);
    const pick = document.createElement("select");
    for (const id of [...claude, ""]) {
      const option = document.createElement("option");
      option.value = id;
      option.textContent = id === "" ? text.without : id;
      pick.append(option);
    }
    pick.value = talk.through ?? "";
    pick.addEventListener("change", () => {
      if (pick.value === "") delete talk.through;
      else talk.through = pick.value;
    });
    through.append(pick);
    body.replaceChildren(
      note(text.intro),
      el("div", "lbl", builder().accounts),
      accounts,
      el("div", "lbl", builder().projects),
      projects,
      ...(claude.length > 0 ? [through, note(text.throughNote)] : []),
      actions(go),
    );
  }

  async function ask(talk: Talk): Promise<void> {
    if (talk.through === undefined || talk.thinking) return;
    talk.thinking = true;
    draw(true);
    let line: Line = { me: false, text: text.noAnswer, retry: true };
    try {
      const answer = await window.jarvis.partsTalk({
        account: talk.through,
        list: talk.list,
        talk: talk.lines
          .filter((entry) => entry.retry === undefined)
          .map(({ me, text: said }) => ({ me, text: said })),
      });
      if ("failed" in answer) {
        if (answer.failed === "secret") {
          // Not kept either: it would be refused again with every later line.
          talk.lines = talk.lines.filter(
            (entry, at) => !(entry.me && at === talk.lines.length - 1),
          );
          line = { me: false, text: text.secretSaid };
        }
      } else {
        line = { me: false, text: answer.say, chips: answer.chips };
        const gone = new Set(answer.remove);
        const list = talk.list.filter((part) => !gone.has(part.id));
        for (const part of answer.add) {
          if (!list.some(({ id }) => id === part.id)) list.push(part);
        }
        const changed = answer.add.length + answer.remove.length > 0;
        talk.list = list;
        if (changed) await guidesFor(talk).catch(() => undefined);
      }
    } catch {
      // Said below like any other missing answer.
    }
    talk.thinking = false;
    talk.lines.push(line);
    draw(true);
  }

  function say(talk: Talk, said: string): void {
    if (said.trim() === "" || talk.thinking) return;
    talk.lines.push({ me: true, text: said.trim() });
    void ask(talk);
  }

  function change(talk: Talk, list: PhonePart[]): void {
    talk.list = list;
    draw(true);
    void guidesFor(talk).then(
      () => draw(true),
      () => undefined,
    );
  }

  async function build(talk: Talk): Promise<void> {
    const found = talk.found?.parts ?? [];
    const choices: PartsChoices = {
      accounts: talk.accounts,
      projects: talk.projects,
      parts: [...found, ...talk.list.filter((part) => !found.some(({ id }) => id === part.id))],
      ticked: ticked(talk),
      guides: talk.guides,
    };
    const answer = await window.jarvis.partsSave(choices);
    if (!answer.ok) {
      problem.replaceChildren(
        warning(answer.reason === "secret" ? builder().secret : builder().failed),
      );
      return;
    }
    saved(choices.accounts);
    await window.jarvis.phoneSetupBuild(talk.list.flatMap((part) => packOf(part) ?? []));
    changing = false;
  }

  function talkLog(talk: Talk): HTMLElement {
    const box = el("div", "phone-assistant-talk");
    const log = el("div", "phone-assistant-log");
    log.setAttribute("aria-live", "polite");
    for (const line of talk.lines) {
      const said = el("div", line.me ? "phone-said phone-said--me" : "phone-said", line.text);
      said.dir = "auto";
      log.append(said);
    }
    if (talk.thinking) log.append(note(text.thinking));
    box.append(log);
    const last = talk.lines.at(-1);
    if (!talk.thinking && talk.through !== undefined) {
      const chips = (last?.chips ?? []).map((chip) => button(chip, () => say(talk, chip)));
      if (last?.retry) {
        chips.push(
          button(text.again, () => {
            talk.lines.pop();
            void ask(talk);
          }),
        );
      }
      if (chips.length > 0) box.append(actions(...chips));
    }
    if (talk.through !== undefined) {
      const form = el("form", "phone-assistant-say");
      const input = document.createElement("input");
      input.type = "text";
      input.maxLength = 1_000;
      input.placeholder = text.placeholder;
      input.setAttribute("aria-label", text.sayLabel);
      const send = button(text.say, () => {});
      send.type = "submit";
      send.disabled = talk.thinking;
      form.append(input, send);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        say(talk, input.value);
      });
      box.append(form);
    }
    return box;
  }

  const whyOf = (part: PhonePart): string => {
    if (part.uses.length === 0) return text.asked;
    return suggestedByAi(part) ? (part.uses[0]?.reason ?? "") : reasons(part);
  };

  function line(title: string, about: string, ...end: Node[]): HTMLElement {
    const row = el("div", "phone-assistant-part");
    const label = el("span", "phone-builder-part");
    label.append(el("bdi", "", title), el("span", "settings-note", about));
    row.append(label, ...end);
    return row;
  }

  function imageList(talk: Talk): HTMLElement {
    const box = el("div", "phone-assistant-image");
    box.append(el("div", "lbl", text.image));
    const size = (name: PhoneImagePart["name"]) =>
      el("span", "settings-note", text.mb(mb(catalogOf(name)?.packedBytes ?? 0)));
    box.append(line(text.base, text.baseWhy, size("base")));
    for (const part of talk.list) {
      const name = nameOf(part);
      const pack = packOf(part);
      const remove = button(text.remove, () =>
        change(
          talk,
          talk.list.filter(({ id }) => id !== part.id),
        ),
      );
      remove.setAttribute("aria-label", text.removeName(name));
      box.append(
        line(
          name,
          pack === undefined ? `${whyOf(part)} · ${text.later}` : whyOf(part),
          ...(pack === undefined ? [] : [size(pack)]),
          remove,
        ),
      );
    }
    const others = view.catalog.flatMap(({ name }) =>
      name === "base" || talk.list.some((part) => packOf(part) === name) ? [] : [name],
    );
    if (others.length > 0) {
      const more = el("details", "phone-setup-left");
      more.append(el("summary", "", text.more));
      for (const pack of others) {
        const name = builder().packs[pack];
        const known = talk.found?.parts.find((part) => packOf(part) === pack);
        const add = button(text.add, () => change(talk, [...talk.list, known ?? packPart(pack)]));
        add.setAttribute("aria-label", text.addName(name));
        more.append(line(name, "", size(pack), add));
      }
      box.append(more);
    }
    const guides = el("details", "phone-setup-left");
    guides.append(
      el("summary", "", builder().guides),
      note(builder().guidesNote),
      ...guideCards(talk),
    );
    const going = ["base" as const, ...talk.list.flatMap((part) => packOf(part) ?? [])].flatMap(
      (name) => catalogOf(name) ?? [],
    );
    const sum = going.reduce((n, part) => n + part.packedBytes, 0);
    const download = going.reduce((n, part) => n + (part.built ? 0 : part.downloadBytes), 0);
    const total = el("div", "phone-builder-size", text.total(mb(sum), mb(download)));
    total.setAttribute("role", "status");
    const go = primary(text.build, () => act(() => build(talk)));
    go.disabled = talk.thinking;
    box.append(
      guides,
      total,
      actions(
        go,
        button(text.back, () => {
          forgetTalk();
          if (view.build.parts.length > 0) refresh();
          else draw(true);
        }),
      ),
    );
    return box;
  }

  // ---- Build, plug in, install ---------------------------------------------------------------

  const titleOf = (name: PhoneImagePart["name"]) =>
    name === "base" ? text.base : builder().packs[name];
  const percent = (done: number, total: number) =>
    total === 0 ? 0 : Math.min(100, Math.floor((done / total) * 100));
  const tag = (label: string, good = false) =>
    el("span", good ? "phone-tag phone-tag--on" : "phone-tag", label);

  function partTag(state: PhonePartState): HTMLElement {
    switch (state.state) {
      case "waiting":
        return tag(text.waiting);
      case "downloading":
        return tag(text.downloading(percent(state.done, state.total)));
      case "building":
        return tag(text.putting(percent(state.done, state.total)));
      case "ready":
        return tag(text.checked, true);
      case "failed":
        return tag(text.failedPart);
    }
  }

  const packsBuilt = () =>
    view.build.parts.flatMap(({ name }) => (name === "base" ? [] : [name as PhonePack]));

  function building(): HTMLElement[] {
    const rows = view.build.parts.map(({ name, state }) => line(titleOf(name), "", partTag(state)));
    const title = el("div", "lbl", text.buildingTitle);
    if (view.build.running) {
      const stop = button(text.stop, () => act(() => window.jarvis.phoneSetupCancel()));
      return [title, ...rows, note(text.buildingNote), actions(stop)];
    }
    const broken = view.build.parts.filter(({ state }) => state.state === "failed");
    const why = broken.map(({ state }) => state).find((state) => state.state === "failed");
    const reason =
      why?.offline === true
        ? text.offline
        : why?.file !== undefined
          ? text.gone(why.file)
          : text.partFailed;
    const left = packsBuilt().filter((name) => !broken.some((part) => part.name === name));
    return [
      title,
      ...rows,
      warning(reason),
      ...(why?.detail ? [note(why.detail)] : []),
      actions(
        primary(text.again, () => act(() => window.jarvis.phoneSetupBuild(packsBuilt()))),
        // Nothing works without the first part.
        ...(broken.some(({ name }) => name === "base")
          ? []
          : [button(text.leave, () => act(() => window.jarvis.phoneSetupBuild(left)))]),
        back(),
      ),
    ];
  }

  const back = (label = text.change) =>
    button(label, () => {
      changing = true;
      draw(true);
    });

  function getApp(): HTMLElement {
    const box = el("details", "phone-setup-left phone-assistant-app");
    const code = document.createElement("canvas");
    code.setAttribute("role", "img");
    code.setAttribute("aria-label", APP_PAGE);
    qrToCanvas(code, encodeQr(APP_PAGE), 4, 4);
    const link = el("bdi", "settings-note", APP_PAGE);
    box.append(el("summary", "", text.noApp), note(text.needsApp), code, link);
    box.open = view.send?.step === "stopped" && view.send.why === "no-answer";
    return box;
  }

  /** Many phones only call themselves "MAKER_Android" on the cable. */
  function calledOf({ maker, model }: PhoneSetupView["phones"][number]): [string, string] {
    if (!/android/i.test(model)) return [model, maker];
    return [text.phoneOf(maker.charAt(0) + maker.slice(1).toLowerCase()), ""];
  }

  function plugIn(): HTMLElement[] {
    const stopped = view.send?.step === "stopped" ? view.send : undefined;
    const why =
      stopped === undefined
        ? []
        : [
            warning(text.problems[stopped.why]),
            ...(stopped.detail === undefined ? [] : [note(stopped.detail)]),
          ];
    if (view.phones.length === 0) {
      return [
        el("div", "lbl", text.plugTitle),
        ...why,
        note(text.plugNote),
        getApp(),
        actions(back()),
      ];
    }
    return [
      el("div", "lbl", text.found),
      ...why,
      ...view.phones.map((phone) =>
        line(
          ...calledOf(phone),
          primary(text.send, () => {
            another = false;
            act(() => window.jarvis.phoneSetupSend(phone.id));
          }),
        ),
      ),
      getApp(),
      actions(back()),
    ];
  }

  function installing(): HTMLElement[] {
    const send = view.send;
    const stop = actions(button(text.stop, () => act(() => window.jarvis.phoneSetupCancel())));
    const say = (title: string, ...lines: string[]) => [
      el("div", "lbl", title),
      ...lines.map(note),
      stop,
    ];
    switch (send?.step) {
      case "open-app":
        return say(text.openApp, text.openAppNote);
      case "asking":
        return say(text.asking(send.model), text.askingNote);
      case "unplugged":
        return say(text.unplugged, text.unpluggedNote);
      case "installing": {
        const rows = view.build.parts.map(({ name }) => {
          const now =
            send.phase === "copy"
              ? tag(text.copying(percent(send.done, send.total)))
              : tag(text.settingUp);
          return line(
            titleOf(name),
            "",
            send.installed.includes(name)
              ? tag(text.works, true)
              : name === send.part
                ? now
                : tag(text.waiting),
          );
        });
        return [el("div", "lbl", text.installing), ...rows, stop];
      }
      default:
        return say(text.connecting);
    }
  }

  function ready(): HTMLElement[] {
    return [
      el("div", "lbl", text.readyTitle),
      ...view.build.parts.map(({ name }) => line(titleOf(name), "", tag(text.works, true))),
      note(text.readyNote),
      actions(
        back(),
        button(text.another, () => {
          another = true;
          void refresh().catch(failed);
        }),
      ),
      note(text.changeNote),
    ];
  }

  // ---- Drawing ---------------------------------------------------------------------------------

  function draw(force = false): void {
    const talking = kept !== undefined && (changing || view.build.parts.length === 0);
    const step = stepOf(view, talking || changing);
    // The list and the talk are not in the core's view: only a press there draws them anew, so
    // what is being typed stays.
    const now = step === 0 ? `0:${view.build.noSpace ?? ""}` : JSON.stringify([step, view]);
    if (!force && now === drawn) return;
    drawn = now;
    steps.replaceChildren(
      ...text.steps.map((name, at) => {
        const item = el("li", at < step ? "done" : "", name);
        if (at === step) item.setAttribute("aria-current", "step");
        return item;
      }),
    );
    if (step !== 0) {
      const focused = document.activeElement?.textContent;
      const inside = body.contains(document.activeElement);
      body.replaceChildren(...{ 1: building, 2: plugIn, 3: installing, 4: ready }[step]());
      // A button drawn again under the person's finger keeps the keyboard.
      if (inside) {
        [...body.querySelectorAll("button")].find((b) => b.textContent === focused)?.focus();
      }
      return;
    }
    if (kept === undefined) {
      start();
      return;
    }
    const typed = body.querySelector<HTMLInputElement>(".phone-assistant-say input");
    const had = typed !== null && document.activeElement === typed;
    const columns = el("div", "phone-assistant-columns");
    const log = talkLog(kept);
    columns.append(log, imageList(kept));
    const space = view.build.noSpace;
    body.replaceChildren(
      ...(space === undefined ? [] : [warning(text.noSpace((space / 1e9).toFixed(1)))]),
      columns,
    );
    const input = log.querySelector<HTMLInputElement>(".phone-assistant-say input");
    if (had) input?.focus();
    const messages = log.querySelector(".phone-assistant-log");
    if (messages) messages.scrollTop = messages.scrollHeight;
  }

  async function refresh(): Promise<void> {
    view = await window.jarvis.phoneSetupView();
    if (another && view.send?.step === "ready") delete view.send;
    if (card.isConnected) draw();
  }

  draw(true);
  const timer = setInterval(() => {
    if (!card.isConnected) {
      clearInterval(timer);
      return;
    }
    // Hidden behind another settings page: nobody looks for phones then.
    if (card.offsetParent === null) return;
    void refresh().catch(() => undefined);
  }, EVERY_MS);
}
