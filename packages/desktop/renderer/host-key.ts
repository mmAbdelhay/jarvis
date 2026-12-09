/**
 * A key the focused native view (Editor, ...) swallowed, replayed as a keydown on the document so
 * the Inbox chord and the call window's accept/decline handlers see it like any other key.
 */
export type HostKeyInfo = {
  key: string;
  meta: boolean;
  control: boolean;
  shift: boolean;
  alt: boolean;
};

export function mountHostKeys(api: { onHostKey(cb: (key: HostKeyInfo) => void): void }): void {
  api.onHostKey((k) => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: k.key,
        metaKey: k.meta,
        ctrlKey: k.control,
        shiftKey: k.shift,
        altKey: k.alt,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}
