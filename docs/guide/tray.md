# Tray icon

While Jarvis is open it shows an icon in the system tray (the menu bar on
macOS), also when its window is minimised or behind other apps.

## The red dot

The dot is on when something is unread:

- a chat message, replies in threads included;
- a missed call, or a pull request that is your turn, in the
  [Activity list](people-and-chat.md);
- a contact request, until you accept or decline it.

The rest goes when you read it in Jarvis. The dot stays on during Do not disturb,
which stops the interruptions and not the messages. Agents never turn it on.

The number on the app's own icon (the Dock, or the Linux launcher) is separate
and counts chat messages only.

## The menu

On Linux and macOS a click opens the menu. On Windows a left click opens Jarvis
and a right click opens the menu.

| Item | What it does |
|---|---|
| **Open Jarvis** | Brings the window forward |
| **3 unread** | Opens the People view, with the Activity list open when no chat is unread, or the Inbox when only contact requests are waiting. Shown only when something is unread |
| **2 working, 1 waiting for you** | Your agents now. Opens the Office. Shown only when an agent is working or waiting for an answer |
| **Set status** | Your status, with the same marks as in the app. **Out of office…** opens its dialog, for the end date and the reply |
| **Do not disturb** | Turns it on or off. The same setting as in **Set status** |
| **Settings…** | Opens Settings |
| **Quit Jarvis** | Quits, as closing the window does |

**Set status** and **Do not disturb** need you to be signed in to
[collaboration](collaboration.md).

## Closing the window

Closing the window quits Jarvis, and the icon goes with it. With
[Keep Jarvis running in the background](background-daemon.md) on, your terminals
and agents carry on without a window, but there is no icon and no desktop
notification until you open Jarvis again. To keep both, minimise the window.

## No icon on Linux

GNOME shows tray icons only with the **AppIndicator and KStatusNotifierItem
Support** extension. Ubuntu includes it; on other distributions, install it from
your package manager or extensions.gnome.org. Without it Jarvis works the same,
with no icon.
