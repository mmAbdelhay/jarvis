---
title: This phone
description: "Run Jarvis on the phone or tablet itself, so work goes on with the laptop off, and bring your accounts, skills and programs along."
---

# This phone

An Android phone, an iPhone or an iPad can be a Jarvis machine of its own: a Linux inside the app, with terminals, Claude Code, git, databases and a browser. You keep working with the laptop off, and send the work back later. It needs a screen lock and about 6 GB free with every pack: a 64-bit Android phone, or an iPhone or iPad with 4 GB of memory, iOS 18 and a Mac that installed Jarvis on it. It is not available in the browser client.

This page says "phone" for all of them. What is different on an iPhone or iPad is under [iPhone and iPad](#iphone-and-ipad).

## Set it up

1. Install the Jarvis app on the phone.
2. On the laptop, open **Settings → Phones and tablets**, choose **Android phone or tablet**, go to **Work without this computer** and press **Look at my work**. The assistant asks a few questions and puts your image together. Press **Build my image**.
3. Plug the phone in with its charging cable and press **Send to this phone**. Android asks once whether Jarvis may open; then press **Install** on the phone. No developer settings are needed.
4. Pair the phone with the laptop, if it is not paired yet.
5. In **Settings → Phone access**, every project starts as *Live only*, which means it cannot be copied. Raise the ones you want on the phone.
6. On the phone, open **Projects on this phone** and copy a project, or [move your work](#move-work) there.

### The assistant

It is one of your own Claude accounts, which you choose, and it uses a little of that account's quota. It has no tools and only changes the list. It is told that account's skills and the parts on the list, never your other accounts' skills or the names of your projects. A line that looks like it holds a password is not passed on. Without a Claude account you change the list by hand.

### The build

The laptop downloads each program from its maker's own site, checks it against the tested image, and puts it together. Docker is not needed. Linux itself takes about 530 MB of downloads and 3 minutes on a normal connection; PHP with MySQL takes about 1.1 GB more. Finished parts are kept, so a second phone or a changed list needs only what is new.

- A download that does not answer is tried at another official address. If none answers, press **Try again** or **Leave it out**.
- When the cable comes out, plug it in again. It goes on where it stopped.
- On Linux, your user may need permission for USB devices before Jarvis sees the phone.

## iPhone and iPad

1. Put Jarvis on the device from your Mac: [iPhone and iPad](ios-install.md#with-a-mac-from-jarvis-itself).
2. On the Mac, open **Settings → Phones and tablets** and press **Work without this computer** beside the device.
3. Go through the assistant as above and press **Send to this phone**. The cable is not needed: the same Wi-Fi is enough. Then press **Install** on the device.

What is different from Android:

- **The Mac allows Linux once each time Jarvis starts.** Apple lets no app run a Linux at full speed without that. It happens by itself in about 20 seconds: the device must be unlocked, and on the cable or on the same Wi-Fi as the Mac, with Jarvis running there. After that you can leave with the device. If iOS closes Jarvis while you are away, your work is saved, and goes on the next time the Mac is near.
- **Linux pauses while you use another app or lock the screen.** It is saved in a few seconds. When you come back, the same programs go on, even if iOS closed Jarvis in between. A long build or a running Claude session does not go on in the background. **Known problem:** leaving in the middle of a very large download can stop Linux instead. Files already saved stay; start it again with the Mac near.
- **People on phone** works only while Jarvis is on screen.
- With a newer chip (A15, M2 and later) this has not been tried yet.

## Build your phone

A Jarvis built from source shows this instead of **Set up a phone**, for a phone that already has its Linux.

**Build your phone**, in the same place on the laptop, finds what your work needs.

1. Tick the accounts and projects. Press **Use suggestions**, or **Let me choose** to see each part and why it is suggested.
2. On the phone, open **Accounts** and press **Get everything from the laptop**.
3. The phone shows the list. Press **Install all**.

Jarvis finds the parts by reading your skills and projects. It runs nothing, and does not read files that look secret. A part is one of:

- **Ready-made**: a pack such as PHP with MySQL, Go, the browser, the editor, Copilot or Codex.
- **Installed by the phone**: a package from Debian, npm or PyPI, by its plain name.
- **Does not go to the phone**: Mac-only programs, Docker, and tools that reach outside servers. Docker is replaced by the phone's own services.

Under **Let me choose** you can also press **Ask … for more**. Each ticked Claude account then reads its own skills, rules and memories and names what else is needed. This uses that account's quota. Its suggestions are marked **From AI** and are not ticked until you tick them. Codex and Copilot accounts are not asked.

Each account also gets a short guide that says what to use on the phone instead. It is added below the account's own instructions, on the phone only. You can edit every line before sending.

An update of the image removes the packs. The phone then offers to add them again, and installs its own packages by itself.

## What comes along

**Get everything from the laptop** brings, for the ticked accounts: skills, settings, instructions, tools, plugins, shell shortcuts, git settings and memories. Memories go both ways. Nothing you delete on the phone is deleted on the laptop.

**Accounts** on the phone lists every account and what still needs a sign-in:

- **Claude, Codex and Copilot** are signed in on the phone itself, once per account. Their sign-ins renew themselves, so a copy could sign the laptop out. **Sign in to all** opens a terminal and goes through them one after another. Before each one, switch the browser to that account.
- **GitHub** accounts can come from the laptop: tick them there under **Settings → Phone access → Sign-ins on phone**. An account whose sign-in cannot be copied says so. **Add another account** signs one in on the phone. The account that was the default stays it.

A project moved to the phone keeps the GitHub account it has on the laptop. If the laptop cannot tell which one that is, choose it in the project's card. While that account is not signed in on the phone, a push stops and names it, and never goes out as another account.

When a file was changed on both sides, the phone asks which one to keep.

## Move work

One press takes a project from one side to the other: its branch and commits, the files you have not finished, and the Claude chats you tick.

- **On the phone**: press **Move work** on Home, then **Move work here**, or **Move work to the laptop**. The list of what will move comes first.
- **On the laptop**: press **Move work** in the Workspace, or open **Settings → Phone access**. The phone carries the work, so the move waits until Jarvis is open on it.
- **Move everything** does all projects that may move. It takes recent chats only.

What to expect:

- If Claude is in the middle of a step or asks something, the move waits for it.
- Unfinished files are never committed to your branch. The side they leave keeps them until the other side has them, and then sets a copy aside for two weeks. **Put back** brings it back.
- A move that is cut goes on where it stopped. With Jarvis open it does so by itself once the laptop answers again; if a fingerprint is needed, press **Carry on**.
- When both sides changed, nothing is touched until you choose. The other side's changes can be set aside, or the work goes to a new branch.
- **Live only** projects do not move. **Read** projects move to the phone and not back, and the laptop keeps its copy as it was.
- Files with settings such as `.env`, databases, running servers and other worktrees stay where they are. A changed file kept in Git LFS may arrive as its pointer only.

## Your todos

Your own todos are the same on the laptop and on This phone: the lists of your own, and those of projects the phone may hold. They sync when the laptop is in reach, and with **Sync now** under **Sync**, which also shows what still waits.

- When both sides changed a todo, the newest version of each part stays, with every comment and sub-task from both.
- A todo deleted on the laptop goes from the phone too. One deleted on the phone stays on the laptop.
- A **Live only** or **Read** project takes no todos from the phone. They stay on the phone and Sync says so.
- A todo from a project that only the phone has goes to a list of that name on the laptop.

## People with the laptop off

With **People on phone** on, the phone takes over your chats, shared todos and calls when the laptop goes away, and gives them back when it returns. Only one of the two is active at a time.

## Limits

- No Docker. MySQL, Redis, MariaDB and others run as services instead.
- The browser runs without its own sandbox. Use it for sites you trust, such as your own test sites.
- Android can stop the app when memory is low. What was running starts again when you open it.
- Heavy work uses the battery.
