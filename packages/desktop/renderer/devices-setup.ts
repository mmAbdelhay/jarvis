// Settings → Phones and tablets: puts Jarvis on an iPhone or iPad with the person's own Apple
// Account and shows the days left, and brings an Android phone from nothing to working alone. What
// is installed and signed lives in the core, so closing Settings stops nothing.
import type { AppleDevice, ApplePlugged, AppleRun, AppleView } from "@jarvis/wire";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { fingerprintTailFromUri } from "./pairing-tail.js";
import { button, check, el, note, warning } from "./phone-parts-ui.js";
import { renderPhoneLinux } from "./phone-secrets.js";
import { latestRemoteStatus, onRemoteStatusChange } from "./remote-status.js";
import { encodeQr, qrToCanvas } from "./vendor/qr.js";

const ui = () => MESSAGES.devicesUi(PRIMARY_LANGUAGE);
const EVERY_MS = 1_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK = 7;
const XCODE_GB = 15;
const APP_PAGE = "https://github.com/mmAbdelhay/jarvis/releases";
const GUIDE = "https://github.com/mmAbdelhay/jarvis/blob/master/docs/guide/ios-install.md";

// The wire package's own function cannot run in the renderer.
const daysLeft = (expires: number) => Math.max(0, Math.ceil((expires - Date.now()) / DAY_MS));

type Place = { at: "home" } | { at: "ios" | "android"; step: number };
type Mark = "todo" | "busy" | "done" | "bad";

/** Kept while the window lives: Settings is drawn anew each time it opens. */
let place: Place = { at: "home" };
let chosen: string | undefined;
/** Devices whose "Renew now" was pressed without the device being there. */
let asked: string | undefined;
/** The phones that were paired when the code was shown; one more means it was scanned. */
let before: Set<string> | undefined;
let pairProblem: string | undefined;
let stopLast: (() => void) | undefined;

export function forgetPlace(): void {
  place = { at: "home" };
  chosen = undefined;
  asked = undefined;
  before = undefined;
  pairProblem = undefined;
}

function primary(text: string, press: () => void): HTMLButtonElement {
  const node = button(text, press);
  node.classList.add("phone-level--primary");
  return node;
}

function actions(...children: Node[]): HTMLElement {
  const line = el("div", "phone-work-actions");
  line.append(...children);
  return line;
}

function bar(percent: number | undefined): HTMLElement {
  const node = el("div", percent === undefined ? "device-bar device-bar--going" : "device-bar");
  const fill = el("span", "");
  if (percent !== undefined) fill.style.width = `${percent}%`;
  node.append(fill);
  return node;
}

function row(mark: Mark, title: string, text: string, ...more: Node[]): HTMLElement {
  const node = el("div", "phone-assistant-part device-step");
  const sign = { todo: "", busy: "", done: "✓", bad: "!" }[mark];
  const words = el("div", "device-step-words");
  const name = el("bdi", "device-step-title", title);
  words.append(name, ...(text === "" ? [] : [note(text)]));
  node.append(el("span", `device-dot device-dot--${mark}`, sign), words, ...more);
  return node;
}

function qr(text: string, label: string): HTMLElement {
  const box = el("div", "device-qr");
  const code = document.createElement("canvas");
  code.setAttribute("role", "img");
  code.setAttribute("aria-label", label);
  qrToCanvas(code, encodeQr(text), 4, 4);
  box.append(code);
  return box;
}

const pairedApps = () =>
  (latestRemoteStatus()?.devices ?? []).filter(({ client }) => client === undefined);

export async function renderDevices(host: HTMLElement): Promise<void> {
  stopLast?.();
  const text = ui();
  let view: AppleView;
  try {
    view = await window.jarvis.appleView();
  } catch {
    host.replaceChildren(warning(text.loadFailed));
    return;
  }
  const body = el("div", "settings-rows");
  const problem = el("div", "");
  host.replaceChildren(problem, body);
  let drawn = "";

  const go = (to: Place) => {
    place = to;
    problem.replaceChildren();
    draw(true);
  };
  const failed = () => problem.replaceChildren(warning(text.failed));
  const act = (work: () => Promise<unknown>) => {
    problem.replaceChildren();
    void work().then(refresh).catch(failed);
  };
  const openXcode = () => act(() => window.jarvis.appleOpen("xcode"));

  // ---- The devices --------------------------------------------------------------------------

  function appleCard(device: AppleDevice): HTMLElement {
    const left = daysLeft(device.expires);
    const tone = left <= 0 ? "bad" : left <= 2 ? "warn" : "good";
    const card = el("div", `phone-card device-card device-card--${tone}`);
    const head = el("div", "phone-card-head");
    head.append(
      el("bdi", "phone-card-name", device.name),
      device.here
        ? el("span", "phone-tag phone-tag--on", text.on)
        : el("span", "phone-tag", text.off),
    );
    const count = el("div", "device-days");
    const bars = el("div", "device-days-bars");
    bars.setAttribute("aria-hidden", "true");
    // A paid account's permission lasts longer than the week the bars show.
    for (let day = 0; day < WEEK; day += 1) bars.append(el("span", day < left ? "on" : ""));
    count.append(bars, el("span", "device-days-left", text.left(left)));
    card.append(
      head,
      note(left <= 0 ? text.aboutGone(device.version) : text.about(device.version)),
      count,
    );

    const run = view.run?.udid === device.udid ? view.run : undefined;
    if (run !== undefined && run.step !== "stopped" && run.step !== "done") {
      card.append(
        bar(undefined),
        note(
          run.step === "trust"
            ? text.allowNote
            : run.step === "unlock"
              ? text.unlockNote
              : text.renewing,
        ),
      );
      return card;
    }
    if (device.preparing === true) card.append(bar(undefined), note(text.preparing));
    if (device.here && asked === device.udid) asked = undefined;
    if (run?.step === "stopped") {
      card.append(...trouble(run));
    } else if (asked === device.udid) card.append(warning(text.plugToRenew));
    else if (left <= 0) card.append(warning(text.gone));
    else if (left <= 1) card.append(warning(text.soon));
    else if (run?.step === "done") {
      const good = note(text.renewed(left));
      good.classList.add("device-good");
      card.append(good);
    }
    card.append(
      actions(
        ...(left > 0 ? [button(text.linux, () => go({ at: "ios", step: 5 }))] : []),
        primary(text.renew, () => {
          if (!device.here) {
            asked = device.udid;
            draw(true);
          } else act(() => window.jarvis.appleInstall(device.udid));
        }),
        button(text.forget, () => act(() => window.jarvis.appleForget(device.udid))),
      ),
    );
    return card;
  }

  function trouble(run: Extract<AppleRun, { step: "stopped" }>): HTMLElement[] {
    const inXcode = run.why === "account" || run.why === "terms";
    return [
      warning(text.problems[run.why]),
      ...(run.why === "failed" && run.detail ? [note(run.detail)] : []),
      ...(inXcode ? [actions(button(text.openXcode, openXcode))] : []),
    ];
  }

  function home(): HTMLElement[] {
    const androids = pairedApps().filter(({ push }) => push === "android");
    const pick = (title: string, about: string, press: () => void) => {
      const node = el("button", "device-pick");
      node.type = "button";
      node.append(el("b", "", title), el("span", "", about));
      node.addEventListener("click", press);
      return node;
    };
    const add = el("div", "phone-card");
    const picks = el("div", "device-picks");
    const known = view.devices.length > 0;
    picks.append(
      pick(text.ios, text.iosNote, () => {
        chosen = undefined;
        go({ at: "ios", step: known && view.teams.length > 0 ? 2 : 0 });
      }),
      pick(text.android, text.androidNote, () => go({ at: "android", step: 0 })),
    );
    const any = known || androids.length > 0;
    add.append(el("div", "phone-card-name", any ? text.another : text.what), picks);
    return [
      note(text.intro),
      ...view.devices.map(appleCard),
      ...(known
        ? [
            check(text.auto, view.autoRenew, (on) => {
              act(() => window.jarvis.appleAutoRenew(on));
            }),
          ]
        : []),
      ...androids.map((phone) => {
        const card = el("div", "phone-card device-card");
        const head = el("div", "phone-card-head");
        head.append(
          el("bdi", "phone-card-name", phone.name),
          phone.connected
            ? el("span", "phone-tag phone-tag--on", text.on)
            : el("span", "phone-tag", text.off),
        );
        const linux = button(text.linux, () => go({ at: "android", step: 2 }));
        card.append(head, note(text.aboutAndroid), actions(linux));
        return card;
      }),
      add,
    ];
  }

  // ---- Shared by both ways --------------------------------------------------------------------

  function flow(title: string, names: readonly string[], step: number, parts: Node[]) {
    const card = el("div", "phone-card phone-setup phone-assistant");
    const head = el("div", "phone-card-head");
    head.append(
      el("div", "phone-card-name", title),
      actions(
        button(text.close, () => {
          leavePairing();
          go({ at: "home" });
        }),
      ),
    );
    const steps = el("ol", "phone-assistant-steps");
    steps.append(
      ...names.map((name, at) => {
        const item = el("li", at < step ? "done" : "", at < step ? `✓ ${name}` : name);
        if (at === step) item.setAttribute("aria-current", "step");
        return item;
      }),
    );
    const inside = el("div", "phone-assistant-body");
    inside.append(...parts);
    card.append(head, steps, inside);
    return card;
  }

  function onward(at: "ios" | "android", step: number, can: boolean): HTMLElement {
    const next = primary(text.next, () => go({ at, step: step + 1 }));
    next.disabled = !can;
    if (step === 0) return actions(next);
    return actions(
      button(text.back, () => {
        leavePairing();
        go({ at, step: step - 1 });
      }),
      next,
    );
  }

  function leavePairing(): void {
    if (before === undefined) return;
    before = undefined;
    pairProblem = undefined;
    void window.jarvis.cancelRemotePairing().catch(() => undefined);
  }

  function openPairing(): void {
    before = new Set(pairedApps().map(({ id }) => id));
    pairProblem = undefined;
    void window.jarvis
      .openRemotePairing()
      .then((result) => {
        if (!result.ok) pairProblem = result.text;
      })
      .catch(() => {
        pairProblem = text.failed;
      })
      .finally(() => draw(true));
  }

  function connect(done: string, after: () => void, afterText: string): HTMLElement[] {
    if (before === undefined) openPairing();
    const joined = pairedApps().find(({ id }) => before?.has(id) === false);
    const leave = () => {
      leavePairing();
      after();
    };
    if (joined !== undefined) {
      return [row("done", text.paired(joined.name), done), actions(primary(afterText, leave))];
    }
    const pairing = latestRemoteStatus()?.pairing;
    const later = button(text.pairLater, leave);
    const tail = pairing?.kind === "open" ? fingerprintTailFromUri(pairing.uri) : undefined;
    if (pairProblem !== undefined) {
      const settings = primary(text.pairSettings, () => {
        leavePairing();
        document.getElementById("settings-nav-remote")?.click();
      });
      return [warning(pairProblem), actions(settings, later)];
    }
    return [
      note(text.pairIntro),
      ...(pairing?.kind === "open" ? [qr(pairing.uri, text.pairLabel)] : []),
      ...(tail === undefined
        ? []
        : [note(MESSAGES.remotePairFingerprintTail(tail, PRIMARY_LANGUAGE))]),
      actions(...(pairing?.kind === "closed" ? [primary(text.pairNew, openPairing)] : []), later),
    ];
  }

  // ---- iPhone and iPad ------------------------------------------------------------------------

  const ready = (device: ApplePlugged | undefined) =>
    device?.trusted === true && device.developerMode;

  function thisMac(): HTMLElement[] {
    const gb = Math.floor(view.freeBytes / 1e9);
    const here = view.xcode === "ready" || view.xcode === "terms";
    const enough = here || gb >= XCODE_GB;
    const more = {
      missing: () => [
        primary(text.openStore, () => act(() => window.jarvis.appleOpen("app-store"))),
      ],
      downloading: () => [],
      terms: () => [primary(text.openXcode, openXcode)],
      ready: () => [],
    }[view.xcode]();
    const mark = ({ missing: "todo", downloading: "busy", terms: "todo", ready: "done" } as const)[
      view.xcode
    ];
    return [
      note(text.macIntro),
      row(enough ? "done" : "bad", text.space, text.spaceNote(gb, enough)),
      row(mark, "Xcode", text.xcode[view.xcode], ...more),
      onward("ios", 0, view.xcode === "ready"),
    ];
  }

  function account(): HTMLElement[] {
    const team = view.teams[0];
    return [
      note(text.accountIntro),
      team === undefined
        ? row("busy", text.signIn, text.signInNote, primary(text.openXcode, openXcode))
        : row("done", text.signedIn(team.name), team.free ? text.freeAccount : text.paidAccount),
      ...(team?.free ? [note(text.limits)] : []),
      onward("ios", 1, team !== undefined),
    ];
  }

  function yourDevice(): HTMLElement[] {
    const device =
      view.plugged.find(({ udid }) => udid === chosen) ??
      (view.plugged.length === 1 ? view.plugged[0] : undefined);
    chosen = device?.udid;
    const many = device === undefined && view.plugged.length > 1;
    const trusted = device?.trusted === true;
    const developer = trusted && device.developerMode;
    return [
      note(text.deviceIntro),
      ...(many
        ? [
            note(text.choose),
            ...view.plugged.map((one) =>
              row(
                "todo",
                one.name,
                one.model,
                primary(text.next, () => {
                  chosen = one.udid;
                  draw(true);
                }),
              ),
            ),
          ]
        : [
            device === undefined
              ? row("busy", text.plug, text.plugNote)
              : row("done", device.name, device.model),
          ]),
      row(
        trusted ? "done" : device === undefined ? "todo" : "busy",
        text.trust,
        trusted ? text.yes : device === undefined ? "" : text.trustNote,
      ),
      row(
        developer ? "done" : trusted ? "busy" : "todo",
        text.developer,
        developer ? text.yes : trusted ? text.developerNote : "",
      ),
      onward("ios", 2, ready(device)),
    ];
  }

  function install(): HTMLElement[] {
    const udid = chosen;
    const run = view.run?.udid === udid ? view.run : undefined;
    const device = view.plugged.find((one) => one.udid === udid);
    const press = () => {
      if (udid !== undefined) act(() => window.jarvis.appleInstall(udid));
    };
    if (run === undefined) {
      const start = primary(text.install, press);
      start.disabled = !ready(device);
      return [
        note(text.installIntro(view.version, device?.name ?? text.ios)),
        actions(
          button(text.back, () => go({ at: "ios", step: 2 })),
          start,
        ),
      ];
    }
    const order = ["app", "sign", "copy", "trust", "done"] as const;
    const stopped = run.step === "stopped" ? run : undefined;
    const at = order.indexOf(
      run.step === "stopped" ? run.at : run.step === "unlock" ? "trust" : run.step,
    );
    const line = (index: number, title: string, about: string) => {
      const bad = stopped !== undefined && index === at;
      const mark: Mark = index < at ? "done" : index > at ? "todo" : bad ? "bad" : "busy";
      const going = mark === "busy" && index < 3;
      const node = row(mark, title, about);
      if (going) {
        const percent = run.step === "app" ? run.percent : undefined;
        node.querySelector(".device-step-words")?.append(bar(percent));
      }
      return node;
    };
    const next = primary(text.next, () => go({ at: "ios", step: 4 }));
    next.disabled = run.step !== "done";
    return [
      line(0, text.getApp, text.getAppNote),
      line(1, text.sign, text.signNote),
      line(2, text.copy, ""),
      line(
        3,
        text.allow,
        run.step === "trust" ? text.allowNote : run.step === "unlock" ? text.unlockNote : "",
      ),
      ...(stopped === undefined ? [] : trouble(stopped)),
      stopped === undefined
        ? actions(
            ...(run.step === "done"
              ? []
              : [button(text.stop, () => act(() => window.jarvis.appleCancel()))]),
            next,
          )
        : actions(
            button(text.back, () => {
              act(() => window.jarvis.appleCancel());
              go({ at: "ios", step: 2 });
            }),
            primary(text.again, press),
          ),
    ];
  }

  function ios(step: number): HTMLElement[] {
    if (!view.mac) {
      const link = el("bdi", "settings-note", GUIDE);
      return [flow(text.iosTitle, [], 0, [note(text.notMac), qr(GUIDE, GUIDE), link])];
    }
    const parts = [
      thisMac,
      account,
      yourDevice,
      install,
      () => connect(text.pairedIos, () => go({ at: "ios", step: 5 }), text.next),
      () => [note(text.linuxIosIntro), actions(button(text.notNow, () => go({ at: "home" })))],
    ][step]?.();
    if (step === 5) return [flow(text.iosTitle, text.iosSteps, step, parts ?? []), linux()];
    return [flow(text.iosTitle, text.iosSteps, step, parts ?? [])];
  }

  // ---- Android --------------------------------------------------------------------------------

  function android(step: number): HTMLElement[] {
    const wrap = (...parts: Node[]) => flow(text.androidTitle, text.androidSteps, step, parts);
    if (step === 0) {
      return [
        wrap(
          note(text.androidGet),
          qr(APP_PAGE, APP_PAGE),
          el("bdi", "settings-note", APP_PAGE),
          actions(primary(text.androidHas, () => go({ at: "android", step: 1 }))),
        ),
      ];
    }
    if (step === 1) {
      return [
        wrap(...connect(text.pairedAndroid, () => go({ at: "android", step: 2 }), text.next)),
      ];
    }
    return [
      wrap(note(text.linuxIntro), actions(button(text.notNow, () => go({ at: "home" })))),
      linux(),
    ];
  }

  function linux(): HTMLElement {
    const node = el("div", "settings-rows phone-secrets");
    void renderPhoneLinux(node);
    return node;
  }

  // ---- Drawing --------------------------------------------------------------------------------

  function draw(force = false): void {
    // The Linux card keeps its own time, and holds what is being typed.
    const alone = place.at !== "home" && place.step === (place.at === "ios" ? 5 : 2);
    const { devices, pairing } = latestRemoteStatus() ?? {};
    const days = view.devices.map(({ expires }) => daysLeft(expires));
    const now = alone ? "linux" : JSON.stringify([place, view, days, devices, pairing]);
    if (!force && now === drawn) return;
    drawn = now;
    const inside = body.contains(document.activeElement);
    const focused = document.activeElement?.textContent;
    body.replaceChildren(
      ...(place.at === "home"
        ? home()
        : place.at === "ios"
          ? ios(place.step)
          : android(place.step)),
    );
    // A button drawn again under the person's finger keeps the keyboard.
    if (inside) {
      [...body.querySelectorAll("button")].find((b) => b.textContent === focused)?.focus();
    }
  }

  async function refresh(): Promise<void> {
    view = await window.jarvis.appleView();
    if (body.isConnected) draw();
  }

  draw(true);
  const unsubscribe = onRemoteStatusChange(() => {
    if (body.isConnected) draw();
  });
  let looking = false;
  const timer = setInterval(() => {
    if (!body.isConnected) {
      stop();
      return;
    }
    // Hidden behind another settings page: nobody looks for devices then.
    if (looking || body.offsetParent === null) return;
    looking = true;
    void refresh()
      .catch(() => undefined)
      .finally(() => {
        looking = false;
      });
  }, EVERY_MS);
  const stop = () => {
    clearInterval(timer);
    unsubscribe();
  };
  stopLast = stop;
}
