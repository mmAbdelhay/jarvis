// The feature header's holds (PT components/feature/holds/hold-controls.vue; catalog §4.5.8):
// one row per environment in promotion order, then holds on names the settings no longer list.
// A held row offers Release, an open one Hold with an inline note form. Rows are keyed by
// environment and hold, so a reload keeps an open form, its typed note and focus.
import type { FeatureHold } from "@jarvis/core/tracker";
import { el, ltr } from "./dom.js";
import {
  button,
  errorLine,
  holdKey,
  type Keyed,
  type PartContext,
  releaseKey,
  setButton,
  setLine,
  syncKeyed,
  time,
  uid,
} from "./feature-parts.js";
import { describeHold } from "./lib/feature/feature-display.js";

type HoldRow = { environment: string; hold: FeatureHold | null };

export type HoldsPart = {
  readonly element: HTMLElement;
  update(holds: readonly FeatureHold[], environmentNames: readonly string[]): void;
  /** Closes an open hold form (another feature is shown). */
  close(): void;
};

export function createHolds(context: PartContext): HoldsPart {
  const { F, corrections } = context;
  const element = el("div", "tracker-feature-holds");
  element.dataset.testid = "hold-controls";
  const list = el("ul", "tracker-feature-hold-rows");
  element.append(list, el("p", "tracker-feature-note", F.holdsFooter));
  const rows = new Map<string, Keyed>();
  /** The environment whose hold form is open. */
  let opened: string | null = null;
  let note = "";
  let current: HoldRow[] = [];

  const focusButton = (testid: string, environment: string): void => {
    list
      .querySelector<HTMLElement>(
        `[data-testid="${testid}"][data-environment="${CSS.escape(environment)}"]`,
      )
      ?.focus();
  };

  function draw(): void {
    syncKeyed(list, rows, current, {
      id: (row) => row.environment,
      key: (row) => JSON.stringify(row.hold),
      make: makeRow,
    });
  }

  function makeRow(row: HoldRow): Keyed {
    const { environment, hold } = row;
    const item = el("li", "tracker-feature-hold-row");
    item.dataset.testid = "hold-row";
    item.dataset.environment = environment;
    const state = el("span", "tracker-feature-hold-state");
    if (hold === null) {
      state.classList.add("tracker-feature-muted");
      state.textContent = F.notHeld;
    } else {
      const line = el("span", undefined, describeHold(hold.note, context.language));
      line.dataset.testid = "feature-hold";
      const since = el("span", "tracker-feature-muted tracker-feature-hold-since");
      since.append(document.createTextNode(`${F.since} `), time(hold.createdAt, context));
      state.append(line, since);
    }
    const actions = el("span", "tracker-feature-hold-action");
    const error = errorLine("hold-error");
    const formSlot = el("div", "tracker-feature-hold-form-slot");
    item.append(ltr("tracker-feature-env-name", environment), state, actions, formSlot, error);

    let release: HTMLButtonElement | undefined;
    let open: HTMLButtonElement | undefined;
    if (hold !== null) {
      release = button(F.release, { icon: "play", k: `release:${environment}` });
      release.dataset.testid = "hold-release";
      release.dataset.environment = environment;
      release.setAttribute("aria-label", F.releaseLabel(environment));
      release.addEventListener("click", () => void onRelease(environment));
      actions.append(release);
    } else {
      open = button(F.hold, {
        className: "tracker-btn--ghost",
        icon: "pause",
        k: `hold:${environment}`,
      });
      open.dataset.testid = "hold-open";
      open.dataset.environment = environment;
      open.setAttribute("aria-label", F.holdLabel(environment));
      open.addEventListener("click", () => onOpen(environment));
    }

    // The form, made once per row and shown while this row's Hold is open.
    const form = el("form", "tracker-feature-hold-form");
    form.dataset.testid = "hold-form";
    form.setAttribute("aria-label", F.holdLabel(environment));
    const noteId = uid("hold-note");
    const label = el("label", "tracker-feature-field");
    label.htmlFor = noteId;
    const input = el("input", "tracker-input");
    input.id = noteId;
    input.dataset.testid = "hold-note";
    input.dataset.k = `hold-note:${environment}`;
    input.addEventListener("input", () => {
      note = input.value;
    });
    label.append(el("span", "tracker-feature-field-label", F.holdNote), input);
    const submit = button(F.hold, { className: "tracker-btn--primary" });
    submit.type = "submit";
    submit.dataset.testid = "hold-submit";
    const cancel = button(F.cancel, { className: "tracker-btn--ghost" });
    cancel.dataset.testid = "hold-cancel";
    cancel.addEventListener("click", () => {
      opened = null;
      draw();
      focusButton("hold-open", environment);
    });
    form.append(label, submit, cancel);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void onSubmit(environment);
    });

    return {
      node: item,
      key: JSON.stringify(hold),
      update() {
        const busy = corrections.isBusy();
        if (release !== undefined) {
          setButton(
            release,
            corrections.isPending(releaseKey(environment)) ? F.releasing : F.release,
            busy,
          );
        }
        const formOpen = hold === null && opened === environment;
        if (open !== undefined) {
          setButton(open, F.hold, busy);
          if (formOpen && open.isConnected) open.remove();
          else if (!formOpen && !open.isConnected) actions.append(open);
        }
        if (formOpen && !form.isConnected) {
          input.value = note;
          formSlot.append(form);
        } else if (!formOpen && form.isConnected) {
          form.remove();
        }
        const holding = corrections.isPending(holdKey(environment));
        input.disabled = holding;
        setButton(submit, holding ? F.holding : F.hold, busy);
        cancel.disabled = holding;
        setLine(
          error,
          corrections.errorFor(holdKey(environment))?.message ??
            corrections.errorFor(releaseKey(environment))?.message ??
            "",
        );
      },
    };
  }

  function onOpen(environment: string): void {
    corrections.clearError(holdKey(environment));
    opened = environment;
    note = "";
    draw();
    list
      .querySelector<HTMLElement>(
        `[data-testid="hold-row"][data-environment="${CSS.escape(environment)}"] [data-testid="hold-note"]`,
      )
      ?.focus();
  }

  async function onSubmit(environment: string): Promise<void> {
    if (await corrections.setHold(environment, note.trim())) {
      opened = null;
      draw();
      focusButton("hold-release", environment);
    }
  }

  async function onRelease(environment: string): Promise<void> {
    if (await corrections.releaseHold(environment)) {
      focusButton("hold-open", environment);
    }
  }

  return {
    element,
    update(holds, environmentNames) {
      const byEnvironment = new Map(holds.map((hold) => [hold.environment, hold]));
      current = [
        ...environmentNames.map((environment) => ({
          environment,
          hold: byEnvironment.get(environment) ?? null,
        })),
        ...holds
          .filter((hold) => !environmentNames.includes(hold.environment))
          .map((hold) => ({ environment: hold.environment, hold })),
      ];
      draw();
    },
    close() {
      opened = null;
      draw();
    },
  };
}
