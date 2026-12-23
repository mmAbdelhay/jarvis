// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FirebaseInfo } from "../src/core/push-firebase.js";
import { FIREBASE_TEXT_KEYS, MESSAGES } from "../src/messages.js";
import {
  type FirebaseApi,
  FIREBASE_CONSOLE_URL,
  firebaseStatusText,
  mountFirebaseSettings,
} from "./push-firebase-settings.js";

const GS = '{"project_info":{"project_id":"jarvis-5f4f5"}}';
const SENTINEL_KEY_JSON = '{"private_key":"SENTINEL-PRIVATE-KEY-BODY"}';
const READY: FirebaseInfo = {
  state: "ready",
  projectId: "jarvis-5f4f5",
  clientEmail: "x@jarvis-5f4f5.iam.gserviceaccount.com",
  phones: 2,
};

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const q = <T extends HTMLElement>(root: HTMLElement, sel: string): T => {
  const el = root.querySelector<T>(sel);
  if (!el) throw new Error(`missing ${sel}`);
  return el;
};
const paste = (root: HTMLElement, sel: string, value: string): void => {
  q<HTMLTextAreaElement>(root, sel).value = value;
};
const click = (root: HTMLElement, sel: string): void => q(root, sel).click();

let root: HTMLElement;
let api: { [K in keyof FirebaseApi]: ReturnType<typeof vi.fn> } & FirebaseApi;
let info: FirebaseInfo;

beforeEach(() => {
  document.body.innerHTML = "";
  root = document.createElement("section");
  document.body.append(root);
  info = { state: "off" };
  api = {
    firebaseInfo: vi.fn(async () => info),
    firebaseSave: vi.fn(async () => ({ ok: true as const, info: READY })),
    firebaseTest: vi.fn(async () => ({ ok: true as const, sent: 2 })),
    firebaseRemove: vi.fn(async () => ({ ok: true as const, info: { state: "off" as const } })),
    plansOpenLink: vi.fn(async () => undefined),
  } as never;
});

describe("firebaseStatusText", () => {
  it("status text", () => {
    expect(firebaseStatusText({ state: "off" }, "en")).toBe("Not set up");
    expect(firebaseStatusText(READY, "en")).toBe(
      "Ready · project jarvis-5f4f5 · 2 phones registered",
    );
    expect(
      firebaseStatusText(
        { state: "error", projectId: "p", clientEmail: "x", phones: 0, reason: "project-mismatch" },
        "en",
      ),
    ).toMatch(/^Error: /);
  });
  it("singular for one phone, in both languages", () => {
    expect(firebaseStatusText({ ...READY, phones: 1 } as FirebaseInfo, "en")).toBe(
      "Ready · project jarvis-5f4f5 · 1 phone registered",
    );
    expect(firebaseStatusText({ ...READY, phones: 1 } as FirebaseInfo, "ar")).toContain(
      "هاتف واحد مسجّل",
    );
    expect(firebaseStatusText({ ...READY, phones: 2 } as FirebaseInfo, "ar")).toContain(
      "هاتفان مسجّلان",
    );
  });
});

describe("mountFirebaseSettings", () => {
  it("Save sends the key once and the renderer forgets it", async () => {
    const view = mountFirebaseSettings(root, api, () => "en");
    await view.refresh();
    paste(root, "#firebase-appconfig", GS);
    paste(root, "#firebase-key", SENTINEL_KEY_JSON);
    click(root, "#firebase-save");
    await flush();
    expect(api.firebaseSave).toHaveBeenCalledTimes(1);
    expect(api.firebaseSave).toHaveBeenCalledWith({
      appConfig: GS,
      serviceAccount: SENTINEL_KEY_JSON,
    });
    expect(root.innerHTML).not.toContain("SENTINEL");
    expect(q<HTMLTextAreaElement>(root, "#firebase-key").value).toBe("");
    expect(q<HTMLTextAreaElement>(root, "#firebase-appconfig").value).toBe("");
    expect(q<HTMLTextAreaElement>(root, "#firebase-key").placeholder).toBe(
      "Saved. Paste a new key to replace it.",
    );
    expect(root.textContent).toContain("Ready · project jarvis-5f4f5 · 2 phones registered");
    expect(JSON.stringify(Object.entries(localStorage))).not.toContain("SENTINEL");
  });

  it("a failed Save keeps the fields and shows the reason", async () => {
    api.firebaseSave.mockResolvedValueOnce({ ok: false, code: "no-android-app" });
    const view = mountFirebaseSettings(root, api, () => "en");
    await view.refresh();
    paste(root, "#firebase-appconfig", GS);
    paste(root, "#firebase-key", SENTINEL_KEY_JSON);
    click(root, "#firebase-save");
    await flush();
    expect(q<HTMLTextAreaElement>(root, "#firebase-key").value).toBe(SENTINEL_KEY_JSON);
    expect(q(root, "#firebase-message").textContent).toBe(
      MESSAGES.firebaseReason("no-android-app", "en"),
    );
  });

  it("Test and Remove are disabled until set up", async () => {
    const view = mountFirebaseSettings(root, api, () => "en");
    await view.refresh();
    expect(q<HTMLButtonElement>(root, "#firebase-test").disabled).toBe(true);
    expect(q<HTMLButtonElement>(root, "#firebase-remove").disabled).toBe(true);
    info = READY;
    await view.refresh();
    expect(q<HTMLButtonElement>(root, "#firebase-test").disabled).toBe(false);
    expect(q<HTMLButtonElement>(root, "#firebase-remove").disabled).toBe(false);
  });

  it("Test reports how many phones got it; a refusal shows its reason", async () => {
    info = READY;
    const view = mountFirebaseSettings(root, api, () => "en");
    await view.refresh();
    click(root, "#firebase-test");
    await flush();
    expect(q(root, "#firebase-message").textContent).toBe("Test sent to 2 phones");
    api.firebaseTest.mockResolvedValueOnce({ ok: false, code: "no-phones" });
    click(root, "#firebase-test");
    await flush();
    expect(q(root, "#firebase-message").textContent).toBe(
      MESSAGES.firebaseReason("no-phones", "en"),
    );
  });

  it("Remove asks first, and only a yes removes", async () => {
    info = READY;
    const confirm = vi.spyOn(window, "confirm");
    const view = mountFirebaseSettings(root, api, () => "en");
    await view.refresh();
    confirm.mockReturnValueOnce(false);
    click(root, "#firebase-remove");
    await flush();
    expect(confirm).toHaveBeenCalledWith(
      "Phones registered to this laptop go back to connected mode.",
    );
    expect(api.firebaseRemove).not.toHaveBeenCalled();
    confirm.mockReturnValueOnce(true);
    click(root, "#firebase-remove");
    await flush();
    expect(api.firebaseRemove).toHaveBeenCalledTimes(1);
    expect(q(root, "#firebase-status").textContent).toBe("Not set up");
  });

  it("a failed Remove shows the reason and keeps the status", async () => {
    info = READY;
    vi.spyOn(window, "confirm").mockReturnValue(true);
    api.firebaseRemove.mockResolvedValueOnce({ ok: false, code: "remove-failed", info: READY });
    const view = mountFirebaseSettings(root, api, () => "en");
    await view.refresh();
    click(root, "#firebase-remove");
    await flush();
    expect(q(root, "#firebase-message").textContent).toBe(
      MESSAGES.firebaseReason("remove-failed", "en"),
    );
    expect(q(root, "#firebase-status").textContent).not.toBe("Not set up");
  });

  it("the console link opens through plansOpenLink with the constant URL", async () => {
    const view = mountFirebaseSettings(root, api, () => "en");
    await view.refresh();
    click(root, "#firebase-console-link");
    expect(api.plansOpenLink).toHaveBeenCalledWith("https://console.firebase.google.com");
    expect(FIREBASE_CONSOLE_URL).toBe("https://console.firebase.google.com");
  });

  it("Choose file reads the file into the textarea as text", async () => {
    const view = mountFirebaseSettings(root, api, () => "en");
    await view.refresh();
    const input = q<HTMLInputElement>(root, "#firebase-key-file");
    expect(input.accept).toBe("application/json,.json");
    const file = { text: async () => SENTINEL_KEY_JSON } as unknown as File;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change"));
    await flush();
    expect(q<HTMLTextAreaElement>(root, "#firebase-key").value).toBe(SENTINEL_KEY_JSON);
  });

  it("a file that cannot be read shows the message and sends nothing", async () => {
    const view = mountFirebaseSettings(root, api, () => "en");
    await view.refresh();
    for (const id of ["#firebase-key-file", "#firebase-appconfig-file"]) {
      const input = q<HTMLInputElement>(root, id);
      const file = { text: async () => Promise.reject(new Error("denied")) } as unknown as File;
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      q(root, "#firebase-message").textContent = "";
      input.dispatchEvent(new Event("change"));
      await flush();
      expect(q(root, "#firebase-message").textContent).toBe("Could not read that file.");
    }
    expect(q<HTMLTextAreaElement>(root, "#firebase-key").value).toBe("");
    expect(api.firebaseSave).not.toHaveBeenCalled();
  });

  it("renders the steps, the limits line and the key field attributes", async () => {
    const view = mountFirebaseSettings(root, api, () => "en");
    await view.refresh();
    expect(root.querySelectorAll("ol > li")).toHaveLength(5);
    expect(root.textContent).toContain(
      "A force-stopped app, or one in Samsung's Sleeping apps, gets nothing until opened.",
    );
    const key = q<HTMLTextAreaElement>(root, "#firebase-key");
    expect(key.getAttribute("autocomplete")).toBe("off");
    expect(key.spellcheck).toBe(false);
  });

  it("Arabic: copy is Arabic and the section lays out right-to-left", async () => {
    const view = mountFirebaseSettings(root, api, () => "ar");
    await view.refresh();
    expect(root.dir).toBe("rtl");
    expect(q(root, "#firebase-status").textContent).toBe("غير مُعدّ");
    expect(q(root, "#firebase-save").textContent).toBe(MESSAGES.firebaseText("save", "ar"));
    expect(q<HTMLTextAreaElement>(root, "#firebase-key").dir).toBe("ltr");
  });

  it("dispose empties the section", async () => {
    const view = mountFirebaseSettings(root, api, () => "en");
    await view.refresh();
    view.dispose();
    expect(root.childElementCount).toBe(0);
  });

  it("file data is never rendered as markup", async () => {
    api.firebaseSave.mockResolvedValueOnce({
      ok: true,
      info: { ...READY, projectId: "<img src=x onerror=1>" } as FirebaseInfo,
    });
    const view = mountFirebaseSettings(root, api, () => "en");
    await view.refresh();
    paste(root, "#firebase-key", "k");
    click(root, "#firebase-save");
    await flush();
    expect(root.querySelector("img")).toBeNull();
  });
});

describe("copy", () => {
  it("every string has en and ar", () => {
    for (const key of FIREBASE_TEXT_KEYS) {
      expect(MESSAGES.firebaseText(key, "en").length).toBeGreaterThan(0);
      expect(MESSAGES.firebaseText(key, "ar").length).toBeGreaterThan(0);
    }
    const codes = [
      "too-large",
      "not-json",
      "no-android-app",
      "bad-field",
      "not-service-account",
      "project-mismatch",
      "bad-private-key",
      "write-failed",
      "remove-failed",
      "not-set-up",
      "oauth-refused",
      "no-phones",
      "push-off",
    ] as const;
    for (const code of codes) {
      expect(MESSAGES.firebaseReason(code, "en").length).toBeGreaterThan(0);
      expect(MESSAGES.firebaseReason(code, "ar").length).toBeGreaterThan(0);
    }
    for (const n of [0, 1, 2, 5, 11]) {
      expect(MESSAGES.firebasePhonesRegistered(n, "ar").length).toBeGreaterThan(0);
      expect(MESSAGES.firebaseTestSent(n, "ar").length).toBeGreaterThan(0);
    }
  });
});
