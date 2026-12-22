// Main → window: a push sent while the page is still loading has no listener yet and is lost, so
// it waits for the load. A window that is gone gets nothing.
export function whenLoaded(
  window: {
    isDestroyed(): boolean;
    webContents: {
      isLoading(): boolean;
      once(event: "did-finish-load", listener: () => void): unknown;
    };
  },
  send: () => void,
): void {
  if (window.isDestroyed()) return;
  if (window.webContents.isLoading()) window.webContents.once("did-finish-load", send);
  else send();
}
