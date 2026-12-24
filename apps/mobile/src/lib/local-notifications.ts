// The real sink for connected-mode notifications (connected-notifier.ts): messages, requests
// and missed calls go through expo-notifications as local notifications on their own Android
// channels (so sound and importance are the person's to set in system settings); an incoming
// call goes to the native module, which rings full-screen with Accept and Decline.
//
// Native modules load inside functions only (the native-notifications.ts rule), so importing
// this file never reaches one during a Vitest run; `buildLocalSink` is tested over fakes.
import type { Language } from "./i18n";
import { t } from "./i18n";
import { loadExpoNotifications } from "./native-notifications";
import type { CallNote, LocalNote, NoteChannel, NotifySink } from "./connected-notifier";

declare function require(id: string): unknown;

export type LocalNotificationsModule = {
  scheduleNotificationAsync(request: {
    identifier: string;
    content: { title: string; body: string; data: Record<string, unknown>; sound?: boolean };
    trigger: { channelId: string } | null;
  }): Promise<string>;
  dismissNotificationAsync(id: string): Promise<void>;
  setNotificationChannelAsync(
    id: string,
    channel: { name: string; importance: number; showBadge?: boolean; vibrationPattern?: number[] },
  ): Promise<unknown>;
  AndroidImportance: { HIGH: number; DEFAULT: number; LOW: number };
};

export type CallNative = {
  showCall(
    id: string,
    title: string,
    body: string,
    video: boolean,
    accept: string,
    decline: string,
    caller?: string,
    rtl?: boolean,
  ): void;
  cancelCall(id: string): void;
};

export const CHANNEL_ID: Record<NoteChannel, string> = {
  messages: "jarvis-messages",
  quiet: "jarvis-quiet",
  requests: "jarvis-requests",
  missed: "jarvis-missed",
};

const CHANNEL_NAME: Record<NoteChannel, Parameters<typeof t>[1]> = {
  messages: "notify.channel.messages",
  quiet: "notify.channel.quiet",
  requests: "notify.channel.requests",
  missed: "notify.channel.missed",
};

export type LocalSinkDeps = {
  notifications(): LocalNotificationsModule;
  /** Null where the native module is missing (iOS, an older build): calls are simply not rung. */
  native(): CallNative | null;
  language(): Language;
  platform(): "ios" | "android";
};

export function buildLocalSink(deps: LocalSinkDeps): NotifySink {
  const ensured = new Set<string>();
  async function ensureChannel(channel: NoteChannel): Promise<void> {
    const key = `${channel}:${deps.language()}`;
    if (ensured.has(key) || deps.platform() !== "android") return;
    const N = deps.notifications();
    const importance =
      channel === "messages"
        ? N.AndroidImportance.HIGH
        : channel === "quiet"
          ? N.AndroidImportance.LOW
          : N.AndroidImportance.DEFAULT;
    await N.setNotificationChannelAsync(CHANNEL_ID[channel], {
      name: t(deps.language(), CHANNEL_NAME[channel]),
      importance,
      showBadge: channel !== "quiet",
      ...(channel === "messages" ? { vibrationPattern: [0, 200, 100, 200] } : {}),
    });
    ensured.add(key);
  }
  return {
    async show(note: LocalNote): Promise<void> {
      await ensureChannel(note.channel);
      await deps.notifications().scheduleNotificationAsync({
        identifier: note.id,
        content: {
          title: note.title,
          body: note.body,
          data: { local: true, ...note.data },
          sound: note.channel !== "quiet",
        },
        trigger: deps.platform() === "android" ? { channelId: CHANNEL_ID[note.channel] } : null,
      });
    },
    async cancel(id: string): Promise<void> {
      await deps.notifications().dismissNotificationAsync(id);
    },
    async showCall(note: CallNote): Promise<void> {
      deps
        .native()
        ?.showCall(
          note.id,
          note.title,
          note.body,
          note.video,
          note.acceptLabel,
          note.declineLabel,
          note.caller,
          note.rtl,
        );
    },
    async cancelCall(id: string): Promise<void> {
      deps.native()?.cancelCall(id);
    },
  };
}

export function createNativeLocalSink(language: () => Language): NotifySink {
  return buildLocalSink({
    notifications: () => loadExpoNotifications() as LocalNotificationsModule,
    native: () => {
      const mod = require("../../modules/jarvis-connected") as { default: CallNative | null };
      return mod.default;
    },
    language,
    platform: () =>
      (require("react-native") as { Platform: { OS: string } }).Platform.OS === "ios"
        ? "ios"
        : "android",
  });
}
