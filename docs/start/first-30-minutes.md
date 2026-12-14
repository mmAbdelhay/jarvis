---
title: Your first 30 minutes
description: A hands-on tutorial that takes you from an empty Jarvis to an agent, a commit, a todo, a paired phone and a shared task.
---

# Your first 30 minutes

This tutorial walks you through the everyday loop in nine steps: add a project, start an agent, talk to it, open a Workspace tab, commit, track the work as a todo, pair your phone, invite a colleague and share a task. It is for someone who has just [installed Jarvis](install.md) and finished the welcome wizard. Each step ends with a checkpoint, so you know it worked before you move on. Steps 7 to 9 are optional.

You need a coding-agent command-line tool such as `claude` installed and signed in (run `claude` once in a terminal and log in), and a git project on disk that you do not mind an agent reading. Talking to Jarvis itself (the brain) works out of the box with your default Claude login, and always needs Claude Code signed in, even if your agents are Codex or Copilot. The welcome wizard can install Codex, but a Codex it installed must still be added before a session can start: see [Adding another agent](../guide/agents-and-sessions.md#adding-another-agent). Steps 7 to 9 each need more: a phone for step 7, and for steps 8 and 9 a free Cloudflare account (or Tailscale) and a colleague with the same.

## Step 1: Add a project

If you added projects in the welcome wizard, skip to the checkpoint.

1. Open **Settings** and go to **Projects**.
2. Press **+ Add project**. Give it a short name (`acme`) and press **Browse…** to pick its folder.
3. Settings writes the change when you leave the field. If a **Restart Jarvis** button appears, press it.

<!-- shot: first-30-add-project | Settings, Projects section, with one project row (name and folder path) and the + Add project button -->

**Checkpoint.** Open the **Dashboard**. Your project is a card in the centre, with small buttons to open a terminal, editor, browser or Docker tab in it.

## Step 2: Start an agent and watch it on the Dashboard

Jarvis starts agents when you ask the brain to. On the Dashboard, type into the box at the bottom, which says "Type, or press ⌥Space to talk":

```text
start claude on acme and ask it to list the top-level files and say what each is for
```

Use your own project name and agent. The brain resolves the project and the agent against what is configured, starts the session, and gives the agent its first instruction.

![The Dashboard with three running sessions listed under Sessions and each project card showing its session.](../media/shots/dashboard-hero.webp)

**Checkpoint.** The **Sessions** card lists a new row with the agent, the project and its state. When the agent stops to ask permission, the row shows its question with one button per option. Answer it there, or open the **Session** route and answer in the terminal. See [Dashboard](../guide/dashboard.md) and [Agents and sessions](../guide/agents-and-sessions.md).

**Nothing happened?** The usual causes are that Claude Code is not signed in (run `claude` in a terminal and log in), the agent's command is not found (use **Test** next to it in **Settings → Agents**), or the project name does not match one you added. To start an agent without the brain, open a **Terminal** tab on the project (Step 4) and run `claude` there: the session shows up on the Dashboard too.

## Step 3: Talk with ⌥Space

Press **⌥Space** from anywhere and say "what is running?". Press **⌥⇧Space** to stop and send what you said.

- On Linux and Windows the talk key is Alt+Space (on Windows Jarvis uses Ctrl+Shift+Space instead if another app holds Alt+Space, and says so at startup). On Linux under Wayland no app can register a global shortcut, and Jarvis says so at startup. The microphone button beside the box works everywhere.
- Voice needs Whisper and a model, which the welcome wizard's Voice step installs. Without them the box above still works. See [Voice](../guide/voice.md).
- Open the **Session** route and click your session. Now ⌥Space talks to that session: the words go to the agent's input. A badge in the corner says so.

**Checkpoint.** You see what you said, and Jarvis's answer, in the Dashboard's conversation panel. On the Session route, what you said reaches the agent.

## Step 4: Open a Workspace tab

1. On the Dashboard, press the terminal button on your project's card.
2. Jarvis opens a Terminal tab in that project's folder. The tab strip is per project.
3. Go back to the Dashboard and press the browser button on the project card to open a web page tab in the same strip. Try the editor button too, if you installed the Editor.

**Checkpoint.** The project's tab strip holds two tabs, a Terminal and a web page. Click between them; the strip shows one at a time. Each command in the terminal is a block you can collapse or copy. See [Workspace tabs](../guide/workspace-tabs.md) and [Terminal](../guide/terminal.md).

## Step 5: Review and commit in Changes

Let the agent change a file first (ask it to add a line to the README), then:

1. Open **Changes**. It shows the working tree of the session's project. With several sessions running, click the one you want on the Session route first, and Changes follows it.
2. Click a file to see its diff, side by side or unified.
3. Stage what you want, write a **Commit message…** and press **Commit**.

![The Changes route for a project: the changed-files list and a side-by-side diff.](../media/shots/changes-storefront-web.webp)

**Checkpoint.** The file list empties and `git log` in your Terminal tab shows the new commit. **Push** and **Pull request** are in the row above the diff, when you want them. See [Changes](../guide/changes.md).

## Step 6: Add a todo and link it to the session

1. Open the **Session** route and click your session.
2. Press **Add to todo**. Choose **New point from this session**. Jarvis creates a point in the project's list, titled from the session's summary and linked to it. The same menu has **Link to existing point…** for a point that already exists.
3. Open **Todos**. Find the point. You can also quick-add one with a line like `Fix login #acme !p1 due fri` (project, priority, due date; see [Todos](../guide/todos.md)).

![A Todos point whose detail shows its linked session.](../media/shots/todos-detail.webp)

**Checkpoint.** The point is in Todos, and the **Add to todo** menu on the session says "Linked to:" with its title. See [Todos](../guide/todos.md).

## Step 7: Pair the phone

Skip this if you paired the phone in the welcome wizard. The phone talks to the laptop through the **remote bridge**, which is off until you turn it on.

1. Install `jarvis-mobile-<version>.apk` on the phone first (see [Install](install.md#android)).
2. On the laptop, open **Settings → Remote access**. Set an **Owner account** password of at least 12 characters. The bridge stays off without one.
3. Turn on **allow remote access**. Under **reachable on**, pick **Local Wi-Fi** or **Tailscale** so the phone can reach the laptop. Press **Restart Jarvis** if Settings shows it.
4. Press **New code** under **Pair a device**. The laptop shows a QR code and a link, valid for two minutes; press **New code** again if it expires. Scan the QR code with the app, or paste the link.
5. The phone shows the host and the last 4 characters of the certificate's fingerprint. Check they match the laptop, approve on the phone, then approve the laptop's own confirmation dialog.
6. Sign in on the phone with the owner password.

<!-- shot: first-30-remote-pairing | Settings, Remote access, with the QR code and fingerprint tail beside the bridge switch -->

**Checkpoint.** The phone's Dashboard shows your projects, live CPU and memory, and your session. Tap the session to see its terminal. See [Phone app](../guide/phone-app.md) and [Remote access](../guide/remote-access.md#owner-login).

## Step 8: Sign in to People and invite a colleague

People features need a **relay**, and every person sets up their own: see [The relay](what-is-jarvis.md#the-relay). Plan for about ten minutes the first time, and for your colleague to do the same on their side. You each need:

- the same Jarvis version;
- a GitHub account (the wizard's People step may already have signed you in);
- a free [Cloudflare account](https://dash.cloudflare.com/sign-up) for the recommended relay, or Tailscale (a tailnet you share with your colleague), or the address of a relay your team runs.

1. Open **Settings → Collaboration** and press **Sign in with GitHub**. Enter the code it shows at `github.com/login/device` and approve. If you signed in during the wizard, go to step 2.
2. Under **How people reach you**, choose a relay. There is no default: until you do, an invite carries no relay and your colleague's request has no route to you.
   - **Cloudflare relay** (recommended): Jarvis links to Cloudflare's page for creating an API token, with the permissions and the name "Jarvis relay" prefilled (it is at `dash.cloudflare.com/profile/api-tokens`, under your profile). Create the token, paste it and press **Set up my relay**. Jarvis uses the token once and does not keep it. To also get the call fallback (TURN), add **Realtime: Edit** to the token by hand.
   - **Tailscale**, or **Custom relay** if your team runs one.

   Wait for the state to read **Connected**. See [How people reach you](../guide/people-and-chat.md#how-people-reach-you).
3. Open **People → Add person** and go to the **Invite link** tab. Choose how long the link lasts (1 hour, 24 hours or 7 days) and create it.
4. Send the link to your colleague. In their Jarvis, once their own relay reads **Connected**, they open **People → Add person → Invite link**, paste it into the **Paste a link** field (Jarvis checks it against your public GitHub account), then press **Ask to connect**.
5. You get the request in the **Inbox** (the bell in the top bar). Approve it.

**Checkpoint.** Your colleague shows up in the People list with a presence dot, and a chat thread opens. Send "hello". See [People and chat](../guide/people-and-chat.md).

## Step 9: Share a todo into the chat

1. In **Todos**, open your point and choose **Share with…**.
2. Pick the conversation with your colleague. Optionally pick an assignee, and who owns the point (**Me** or **The assignee**).
3. Press **Share**. (If deeper sub-tasks will stay private, the button reads **Share anyway**.)

**Checkpoint.** The chat shows the point as a task card with its status and sub-tasks, and your colleague sees it in their own Todos, marked "from" you. See [Shared todos and PR threads](../guide/shared-todos-and-pr-threads.md).

## Where to go next

- [Agents and sessions](../guide/agents-and-sessions.md): routing, worktrees, resuming.
- [Workspace tabs](../guide/workspace-tabs.md): Editor, Database, Cluster, Docker and API.
- [Rooms](../guide/rooms.md): let your agents talk to a colleague's.
- [Calls](../guide/calls.md): voice, video and screen share.
- [Background daemon](../guide/background-daemon.md): keep agents running after you quit.
- [Configuration](../guide/configuration.md): every key of `jarvis.yaml`.
- [FAQ](faq.md) and [Troubleshooting](../guide/troubleshooting.md).
