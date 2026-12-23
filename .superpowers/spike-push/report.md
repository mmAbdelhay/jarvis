# Spike report: closed-app FCM push with runtime Firebase config

Status: runtime init works; tests a, b, c done; d (reboot) pending user unlock.

## What was built (apps/mobile)
- `modules/jarvis-push` (Expo module, autolinked): `initFirebase`, `getFcmToken`, `setPushKey` (plain SharedPreferences in the spike);
  `JarvisMessagingService` (AES-256-GCM decrypt of `{v,kind,ct,iv}` to `{title,body}`, posts on its own channel);
  `PushInitProvider` (ContentProvider, runs at process start, initialises FirebaseApp from stored options).
  `build.gradle` adds `com.google.firebase:firebase-messaging:25.0.1`; no google-services plugin, no googleServicesFile.
- `plugins/android-push-spike.cjs`: `tools:node="remove"` on expo-notifications' `ExpoFirebaseMessagingService`.
- Throwaway: `app/spike-push.tsx` + an allow-list line in `src/lib/native-intent.ts` so `adb am start -d jarvis://spike-push?...` drives init.
- `scripts/spike-fcm-send.mjs`: RS256 JWT -> OAuth -> FCM v1 data-only HIGH message (`--gen-key` creates the push key file).

## Findings
1. Runtime init works with the stock APK (no google-services.json): FirebaseApp initialises from FirebaseOptions, a token is issued, FCM v1 send returns 200.
2. Merged manifest (`merged-manifest-evidence.txt`): `ExpoFirebaseMessagingService` count = 0; `JarvisMessagingService` (priority 100) is present beside Firebase's base `FirebaseMessagingService` (-500). Removal via the app-manifest plugin works.
3. **Design correction:** `ApplicationLifecycleListener` via `expo-module.config.json` is NOT a supported key. Expo only reaches app listeners through a legacy `Package` class that autolinking does not register; the listener never ran. Use a ContentProvider (like FirebaseInitProvider) instead. Verified: on a cold process log shows `PushInitProvider: initFromStore=true` before the message.
4. Cold process after a real swipe in Samsung recents: process was killed, FCM woke a new process, init from stored options at process start, message decrypted and notification posted (log + dumpsys record).
5. Before the provider existed, a cold-process message was still delivered and decrypted with FirebaseApp uninitialised (FirebaseMessaging logs "FirebaseApp has not being initialized"). GMS delivers to the service regardless; init matters for token/ack and sending.
6. Force-stop: nothing delivered, no process started, as the design says.
7. `native-intent.ts` is an allow-list: any new deep link needs an explicit entry.

## Tests
- a. Foreground: delivered, notification posted (channel jarvis-push-spike, importance 4). No suppression logic exists in the spike (design's foreground-skip not tested).
- b. Swiped from recents (`KEYCODE_APP_SWITCH` + `input swipe`, process confirmed gone with pidof): delivered, notification posted.
- c. `am force-stop`: not delivered, as expected.
- d. Reboot: pending (see below).

## Concerns
- Visual confirmation of a notification in the shade was via `dumpsys notification` + logcat, not a screenshot.
- Spike stores the push key and Firebase options in plain prefs; real build needs EncryptedSharedPreferences/Keystore. Credential-encrypted prefs are unreadable before first unlock after reboot (test d covers this).
- Samsung "Sleeping apps" not tested.
- Secrets: service-account file was only read by the sender script; the Firebase client options and a device token appeared in my adb/logcat output while testing (client identifiers, not secrets).
