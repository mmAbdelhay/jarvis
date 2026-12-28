// Settings → Phone access and Sync: what each project lets a phone keep, and
// what each paired phone last synced. Both go through their own channels at
// once, never through the Settings draft.
import type { RemoteDeviceStatus } from "@jarvis/remote";
import type { PhoneAccessLevel, ProjectAccess } from "@jarvis/wire";
import type { ProjectAccessEntry } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import type { TodoSyncReportEntry } from "../src/todo-service.js";
import { renderDevices } from "./devices-setup.js";
import { renderPhonePeople, wirePeopleBanner } from "./phone-people.js";
import { renderPhoneSecrets } from "./phone-secrets.js";
import { openMoveWork } from "./move-work.js";
import { openPhoneWork } from "./phone-work.js";

// A value import from @jarvis/wire cannot run in the renderer.
const LEVELS = ["live", "read", "edit", "full"] as const satisfies readonly PhoneAccessLevel[];

const ui = () => MESSAGES.phoneUi(PRIMARY_LANGUAGE);

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const note = (text: string): HTMLElement => el("div", "settings-note", text);
const warning = (text: string): HTMLElement => {
  const node = el("div", "settings-note settings-note--warning", text);
  node.setAttribute("role", "alert");
  return node;
};

function label(id: string, text: string): void {
  const node = document.getElementById(id);
  if (node !== null) node.textContent = text;
}

/** The nav links' words, and a fresh read whenever one of the two is opened. */
export function wirePhoneSettings(devices: () => readonly RemoteDeviceStatus[]): void {
  try {
    wirePeopleBanner();
  } catch (error) {
    // The banner is an extra: without it Settings and the saved layout must still start.
    console.error(`people banner did not initialise: ${String(error)}`);
  }
  const devicesTitle = MESSAGES.devicesUi(PRIMARY_LANGUAGE).title;
  label("settings-nav-devices", devicesTitle);
  label("settings-devices-title", devicesTitle);
  document.getElementById("settings-nav-devices")?.addEventListener("click", openDevices);
  label("settings-nav-access", ui().accessNav);
  label("settings-nav-sync", ui().syncNav);
  label("settings-nav-phone-work", MESSAGES.phoneWorkUi(PRIMARY_LANGUAGE).title);
  document.getElementById("settings-nav-phone-work")?.addEventListener("click", () => {
    void openMoveWork();
    void openPhoneWork();
  });
  document
    .getElementById("settings-nav-access")
    ?.addEventListener("click", () => void openPhoneAccess());
  document
    .getElementById("settings-nav-sync")
    ?.addEventListener("click", () => void renderPhoneSync(devices()));
}

export function openDevices(): void {
  const host = document.getElementById("settings-devices");
  if (host !== null) void renderDevices(host);
}

export async function openPhoneAccess(): Promise<void> {
  const host = document.getElementById("settings-phone-access");
  if (host === null) return;
  label("settings-access-title", ui().accessTitle);
  let entries: ProjectAccessEntry[];
  try {
    entries = await window.jarvis.listProjectAccess();
  } catch {
    host.replaceChildren(warning(ui().accessLoadFailed));
    return;
  }
  const secrets = el("div", "settings-rows phone-secrets");
  secrets.id = "settings-phone-secrets";
  const people = el("div", "settings-rows phone-people");
  host.replaceChildren(
    note(ui().accessIntro),
    ...(entries.length === 0 ? [note(ui().noProjects)] : entries.map((e) => accessCard(e))),
    secrets,
    people,
  );
  await Promise.all([renderPhoneSecrets(secrets), renderPhonePeople(people)]);
}

function accessCard(entry: ProjectAccessEntry, failed = false): HTMLElement {
  const text = ui();
  const card = el("div", "phone-card");
  const name = el("bdi", "phone-card-name", entry.project);

  // Shown as chosen at once; the card is rebuilt from the answer, or from
  // what it was when the save fails.
  const change = (patch: Partial<ProjectAccess>): void => {
    const pending = accessCard({ ...entry, ...patch });
    for (const control of pending.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
      "button, input",
    )) {
      control.disabled = true;
    }
    card.replaceWith(pending);
    void window.jarvis
      .setProjectAccess(entry.project, patch)
      .then((entries) => {
        pending.replaceWith(
          accessCard(entries.find((e) => e.project === entry.project) ?? { ...entry, ...patch }),
        );
        // A level decides whether this project's secrets may go.
        const secrets = document.getElementById("settings-phone-secrets");
        if (secrets !== null) void renderPhoneSecrets(secrets);
      })
      .catch((error: unknown) => {
        console.error(`settings: setProjectAccess failed: ${String(error)}`);
        pending.replaceWith(accessCard(entry, true));
      });
  };

  const levels = el("div", "phone-levels");
  levels.setAttribute("role", "group");
  levels.setAttribute("aria-label", text.accessFor(entry.project));
  for (const level of LEVELS) {
    const button = el("button", "phone-level", text.level[level]) as HTMLButtonElement;
    button.type = "button";
    button.setAttribute("aria-pressed", String(level === entry.phone));
    button.addEventListener("click", () => {
      if (level !== entry.phone) change({ phone: level });
    });
    levels.append(button);
  }

  const runner = el("label", "phone-runner");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = entry.runner === "jobs";
  box.addEventListener("change", () => change({ runner: box.checked ? "jobs" : "off" }));
  runner.append(box, el("span", "", text.runnerSwitch));

  card.append(name, levels, note(text.explain[entry.phone]), runner, note(text.runnerNote));
  if (failed) card.append(warning(text.saveFailed(entry.project)));
  return card;
}

let syncRead = 0;

export async function renderPhoneSync(devices: readonly RemoteDeviceStatus[]): Promise<void> {
  const host = document.getElementById("settings-phone-sync");
  if (host === null) return;
  label("settings-sync-title", ui().syncNav);
  const read = ++syncRead;
  if (devices.length === 0) {
    host.replaceChildren(note(ui().noPhones));
    return;
  }
  let report: TodoSyncReportEntry[] | undefined;
  try {
    report = await window.jarvis.todosSyncReport();
  } catch {
    report = undefined;
  }
  // A later call has newer devices.
  if (read !== syncRead) return;
  host.replaceChildren(
    ...(report === undefined ? [warning(ui().syncLoadFailed)] : []),
    ...devices.map((device) =>
      syncCard(
        device,
        report?.find((r) => r.deviceId === device.id),
        report !== undefined,
      ),
    ),
  );
}

function syncCard(
  device: RemoteDeviceStatus,
  entry: TodoSyncReportEntry | undefined,
  known: boolean,
): HTMLElement {
  const text = ui();
  const card = el("div", "phone-card phone-sync-device");
  const head = el("div", "phone-card-head");
  head.append(
    el("bdi", "phone-card-name", device.name),
    el(
      "span",
      device.connected ? "phone-tag phone-tag--on" : "phone-tag",
      device.connected ? text.connected : text.notConnected,
    ),
  );
  card.append(head);
  if (known) {
    card.append(
      note(entry?.lastSyncAt === undefined ? text.neverSynced : text.lastSynced(entry.lastSyncAt)),
    );
  }
  if (!device.connected) card.append(note(text.offlineNote));
  if (entry !== undefined && entry.refused.length > 0) {
    const list = el("ul", "phone-refused");
    for (const refused of entry.refused) {
      const when =
        refused.at === undefined
          ? ""
          : ` · ${new Date(refused.at).toLocaleString(PRIMARY_LANGUAGE)}`;
      list.append(el("li", "", `${text.refused(refused.kind, refused.reason)}${when}`));
    }
    card.append(el("div", "phone-refused-title", text.refusedTitle), list);
  }
  return card;
}
