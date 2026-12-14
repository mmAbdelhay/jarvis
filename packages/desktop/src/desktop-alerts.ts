// Native collaboration alerts (beta 5): the core's "collab:alert" pushes, shown by main as
// Electron Notifications, never by the window alone, so they appear when the window is hidden,
// minimised or behind other apps. Nothing here imports electron (main.ts binds it), so every
// path is testable.
//
// - A message: skipped when the window has focus and shows that conversation; otherwise a silent
//   native notification (the window plays the message sound, so macOS's own sound would double
//   it); a click focuses Jarvis and opens the conversation.
// - An incoming call: Accept and Decline buttons where the system has them (macOS), a click that
//   opens the call elsewhere (Linux and Windows show the call toast), the Dock bounce (macOS,
//   critical) or a flashing frame; all of it stops when the call stops ringing here.
// - A missed call, "@x is online", anything else: a plain notification; a click focuses Jarvis
//   (and opens that person, when there is one).
import type { CollabAlert } from "./core/collab-alerts.js";

export type NativeNotification = {
  show(): void;
  close(): void;
  on(event: "click" | "close" | "show", listener: () => void): void;
  /** macOS: the system refused to post it (an unsigned bundle, notifications turned off). */
  on(event: "failed", listener: (event: unknown, error: string) => void): void;
  on(event: "action", listener: (event: unknown, index: number) => void): void;
};

export type NotificationOptions = {
  title: string;
  body: string;
  silent: boolean;
  actions?: { type: "button"; text: string }[];
  closeButtonText?: string;
};

export type DesktopAlertsDeps = {
  platform: NodeJS.Platform;
  supported(): boolean;
  create(options: NotificationOptions): NativeNotification;
  /** The window has focus (or one of its pop-outs). */
  isFocused(): boolean;
  /** Shows, restores and focuses the main window. */
  focus(): void;
  /** Main → window: open that conversation or person. */
  open(target: { conv?: string; login?: string; thread?: string }): void;
  /** Main → window: Accept/Decline pressed on a call's notification. */
  callAction(call: string, action: "accept" | "decline"): void;
  /** macOS Dock bounce (critical: until the app is focused); its id. */
  bounce?(): number;
  cancelBounce?(id: number): void;
  /** Linux and Windows: flash the window's frame. */
  flash?(on: boolean): void;
  /** One line in main's log (a notification the system refused). */
  log?(line: string): void;
  /** How long the test notification waits for the system's answer; default 10 s. */
  testWaitMs?: number;
  labels: { accept: string; decline: string; test: string; testBody: string };
};

export type DesktopAlerts = {
  handle(alert: CollabAlert): void;
  /** The conversation (and open thread panel) the window shows now (chat:viewing). */
  setViewing(conv: string | undefined, thread?: string): void;
  /** Settings' "Send a test notification": unsupported where the system has none; `failed` (the
   *  system's reason) when it refused to post; otherwise supported with no failure. */
  test(): Promise<{ supported: boolean; failed?: string; unconfirmed?: true }>;
};

export function createDesktopAlerts(deps: DesktopAlertsDeps): DesktopAlerts {
  let viewing: string | undefined;
  let viewingThread: string | undefined;
  /** Live call notifications, by call: closed (with the bounce) when the call stops ringing. */
  const calls = new Map<string, { note?: NativeNotification; bounce?: number }>();
  /** Kept referenced: a garbage-collected Notification loses its click handler. */
  const live = new Set<NativeNotification>();

  const show = (
    options: NotificationOptions,
    onClick: () => void,
    /** Listeners to attach before show(), so an answer given at once is not missed. */
    early?: (note: NativeNotification) => void,
  ): NativeNotification | undefined => {
    if (!deps.supported()) return undefined;
    const note = deps.create(options);
    live.add(note);
    note.on("click", () => {
      onClick();
      live.delete(note);
    });
    note.on("close", () => live.delete(note));
    note.on("failed", (_event, error) => {
      live.delete(note);
      deps.log?.(`notification not delivered: ${error}`);
    });
    early?.(note);
    note.show();
    return note;
  };

  const endCall = (call: string): void => {
    const c = calls.get(call);
    if (c === undefined) return;
    calls.delete(call);
    c.note?.close();
    if (c.bounce !== undefined) deps.cancelBounce?.(c.bounce);
    if (deps.platform !== "darwin") deps.flash?.(false);
  };

  return {
    setViewing(conv, thread) {
      viewing = conv;
      viewingThread = thread;
    },

    handle(a) {
      switch (a.kind) {
        case "message": {
          // Looking right at it: the thread shows it, nothing else to do.
          // (A reply is only seen when its own thread panel is open.)
          if (
            deps.isFocused() &&
            a.conv !== undefined &&
            a.conv === viewing &&
            (a.thread === undefined || a.thread === viewingThread)
          ) {
            return;
          }
          const target = {
            ...(a.conv ? { conv: a.conv } : {}),
            ...(a.thread ? { thread: a.thread } : {}),
            ...(a.login ? { login: a.login } : {}),
          };
          show({ title: a.title, body: a.body, silent: true }, () => {
            deps.focus();
            deps.open(target);
          });
          return;
        }
        case "call": {
          const call = a.call;
          if (call === undefined || calls.has(call)) return;
          const mac = deps.platform === "darwin";
          const note = show(
            {
              title: a.title,
              body: a.body,
              // The window rings (call-audio.ts); the notification itself is silent.
              silent: true,
              ...(mac
                ? {
                    actions: [{ type: "button" as const, text: deps.labels.accept }],
                    closeButtonText: deps.labels.decline,
                  }
                : {}),
            },
            () => deps.focus(),
          );
          note?.on("action", (_event, index) => {
            if (index !== 0) return;
            deps.focus();
            deps.callAction(call, "accept");
            endCall(call);
          });
          // macOS's close button is the Decline label: closing it declines.
          if (mac) {
            note?.on("close", () => {
              if (!calls.has(call)) return;
              deps.callAction(call, "decline");
              endCall(call);
            });
          }
          const entry: { note?: NativeNotification; bounce?: number } = {};
          if (note !== undefined) entry.note = note;
          if (mac) {
            const id = deps.bounce?.();
            if (id !== undefined) entry.bounce = id;
          } else deps.flash?.(true);
          calls.set(call, entry);
          return;
        }
        case "call-end":
          if (a.call !== undefined) endCall(a.call);
          return;
        default:
          show({ title: a.title, body: a.body, silent: false }, () => {
            deps.focus();
            if (a.login !== undefined) deps.open({ login: a.login });
          });
      }
    },

    test() {
      if (!deps.supported()) return Promise.resolve({ supported: false });
      return new Promise((resolve) => {
        // No answer in time is "unknown", never "sent": macOS can drop one without a word.
        const timer = setTimeout(
          () => resolve({ supported: true, unconfirmed: true }),
          deps.testWaitMs ?? 10_000,
        );
        const done = (result: { supported: boolean; failed?: string }): void => {
          clearTimeout(timer);
          resolve(result);
        };
        const note = show(
          { title: deps.labels.test, body: deps.labels.testBody, silent: false },
          () => deps.focus(),
          (n) => {
            n.on("show", () => done({ supported: true }));
            n.on("failed", (_event, error) => done({ supported: true, failed: error }));
          },
        );
        if (note === undefined) done({ supported: false });
      });
    },
  };
}
