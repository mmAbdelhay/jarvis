import { describe, expect, it, vi } from "vitest";
import { buildLocalSink, type LocalNotificationsModule } from "./local-notifications";

function setup(platform: "android" | "ios" = "android", native = true) {
  const schedule = vi.fn(
    async (_request: Parameters<LocalNotificationsModule["scheduleNotificationAsync"]>[0]) => "id",
  );
  const dismiss = vi.fn(async () => undefined);
  const channel = vi.fn(async () => undefined);
  const module: LocalNotificationsModule = {
    scheduleNotificationAsync: schedule,
    dismissNotificationAsync: dismiss,
    setNotificationChannelAsync: channel,
    AndroidImportance: { HIGH: 4, DEFAULT: 3, LOW: 2 },
  };
  const showCall = vi.fn();
  const cancelCall = vi.fn();
  const sink = buildLocalSink({
    notifications: () => module,
    native: () => (native ? { showCall, cancelCall } : null),
    language: () => "en",
    platform: () => platform,
  });
  return { sink, schedule, dismiss, channel, showCall, cancelCall };
}

const NOTE = {
  id: "chat:x",
  channel: "messages" as const,
  title: "Jarvis",
  body: "Alice: hi",
  data: { kind: "chat" as const, conv: "a".repeat(22) },
};

describe("the local notification sink", () => {
  it("creates the channel once, then schedules on it with a sound and the local flag", async () => {
    const t = setup();
    await t.sink.show(NOTE);
    await t.sink.show({ ...NOTE, id: "chat:y" });
    expect(t.channel).toHaveBeenCalledTimes(1);
    expect(t.channel).toHaveBeenCalledWith(
      "jarvis-messages",
      expect.objectContaining({ name: "Messages", importance: 4 }),
    );
    expect(t.schedule).toHaveBeenCalledWith({
      identifier: "chat:x",
      content: {
        title: "Jarvis",
        body: "Alice: hi",
        data: { local: true, kind: "chat", conv: "a".repeat(22) },
        sound: true,
      },
      trigger: { channelId: "jarvis-messages" },
    });
  });

  it("a quiet note sits on a low-importance channel and has no sound", async () => {
    const t = setup();
    await t.sink.show({ ...NOTE, channel: "quiet" });
    expect(t.channel).toHaveBeenCalledWith(
      "jarvis-quiet",
      expect.objectContaining({ importance: 2, showBadge: false }),
    );
    expect(t.schedule.mock.calls[0]?.[0]).toMatchObject({ content: { sound: false } });
  });

  it("iOS has no channels: an immediate trigger", async () => {
    const t = setup("ios");
    await t.sink.show(NOTE);
    expect(t.channel).not.toHaveBeenCalled();
    expect(t.schedule.mock.calls[0]?.[0]).toMatchObject({ trigger: null });
  });

  it("an incoming call goes to the native module, which rings full-screen", async () => {
    const t = setup();
    await t.sink.showCall({
      id: "C".repeat(22),
      title: "Alice",
      body: "Incoming voice call",
      video: false,
      acceptLabel: "Accept",
      declineLabel: "Decline",
      caller: "alice",
      rtl: false,
    });
    expect(t.showCall).toHaveBeenCalledWith(
      "C".repeat(22),
      "Alice",
      "Incoming voice call",
      false,
      "Accept",
      "Decline",
      "alice",
      false,
    );
    await t.sink.cancelCall("C".repeat(22));
    expect(t.cancelCall).toHaveBeenCalledWith("C".repeat(22));
  });

  it("without the native module a call is simply not rung", async () => {
    const t = setup("android", false);
    await expect(
      t.sink.showCall({
        id: "x",
        title: "A",
        body: "b",
        video: false,
        acceptLabel: "a",
        declineLabel: "d",
      }),
    ).resolves.toBeUndefined();
  });
});
