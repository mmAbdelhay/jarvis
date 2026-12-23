# Phone notifications

The Jarvis phone app (Android) can tell you about new messages, incoming and missed calls and requests in two ways. Which one you get depends on how the app was built.

| | Connected mode | Push via your laptop's Firebase |
|---|---|---|
| Works when | the app is open, or running in the background | the app is closed too |
| Needs | nothing: it is the default | a free Firebase project that you set up once on the laptop |
| How | the app keeps its bridge connection to your laptop and posts local notifications | your laptop sends the push through your own Firebase project, and Firebase delivers it |

## Connected mode

Settings → Notifications → on. The phone asks for the notification permission once. Until your laptop has a Firebase setup the switch **stays on** and says "On while Jarvis is connected to your laptop". Closed-app push needs the setup below.

While connected the app shows:

- new messages as "Name: preview" (turn **Show message previews in notifications** off for "@login sent you a message"),
- incoming calls as a full-screen call with **Accept** and **Decline** (Android 14 asks you to allow full-screen notifications once: Settings shows a button when it is not allowed),
- missed calls, new connect requests and requests waiting for your approval.

Busy keeps messages silent and Do not disturb shows none, the same as on the laptop. The conversation you have open is never notified.

**Stay connected in the background** (on by default, Android) runs a foreground service with one quiet notification, "Jarvis is connected", so the connection survives when you leave the app. It uses the `remoteMessaging` foreground service type with the `FOREGROUND_SERVICE_REMOTE_MESSAGING` permission (Android 14 requires a type; this one has no six-hour limit like `dataSync`). Turn it off in Settings → Notifications; notifications then arrive only while the app is open. Android may still stop background apps on some phones: allow Jarvis to run unrestricted in the phone's battery settings if messages are late.

## Push via your laptop's Firebase

Each person uses their own free Firebase project, set up once on the laptop in **Settings → Remote access → Phone push (Firebase)**. Nothing is shared with other users and no Jarvis server is involved.

1. Open the Firebase console at <https://console.firebase.google.com> and create a project. Google Analytics can stay off.
2. Add an Android app with package `dev.jarvis.mobile`, then download `google-services.json`.
3. Go to **Project settings → Service accounts → Generate new private key**.
4. Load both files in the Phone push section (**Choose file…** or paste the text) and press **Save**. The status line then reads "Ready · project … · N phones registered".
5. On the phone: **Settings → Notifications** on.

**Send test notification** pushes one to every registered phone. **Remove** deletes the setup from the laptop; the phones registered to it go back to connected mode.

### What stays where

The service-account key is a **secret**. It stays on the laptop, is never sent to the phone, and is not shown again after Save (the box says "Saved. Paste a new key to replace it."). Keep the downloaded file private and delete it once saved. The phone only receives the public app settings from `google-services.json`.

Google sees only the **kind** of notification (message, call, request) and its **size**. The text, names and previews are sealed for your phone and are not readable by Google. The phone opens them locally.

### How the two modes interact

- The first laptop that registers a phone wins. Another laptop's setup does not take over; the phone shows "Connected mode · push comes from …" for it.
- With push registered the app does not run connected mode, and **Stay connected in the background** defaults to off. Turn it on if you also want the quiet "Jarvis is connected" notification.
- After the phone restarts without a live connection it posts "Jarvis is not connected · tap to reconnect". It does not reconnect by itself. Push still works without it.

### Limits

- After a phone restart, messages arrive after the first unlock.
- A force-stopped app gets nothing until you open it.
- The laptop must be awake and online: it is the one that sends the push.
- Android may delay delivery in the background. In Settings → Notifications, **Allow unrestricted battery** opens the battery setting for Jarvis. On Samsung, **Samsung: remove Jarvis from Sleeping apps** opens that list.

### Self-builders

If you build the APK yourself, you can instead put your `google-services.json` at `apps/mobile/google-services.json` (gitignored; use your own `android.package` from `apps/mobile/app.config.ts`) and upload the service-account key to Expo (`eas credentials`, FCM V1; see Expo's [FCM credentials](https://docs.expo.dev/push-notifications/fcm-credentials/) guide). Without the file the build still works, in connected mode.

## Troubleshooting

- **The switch turns off with "Permission denied" or "Blocked in system settings"**: allow Jarvis notifications in Android's app settings.
- **No call rings over the lock screen**: Android 14+ → Settings → Notifications in Jarvis → **Allow full-screen calls**.
- **Nothing arrives after a while in the background**: turn on Stay connected in the background, and set Jarvis to unrestricted battery use.
- **Ready, but nothing arrives**: on the phone allow unrestricted battery use and remove Jarvis from Sleeping apps (Samsung); make sure the laptop is awake and online; check that the phone notifications switch above the Phone push section is on; confirm the app was not force-stopped; after a restart, unlock the phone once. Then use **Send test notification**. Errors from Save and Send test are listed in [Troubleshooting](./troubleshooting.md#phone-push-firebase-errors).
