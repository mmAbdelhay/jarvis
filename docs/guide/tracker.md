---
title: Tracker
description: "Follow GitHub branches and pull requests across your repositories: set up a tracker for each Jarvis project, with its profiles, repositories and environments, and keep them synced."
---

# Tracker

The Tracker route follows the branches and pull requests of your GitHub repositories, so you can see what reached which environment (`dev`, `uat`, `master`, …). It is a port of PR Tracker into Jarvis. This page is for anyone who wants to set it up: it covers Settings → Tracker (its tabs and Fill with AI), the route's top bar, syncing and where the data lives.

Write actions, such as sending a feature to an environment or cleaning up branches, show their plan first and run only when you confirm. A GitHub write that an AI agent asks for waits for your approval on the Approvals screen.

## Set it up

The Tracker is on by default, but it does nothing until you add a repository. The route shows the setup steps while there are none; **Open Tracker settings** takes you to **Settings → Tracker**. There are five steps:

1. **Profile and token.** Add a profile under **Profiles**.
2. **Repository.** Add a repository under **Repositories** and pick its profile. For a Jarvis project, **Set up tracker** in **Settings → Projects** does this step for you; see [Projects and trackers](#projects-and-trackers).
3. **Connection check.** Press **Test connection**. A repository syncs only after it passes.
4. **Environment branches.** Add your environments, then say which branch holds each one in every repository.
5. **First sync.** The first sync fetches the repository and its pull requests.

The Tracker keeps its settings in its own store, not in `jarvis.yaml`. Each card and button in Settings → Tracker saves at once; there is no Save for the whole page.

## Profiles

A profile is the GitHub account the Tracker uses for a repository: the GitHub login, the token, the SSH host and the commit identity. Add one for each GitHub account you use. Profiles are shared by every tracker.

The token comes from one of two places:

- **From gh**: the [GitHub CLI](https://cli.github.com/)'s token for that login. The Tracker asks `gh auth token --user <login>`. It never switches your `gh` account. **Pick from gh accounts** fills in a login that `gh` already knows.
- **Pasted in this app**: a token you paste. It is kept in `~/.config/jarvis/tracker/secrets.json`, a file only you can read (mode 0600). A pasted token is never shown again: you can only replace it or clear it.

**Me identities** are the logins and emails that count as you. Leave it empty to use the profile's login and commit email.

A profile that a repository still uses can't be removed. Move those repositories to another profile first.

## Repositories

Each repository has an owner, a name, a label (a short name such as `backend`) and one profile. **From a Jarvis project** fills in the owner, name and label from the `github.com` origin of one of your Jarvis projects.

A new repository stays **Off** until it passes **Test connection**. The check has three parts:

- **GitHub API**: the token can read the repository.
- **SSH key**: the profile's SSH host accepts your key.
- **Remote (git ls-remote)**: the remote answers.

A pass switches the repository on. A failure keeps it off and says what to fix. The check runs only when you press the button. Changing a repository's profile switches it off again until it passes.

Removing a repository makes the Tracker forget what it knew about it, including its local copy. Nothing changes on GitHub, and you can add it again later.

## Environments

Environments are the steps your branches are promoted through, for example `dev`, `uat` and `master`. Their order is the promotion order: first to last. Use **Move up** and **Move down**, then **Save order**.

After adding an environment, map it to a branch in each repository under **Environment branches**. A repository that has no branch for an environment shows **Not in this repo**.

## Projects and trackers

A tracker keeps its own repositories, environments and features, so one app's branches never mix with another's. Profiles are shared. Each tracker can be linked to one of your Jarvis projects (the project's GitHub origin is the link, so renaming the project or moving its folder keeps it). A linked tracker shows the project's current name. A tracker with no link shows its own name and is grouped under **Other**; the **Default** tracker, and anything set up before projects had trackers, start there. If a linked project is later removed from `jarvis.yaml`, the tracker shows its stored name followed by "(project removed)".

### From Settings → Projects

Each project row has a tracker button. Which one you see depends on where the project's repository already is:

![Settings → Projects: each project row ends with its tracker button. Three projects open their trackers, infra's GitLab origin leaves Set up tracker disabled, and admin-portal is ready to set up.](../media/shots/tracker-projects-tracker-buttons.webp)

- **Tracker**: a tracker is already linked to this project. The button opens it in Settings → Tracker.
- **In X's tracker**: the project's repository is already tracked by the tracker linked to project X. The button opens X's tracker. A repository belongs to exactly one tracker, and Jarvis never moves it.
- **Make this the project's tracker**: the repository is in a tracker that has no project (for example **Default**). The button links that tracker to this project and opens it.
- **Set up tracker**: nothing tracks the repository yet. The button creates a tracker named after the project, links it and adds the project's repository, then opens it. A name that is already taken gets a suffix: `Shop (2)`. If you have one profile, set-up uses it; an SSH-alias origin uses that alias's profile, and with several profiles a github.com origin asks which one, preselecting a profile whose SSH host is github.com; with none it opens the profiles card first, with a note to add one.

The button is disabled, with a tooltip saying why, when the project has no GitHub origin, when its origin isn't github.com or one of your profiles' SSH aliases, or when the row is new or renamed and not yet saved (**Save settings first**). Two projects with the same origin share one tracker; the first one in `jarvis.yaml` gives it the name.

### In Settings → Tracker

The page opens on one project's tracker. At the top is a header with the **tracker picker** (linked projects first, then the **Other** trackers), a **⋯** menu (rename, link to a project, unlink, delete), **Set up by hand** and **✨ Fill with AI**. Below the header the page has five tabs:

![Settings → Tracker opened on storefront's tracker: the project picker, Unlink, and Delete tracker disabled with its reason.](../media/shots/tracker-settings-tracker-picker.webp)

- **Overview**: the promotion order, the sync status, the account status and a branch table, plus **✨ Re-check with AI**.
- **Environments**: the steps your branches are promoted through, for the picked tracker.
- **Repositories**: the tracker's repositories and a repository × environment table showing the branch for each. A new tracker starts with `dev`, `uat` and `master`, and its branches empty until you set them. Adding a repository lists your other Jarvis projects first; typing an owner and name still works for repositories that aren't Jarvis projects.
- **Accounts**: the profiles and tokens. It also says where the GitHub CLI (`gh`) was found. Jarvis finds `gh` even when it starts from the Dock, which gives apps a short `PATH` without Homebrew: it asks your login shell for the real one.
- **Rules**: four cards, **Sync**, **Lifecycle**, **Branches** and **Agent writes**. They apply to every tracker.

![The Repositories tab: the branches-by-environment table maps storefront's dev, uat and master to develop, staging and main.](../media/shots/tracker-settings-branch-table.webp)

Menu actions:

- **Link to project…** for an **Other** tracker lists the projects that have no tracker. **Link** confirms it. **Unlink** takes a linked tracker back to **Other**. The Default tracker can be linked and unlinked too.
- **New tracker** adds an unlinked tracker.
- **Delete tracker**. It is refused, with the reason beside the disabled button, for the Default tracker ("The default tracker can't be deleted") and while the tracker still has repositories ("Remove its 2 repos first"). Otherwise it deletes the tracker with its features, grouping, holds and targets; the action history stays and GitHub isn't touched.

## Fill with AI

**✨ Fill with AI** sets up trackers for you from your Jarvis projects. It uses the AI account the orchestrator uses. Tokens never go to the AI; it sees only project names, remotes and branch names.

1. **Pick projects.** Choose one or more Jarvis projects, then say how to group them: **One tracker for all**, **One tracker each**, or **Mix**, where you put each project in Tracker A, B or C.
2. **Reading.** The AI looks at each project's repositories and branches. A live log shows what it is doing, and **Stop** ends it. If it takes longer than 30 seconds or fails, you get a draft made without AI, marked **Drafted without AI**.
3. **Review.** Each tracker has its own tab. Edit its name, link, account, environments and the branch cells. A dot beside each value shows how sure the AI is. Suggestions start **unticked**, and only the ones you tick are applied. For a tracker that already exists, Fill with AI only adds and fills gaps: a value that is already set changes only through a ticked suggestion, and nothing is removed.
4. **Apply.** Each tracker is saved on its own, so some can save while others report an error. New repositories are access-checked and their first sync starts.

**✨ Re-check with AI** on the Overview tab runs the same review for the tracker you have open.

## The top bar

The Tracker route has its own top bar:

- **Project**: switch between projects. Linked projects come first, then the **Other** trackers. It is the same open tracker as in Settings → Tracker.
- **Last sync**: when the last sync finished. Hover it to see each repository. Before the first one it says **Never synced**.
- **Refresh**: run a sync now. While it runs, the button says **Refreshing…**. Pressing it again joins the sync that is running instead of starting a second one.
- **Sync problems**: if the last sync left problems, a box under the bar lists them, one line per repository with the reason.

The left rail lists the screens: Matrix, Needs attention, Unassigned, Compare, Cleanup and Approvals.

## Syncing

The Tracker syncs every enabled repository on its own, every few minutes. Set how often under **Settings → Tracker → App settings → Sync interval** (whole minutes, from 1 to 1440; the default is 3). **First sync window** sets how many days back a repository's first sync looks.

A sync fetches the repository's branches into a local copy (a mirror) and reads its pull requests from GitHub. The first sync of a large repository can take a few minutes.

Syncing runs in Jarvis's core, not in the window. With the [background daemon](./background-daemon.md) on, the Tracker keeps syncing while the window is closed.

## Where the data lives

Everything is in `~/.config/jarvis/tracker/`:

| Path | What it is |
|---|---|
| `tracker.db` | The settings, repositories, pull requests and sync history. |
| `mirrors/` | A local copy of each repository's branches. |
| `secrets.json` | Pasted tokens, readable only by you (mode 0600). |

The Tracker never changes your own clones, your global git config or your `gh` login. Its git ignores your global and system git config and never asks for a password.

If `tracker.db` can't be opened (corrupt, locked, or made by a newer Jarvis), the route says "The Tracker could not open its data." and the rest of Jarvis keeps working.

## The Tracker needs

- **git 2.39 or newer.** The Tracker uses `git patch-id --verbatim`, which older git doesn't have.
- **A way to reach GitHub**: the GitHub CLI signed in, or a token you paste.
- **An SSH key** that the repository's host accepts, for fetching branches.

## Troubleshooting

- **"gh not found" when started from the Dock.** Jarvis reads your login shell's `PATH`, so `gh` installed with Homebrew is found. **Settings → Tracker → Accounts** shows the path it found.
- **A repository stays Off.** Run **Test connection** and read which part failed: the token, the SSH key or the remote.
- **"The last sync left problems".** The list under it names each repository that failed and why. The next sync tries again.
- **Last sync never changes.** Check that at least one repository is on.
- **"git … is too old".** Install git 2.39 or newer and restart Jarvis.
