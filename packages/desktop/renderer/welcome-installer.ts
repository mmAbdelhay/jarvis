import type { PrerequisiteId } from "@jarvis/platform";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { InstallQueue, type QueueSnapshot } from "./welcome-model.js";

// The one install queue every wizard step shares, and the status-bar item
// that keeps showing it after the wizard is gone.
//
// A module singleton on purpose: the installs the user asked for do not stop
// because they pressed Open Jarvis, so the thing running them cannot belong to
// the overlay. Failures stay in the bar until the next install batch starts
// (or until clicked, which retries them), so closing the wizard never turns
// "it failed" into silence.

export type InstallerBridge = {
  installPrerequisite(id: string): Promise<{ ok: boolean; detail?: string }>;
  onInstallOutput(cb: (output: { id: string; chunk: string }) => void): void;
};

let queue: InstallQueue | undefined;

/** Creates the queue on first use, wires the bridge's output stream to it and
 *  the status bar to it. Later calls return the same queue. */
export function startInstaller(bridge: InstallerBridge): InstallQueue {
  if (queue !== undefined) return queue;
  const created = new InstallQueue((id) => bridge.installPrerequisite(id));
  queue = created;
  // Output is tagged with what main is installing, which may be another
  // screen's install: the queue only reads its own item's.
  bridge.onInstallOutput((output) => created.noteOutput(output.chunk, output.id));
  created.subscribe(renderInstallStatus);
  document.getElementById("install-status")?.addEventListener("click", () => {
    for (const item of created.snapshot().items) {
      if (item.state === "failed") created.retry(item.id);
    }
  });
  return created;
}

export function installer(): InstallQueue | undefined {
  return queue;
}

/** What the footer and the status bar both say about a snapshot. */
export function installSummary(snapshot: QueueSnapshot): {
  text: string;
  state: "idle" | "running" | "failed";
  percent: number | undefined;
  /** Why the last failure failed, when the installer said. */
  detail?: string;
} {
  const language = PRIMARY_LANGUAGE;
  if (snapshot.active && snapshot.current !== undefined) {
    return {
      state: "running",
      percent: snapshot.percent,
      text: MESSAGES.welcomeText("installingItem", language, {
        name: MESSAGES.prerequisiteName(snapshot.current as PrerequisiteId, language),
        n: snapshot.position,
        m: snapshot.total,
      }),
    };
  }
  const failed = snapshot.items.filter((item) => item.state === "failed");
  if (failed.length > 0) {
    const last = failed[failed.length - 1];
    return {
      state: "failed",
      percent: undefined,
      ...(last?.detail === undefined ? {} : { detail: last.detail.slice(0, 300) }),
      text: MESSAGES.welcomeText("installFailedItem", language, {
        name: MESSAGES.prerequisiteName((last?.id ?? "agent") as PrerequisiteId, language),
      }),
    };
  }
  return {
    state: "idle",
    percent: undefined,
    text: snapshot.total > 0 ? MESSAGES.welcomeText("installsDone", language) : "",
  };
}

/** The status bar's item. Absent from a document that has no status bar
 *  (most test harnesses): a no-op, not an error. */
export function renderInstallStatus(snapshot: QueueSnapshot): void {
  const item = document.getElementById("install-status");
  if (item === null) return;
  const summary = installSummary(snapshot);
  const text = document.getElementById("install-status-text");
  const percent = document.getElementById("install-status-pct");
  // An idle queue that finished cleanly says so for a moment, then goes.
  const visible = summary.state !== "idle";
  item.classList.toggle("install-status--on", visible);
  item.classList.toggle("install-status--bad", summary.state === "failed");
  item.title = summary.detail === undefined ? summary.text : `${summary.text}: ${summary.detail}`;
  if (text !== null) text.textContent = summary.text;
  if (percent !== null)
    percent.textContent = summary.percent === undefined ? "" : `${summary.percent}%`;
}
