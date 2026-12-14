// What a tap on a connected-mode notification opens (local-notifications.ts sets `local: true`
// and a kind). Pure: the route is built only from the validated kind and id, never from a
// notification's text. Anything else is not ours and returns undefined.

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export function planLocalTap(data: unknown): { route: string } | undefined {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  const d = data as Record<string, unknown>;
  if (d.local !== true) return undefined;
  switch (d.kind) {
    case "chat": {
      if (typeof d.conv !== "string" || !ID.test(d.conv)) return { route: "/" };
      if (typeof d.thread === "string" && ID.test(d.thread)) {
        return { route: `/thread?conv=${d.conv}&root=${d.thread}` };
      }
      return { route: `/chat?conv=${d.conv}` };
    }
    case "inbox":
      return { route: "/inbox" };
    case "call":
      return { route: "/call" };
    case "home":
      return { route: "/" };
    default:
      return undefined;
  }
}

/** Where Accept on the call notification goes: the call screen, which shows the ringing call. */
export function acceptRoute(call: string): string {
  return ID.test(call) ? `/call?accept=${call}` : "/call";
}
