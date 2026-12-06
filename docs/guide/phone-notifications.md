# Phone notifications

The Jarvis phone app (Android) can tell you about new messages, incoming and missed calls and requests in two ways. Which one you get depends on how the app was built.

| | Connected mode (no Firebase) | Closed-app push (Firebase) |
|---|---|---|
| Works when | the app is open, or running in the background | the app is closed or the phone is restarted |
| Needs | nothing: it is the default | a free Firebase project and `google-services.json` in the build |
| How | the app keeps its bridge connection to your laptop and posts local notifications | the laptop sends an Expo push, delivered by Firebase |

## What you see without Firebase (connected mode)

Settings → Notifications → on. The phone asks for the notification permission once; if this build has no Firebase the switch **stays on** and says "On while Jarvis is connected to your laptop". Closed-app push needs the maintainer's Firebase setup (below).

While connected the app shows:

- new messages as "Name: preview" (turn **Show message previews in notifications** off for "@login sent you a message"),
- incoming calls as a full-screen call with **Accept** and **Decline** (Android 14 asks you to allow full-screen notifications once: Settings shows a button when it is not allowed),
- missed calls, new connect requests and requests waiting for your approval.

Busy keeps messages silent and Do not disturb shows none, the same as on the laptop. The conversation you have open is never notified.

**Stay connected in the background** (on by default, Android) runs a foreground service with one quiet notification, "Jarvis is connected", so the connection survives when you leave the app. It uses the `remoteMessaging` foreground service type with the `FOREGROUND_SERVICE_REMOTE_MESSAGING` permission (Android 14 requires a type; this one has no six-hour limit like `dataSync`). Turn it off in Settings → Notifications; notifications then arrive only while the app is open. Android may still stop background apps on some phones: allow Jarvis to run unrestricted in the phone's battery settings if messages are late.

## Setting up closed-app push (maintainers)

You do this once for the Jarvis release build. Self-builders do the same with their own project.

1. Create one free project at <https://console.firebase.google.com>. Google Analytics can stay off.
2. In the project, **Add app → Android**. The package name is `dev.jarvis.mobile` (self-builders: your own `android.package` in `apps/mobile/app.config.ts`). Skip the SDK steps.
3. Download **`google-services.json`** and put it at `apps/mobile/google-services.json`. It is gitignored: it is a per-project secret. `app.config.ts` uses it only if the file exists, so a checkout without it still builds, in connected mode.
4. In the Firebase console: **Project settings → Service accounts → Generate new private key** (the FCM v1 service-account key). Upload it to Expo: `eas credentials` → Android → the build profile → **Google Service Account Key for Push Notifications (FCM V1)**. See Expo's [FCM credentials](https://docs.expo.dev/push-notifications/fcm-credentials/) guide.
5. Build the APK as usual (`eas build`). Open Settings → Notifications on the phone: the switch now registers the phone for push, and the laptop must have remote push turned on (Settings → Remote access).

The two ways never double up: with push registered the app does not run connected mode.

## Troubleshooting

- **The switch turns off with "Permission denied" or "Blocked in system settings"**: allow Jarvis notifications in Android's app settings.
- **No call rings over the lock screen**: Android 14+ → Settings → Notifications in Jarvis → **Allow full-screen calls**.
- **Nothing arrives after a while in the background**: turn on Stay connected in the background, and set Jarvis to unrestricted battery use.
