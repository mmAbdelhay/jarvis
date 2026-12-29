// Settings → Remote access → Phone push (Firebase): each user sets up their own Firebase
// project here. The two files are read once, sent to the main process, and forgotten: no
// variable, dataset or storage here ever holds their text beyond the textareas themselves,
// and the textareas are emptied on a successful Save. The renderer never receives the private
// key — only the non-secret summary (project id, phone count). Every string goes in through
// textContent / value / placeholder; file data is never parsed as markup.
import type { FirebaseInfo } from "../src/core/push-firebase.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES } from "../src/messages.js";

type Language = "ar" | "en";

export type FirebaseApi = Pick<
  RendererApi,
  "firebaseInfo" | "firebaseSave" | "firebaseTest" | "firebaseRemove" | "plansOpenLink"
>;

export const FIREBASE_CONSOLE_URL = "https://console.firebase.google.com";

/** The one status line: "Not set up", "Ready · project p · 2 phones registered" or "Error: reason". */
export function firebaseStatusText(info: FirebaseInfo, language: Language): string {
  if (info.state === "off") return MESSAGES.firebaseText("statusOff", language);
  if (info.state === "error") {
    return `${MESSAGES.firebaseText("statusError", language)}: ${MESSAGES.firebaseReason(info.reason, language)}`;
  }
  return [
    MESSAGES.firebaseText("statusReady", language),
    `${MESSAGES.firebaseText("statusProject", language)} ${info.projectId}`,
    MESSAGES.firebasePhonesRegistered(info.phones, language),
  ].join(" · ");
}

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<{ id: string; className: string }> = {},
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.id !== undefined) el.id = props.id;
  if (props.className !== undefined) el.className = props.className;
  return el;
}

type Field = {
  label: HTMLElement;
  text: HTMLTextAreaElement;
  choose: HTMLButtonElement;
  file: HTMLInputElement;
};

function makeField(prefix: string, secret: boolean, onReadFailed: () => void): Field {
  const label = make("label", { className: "settings-note" });
  label.htmlFor = `firebase-${prefix}`;
  const text = make("textarea", { id: `firebase-${prefix}`, className: "mono" });
  text.rows = 3;
  text.dir = "ltr";
  text.spellcheck = false;
  if (secret) text.setAttribute("autocomplete", "off");
  const choose = make("button", { className: "settings-add" });
  choose.type = "button";
  const file = make("input", { id: `firebase-${prefix}-file` });
  file.type = "file";
  file.accept = "application/json,.json";
  file.hidden = true;
  choose.addEventListener("click", () => file.click());
  file.addEventListener("change", () => {
    const picked = file.files?.[0];
    if (picked === undefined) return;
    void picked.text().then((content) => {
      text.value = content;
    }, onReadFailed);
    file.value = "";
  });
  return { label, text, choose, file };
}

export function mountFirebaseSettings(
  root: HTMLElement,
  api: FirebaseApi,
  language: () => Language,
): { refresh(): Promise<void>; dispose(): void } {
  let info: FirebaseInfo = { state: "off" };
  let keySaved = false;
  let busy = false;
  let message = "";
  let disposed = false;

  const title = make("div", { className: "lbl" });
  const steps = make("ol", { className: "settings-note" });
  const stepItems = [0, 1, 2, 3, 4].map(() => make("li"));
  steps.append(...stepItems);
  const consoleLink = make("button", { id: "firebase-console-link", className: "settings-add" });
  consoleLink.type = "button";
  consoleLink.dir = "ltr";
  consoleLink.addEventListener("click", () => {
    void api.plansOpenLink(FIREBASE_CONSOLE_URL);
  });
  stepItems[0]?.append(" ", consoleLink);

  function readFailed(): void {
    message = MESSAGES.firebaseText("fileReadFailed", language());
    render();
  }

  const config = makeField("appconfig", false, readFailed);
  const key = makeField("key", true, readFailed);
  const save = make("button", { id: "firebase-save", className: "settings-add" });
  const test = make("button", { id: "firebase-test", className: "settings-add" });
  const remove = make("button", { id: "firebase-remove", className: "settings-add" });
  for (const b of [save, test, remove]) b.type = "button";
  const status = make("div", { id: "firebase-status", className: "settings-note" });
  const messageLine = make("div", { id: "firebase-message", className: "settings-note" });
  messageLine.setAttribute("role", "status");
  const limits = make("div", { className: "settings-note" });
  const actions = make("div", { className: "settings-firebase-actions" });
  const row = (field: Field): HTMLElement => {
    const wrap = make("div", { className: "settings-firebase-file" });
    wrap.append(field.label, field.choose, field.text, field.file);
    return wrap;
  };
  actions.append(save, test, remove);
  root.append(title, steps, row(config), row(key), actions, status, messageLine, limits);

  function render(): void {
    if (disposed) return;
    const lang = language();
    const t = (k: Parameters<typeof MESSAGES.firebaseText>[0]): string =>
      MESSAGES.firebaseText(k, lang);
    root.dir = lang === "ar" ? "rtl" : "ltr";
    title.textContent = t("title");
    const stepKeys = ["step1", "step2", "step3", "step4", "step5"] as const;
    stepItems.forEach((item, i) => {
      const k = stepKeys[i];
      if (k === undefined) return;
      // Step 1 keeps its link button after the text node.
      if (i === 0) {
        const first = item.firstChild;
        if (first?.nodeType === Node.TEXT_NODE) first.textContent = `${t(k)} `;
        else item.prepend(document.createTextNode(`${t(k)} `));
      } else {
        item.textContent = t(k);
      }
    });
    consoleLink.textContent = t("consoleLink");
    config.label.textContent = t("appConfigLabel");
    key.label.textContent = t("keyLabel");
    config.text.placeholder = t("appConfigPlaceholder");
    key.text.placeholder = keySaved ? t("keyPlaceholderSaved") : t("keyPlaceholder");
    config.choose.textContent = t("choose");
    key.choose.textContent = t("choose");
    save.textContent = t("save");
    test.textContent = t("test");
    remove.textContent = t("remove");
    limits.textContent = t("limits");
    status.textContent = firebaseStatusText(info, lang);
    messageLine.textContent = message;
    save.disabled = busy;
    test.disabled = busy || info.state === "off";
    remove.disabled = busy || info.state === "off";
  }

  async function run(action: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    message = "";
    render();
    try {
      await action();
    } catch {
      message = MESSAGES.firebaseText("failed", language());
    }
    busy = false;
    render();
  }

  save.addEventListener("click", () => {
    void run(async () => {
      const result = await api.firebaseSave({
        appConfig: config.text.value,
        serviceAccount: key.text.value,
      });
      if (result.ok) {
        info = result.info;
        config.text.value = "";
        key.text.value = "";
        keySaved = true;
      } else {
        message = MESSAGES.firebaseReason(result.code, language());
      }
    });
  });
  test.addEventListener("click", () => {
    void run(async () => {
      const result = await api.firebaseTest();
      message = result.ok
        ? MESSAGES.firebaseTestSent(result.sent, language())
        : MESSAGES.firebaseReason(result.code, language());
    });
  });
  remove.addEventListener("click", () => {
    if (!window.confirm(MESSAGES.firebaseText("removeConfirm", language()))) return;
    void run(async () => {
      const result = await api.firebaseRemove();
      info = result.info;
      if (result.ok) keySaved = false;
      else message = MESSAGES.firebaseReason(result.code, language());
    });
  });

  render();
  return {
    async refresh(): Promise<void> {
      try {
        info = await api.firebaseInfo();
      } catch {
        // Keep the last known state; the next change event asks again.
      }
      render();
    },
    dispose(): void {
      disposed = true;
      root.replaceChildren();
    },
  };
}
