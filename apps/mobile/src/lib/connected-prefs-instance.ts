import { createConnectedPrefs } from "./connected-prefs";
import { filePrefsStore } from "./prefs-file";

/** The app's one copy (Settings writes it, the connected-mode host reads it). */
export const connectedPrefs = createConnectedPrefs({
  store: filePrefsStore,
  localeTag: Intl.DateTimeFormat().resolvedOptions().locale,
});
void connectedPrefs.load().catch(() => undefined);
