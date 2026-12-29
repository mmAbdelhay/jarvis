# iPhone and iPad

Jarvis runs on iPhone and iPad, but it is not in the App Store: that needs
Apple's paid developer programme. Instead, every
[release](https://github.com/mmAbdelhay/jarvis/releases) carries an
**unsigned app**, and you sign it onto your own devices with your own
**free Apple Account**. With a Mac, Jarvis does this for you. The free
account comes with fixed limits:

- **The app stops opening 7 days after signing** until it is renewed.
- **At most 3 apps like this on one device.**
- **No push notifications** — free signing strips that entitlement, so
  the laptop cannot ping the phone when an agent finishes. The app
  detects this and says so in Settings; everything else (pairing,
  terminals, sessions, voice, the Workspace tabs) works unchanged, and
  the in-app expiry warning still fires because it uses local
  notifications, which survive free signing.
- **A missed refresh is not data loss.** The app refuses to open until
  the next refresh; the pairing and settings survive as long as the app
  is not deleted.

A signature made with a free Apple ID only works on devices tied to that
Apple ID — nobody can sign once and hand out a working app. Without a
Mac, use SideStore below.

## With a Mac: from Jarvis itself

1. On the Mac, open **Settings → Phones and tablets** and choose
   **iPhone or iPad**.
2. **This Mac:** Jarvis checks for Xcode, Apple's free tool that signs the
   app, and opens the App Store if it is missing. Open Xcode once and agree
   to Apple's terms. If Xcode offers to download iOS, you do not need it.
3. **Apple Account:** sign in inside Xcode (Xcode → Settings → Accounts).
   Jarvis never sees the password.
4. **Your device:** plug it in, tap **Trust**, and turn on **Developer
   Mode** (Settings → Privacy & Security). The page notices each step.
5. **Install:** Jarvis gets the app from its own release, checks it, signs
   it and copies it over. The first time, allow it on the device under
   Settings → General → VPN & Device Management.
6. **Connect:** scan the code with the app.

The page then shows the days left. With 3 days or less, Jarvis renews the
app by itself when the device is connected, by cable or on the same Wi-Fi as
the Mac; you can switch that off, and **Renew now** always works. The Mac reminds you on the last day. A renewal
also installs the app of the Jarvis version on your Mac, and keeps your
pairing and settings.

**Work without this computer:** the device can also run Claude, terminals and
your projects in a Linux of its own. Press the button beside the device on
that page; see [This phone](this-phone.md#iphone-and-ipad). This needs the
Mac: an app installed with AltStore or SideStore still controls your
computers, but nothing there can allow its Linux to start.

If the app has stopped opening, do not delete it. Plug the device in and
renew.

The other ways below are for computers without Xcode.

## AltStore Classic + AltServer (Mac or Windows nearby)

Best when the desktop that runs Jarvis is a Mac or Windows machine on
your home network — refreshes happen over plain Wi-Fi in the background,
and **Tailscale can stay on**, since no VPN is involved.

> **AltStore Classic, not AltStore PAL.** The AltStore site leads with
> PAL, its app-marketplace edition that only exists where the law forces
> Apple to allow marketplaces (the EU, Japan, Brazil). Ignore it —
> **AltStore Classic** is the sideloading tool, it works worldwide, and
> it is what this page means everywhere it says AltStore.

1. Install [AltServer](https://altstore.io) on the computer (pick
   **AltStore Classic** on the site) and keep it running (it lives in
   the menu bar / tray).
2. Install AltStore onto the iPhone/iPad through AltServer (connect the
   device over USB once; enable Wi-Fi sync when it offers).
3. In AltStore on the device, add the Jarvis source —
   `https://mmabdelhay.github.io/jarvis/altstore/source.json` — and
   install Jarvis from it. Updates arrive there too. (Or download the
   IPA from the releases page and open it with AltStore directly.)
4. Done. Devices refresh whenever they share a Wi-Fi network with the
   computer while AltServer is running and signed in.

The one gap: more than 7 days away from that network and the app expires
until you are back. If that is your life, use SideStore instead.

## SideStore (no computer after setup)

Best for Linux desktops and for people often away from home. SideStore
refreshes **on the device itself** — no computer needed after the
one-time setup ([sidestore.io](https://sidestore.io); it needs a pairing
file and installs a local VPN profile).

Add the same source URL as above, install Jarvis, done.

**The Tailscale catch:** iOS allows one active VPN at a time, and
SideStore refreshes through its local VPN. If you pair with the laptop
over Tailscale, the refresh needs Tailscale toggled off for about a
minute. The app cannot do that switch itself — iOS only lets an app
control its own VPN configuration — but a Shortcuts automation can:

1. Open Shortcuts → Automation → new personal automation, time of day
   (say 4 am, daily), **Run Immediately**.
2. Actions, in order: *Disconnect Tailscale* (Tailscale exposes this
   action) → *Enable SideStore VPN* → SideStore's **Refresh All Apps**
   → *Disable SideStore VPN* → *Connect Tailscale*.

Daily rather than weekly, so one missed run (phone locked, off Wi-Fi)
costs nothing. Pairing over the local network is unaffected by all of
this — the VPN dance only matters for Tailscale users.

## Build from source in Xcode (developers)

A Mac with Xcode can build straight onto a cable-connected device with a
free Apple ID — no AltStore involved, same 7-day limit, refreshed by
hitting Run again:

1. Xcode → Settings → Accounts → add your Apple ID; it creates a free
   "Personal Team".
2. `cd apps/mobile && npx expo prebuild --platform ios`, then open
   `ios/Jarvis.xcworkspace`.
3. Target → Signing & Capabilities: tick "Automatically manage
   signing", pick the Personal Team, and change the bundle identifier
   to something unique (e.g. `com.yourname.jarvis`).
4. **Remove the Push Notifications capability** — free signing refuses
   it and the build fails otherwise. The app copes (see above).
5. Set the scheme to **Release** (Product → Scheme → Edit Scheme), so
   the JS bundle is embedded and the app works away from the Mac.
6. On the device: enable Developer Mode (Settings → Privacy & Security),
   plug in, select it in Xcode, Run. Then trust your certificate under
   Settings → General → VPN & Device Management.

## After installing

Pair the device exactly like the Android app: desktop → Settings →
Remote access → show the QR, scan it from the app — see
[Remote access](remote-access.md). On an iPad the app runs as a real
tablet app; the sidecar tabs (editor, database, cluster) are worth the
screen.

When fewer than 2 days of signature remain, the Dashboard shows a
warning banner and the app schedules a local "expires tomorrow"
notification. If you see either, plug the device in to the Mac, or run a
refresh in AltStore or SideStore.
