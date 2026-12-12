// Whether a chat message that arrives while the app is open may play its notification sound
// (Settings → General, kept in chat-local.json). It reaches only chat messages: missed calls,
// requests and invitations keep their sound. The sound itself is the system's, so the phone's
// own volume sets how loud it is.

let messageSound = true;

export function setMessageSoundOn(on: boolean): void {
  messageSound = on;
}

export const messageSoundEnabled = (): boolean => messageSound;

/** Whether a notification shown while the app is open may play its sound. */
export function soundFor(data: unknown): boolean {
  const kind =
    typeof data === "object" && data !== null ? (data as { kind?: unknown }).kind : undefined;
  return kind === "chat" ? messageSound : true;
}
