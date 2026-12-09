import type { Contact } from "@jarvis/core";
import type { CollabUpdate } from "../src/core/collab-service.js";
import type { RendererApi } from "../src/ipc.js";

type Api = Pick<RendererApi, "collabContacts" | "onCollab">;

/**
 * Keeps a panel's contact list current: read once now, again on every collab push (a push that
 * carries the list is used as is), and again whenever `root` scrolls into view. Collab may not be
 * ready when a panel mounts, and contacts added later must show up without a reload.
 * Returns a stop function; `onList` is never called after it.
 */
export function watchContacts(
  root: HTMLElement,
  api: Api,
  onList: (contacts: Contact[]) => void,
  /** Every push, before it is acted on. A presence push is then not worth a contacts read. */
  onUpdate?: (update: CollabUpdate) => void,
): () => void {
  let stopped = false;
  let inFlight = false;
  let again = false;

  const deliver = (list: Contact[]): void => {
    if (!stopped) onList(list);
  };
  const refetch = (): void => {
    if (stopped) return;
    if (inFlight) {
      again = true;
      return;
    }
    inFlight = true;
    api
      .collabContacts()
      .then(deliver)
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
        if (again) {
          again = false;
          refetch();
        }
      });
  };

  api.onCollab((update: CollabUpdate) => {
    if (stopped) return;
    onUpdate?.(update);
    if ("contacts" in update) deliver(update.contacts);
    else if ("presence" in update && onUpdate !== undefined) return;
    else refetch();
  });

  let observer: IntersectionObserver | undefined;
  if (typeof IntersectionObserver === "function") {
    observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) refetch();
    });
    observer.observe(root);
  }
  refetch();

  return () => {
    stopped = true;
    observer?.disconnect();
  };
}
