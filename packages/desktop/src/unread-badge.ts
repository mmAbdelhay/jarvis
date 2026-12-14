// The app icon's unread count (macOS Dock, Linux launcher): every unread chat message in every
// conversation, replies in threads included. It follows `chat:update` pushes, so it is right
// while the window is hidden or minimised; the renderer's own badges (nav, top bar) are drawn
// from the same list (renderer/chat-unread.ts). Electron has no count badge on Windows: the
// taskbar flash of desktop-alerts.ts is what that platform gets.

type Summary = { unread?: unknown };

export type UnreadBadge = {
  /** Reads the list now (startup, sign-in). */
  refresh(): void;
  /** Feed every core push here; only `chat:update` matters. */
  handle(channel: string, payload?: unknown): void;
};

export function createUnreadBadge(deps: {
  /** The conversations (`chat:list`). */
  list(): Promise<readonly Summary[]>;
  /** Sets the icon's count; 0 clears it. */
  setCount(n: number): void;
  /** A burst of pushes is one read. */
  delayMs?: number;
}): UnreadBadge {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let shown = -1;
  let seq = 0;
  const read = (): void => {
    const mine = ++seq;
    deps.list().then(
      (list) => {
        if (mine !== seq) return;
        const n = list.reduce<number>(
          (sum, c) => sum + (typeof c.unread === "number" && c.unread > 0 ? c.unread : 0),
          0,
        );
        if (n === shown) return;
        shown = n;
        deps.setCount(n);
      },
      () => undefined,
    );
  };
  return {
    refresh: read,
    handle(channel, payload) {
      // Signing in after launch: the count is read again (the list was empty while signed out).
      const signIn =
        channel === "collab:update" &&
        typeof payload === "object" &&
        payload !== null &&
        "state" in payload;
      if (channel !== "chat:update" && !signIn) return;
      clearTimeout(timer);
      timer = setTimeout(read, deps.delayMs ?? 150);
    },
  };
}
