/**
 * Keys a focused native view (Editor, Database, Cluster, a page) would swallow before Jarvis's
 * renderer sees them. Pure, so the rule is tested without Electron; electron-view.ts only binds it.
 */
export type HostKey = {
  key: string;
  meta: boolean;
  control: boolean;
  shift: boolean;
  alt: boolean;
};

export type HostedKeyInput = {
  type: string;
  key: string;
  meta: boolean;
  control: boolean;
  shift: boolean;
  alt: boolean;
};

/**
 * The key to hand to the main renderer, or undefined to leave it with the view.
 *
 * - Open the Inbox (Cmd+Shift+A, Ctrl+Shift+A elsewhere): from every view except a web page,
 *   which owns its own shortcuts.
 * - Accept (Cmd/Ctrl+Enter) and decline (Esc) a ringing call: only while the view is hidden,
 *   which is how a ringing call holds it. A visible Editor keeps its own Esc and Cmd+Enter.
 */
export function hostedKeyToForward(
  input: HostedKeyInput,
  view: { kind: string; visible: boolean },
  platform: NodeJS.Platform,
): HostKey | undefined {
  if (input.type !== "keyDown") return undefined;
  const mod = platform === "darwin" ? input.meta && !input.control : input.control && !input.meta;
  const forward = (): HostKey => ({
    key: input.key,
    meta: input.meta,
    control: input.control,
    shift: input.shift,
    alt: input.alt,
  });
  if (view.kind !== "web" && mod && input.shift && !input.alt && input.key.toLowerCase() === "a")
    return forward();
  if (view.visible) return undefined;
  if (input.key === "Enter" && mod && !input.shift && !input.alt) return forward();
  if (input.key === "Escape" && !input.meta && !input.control && !input.alt && !input.shift)
    return forward();
  return undefined;
}
