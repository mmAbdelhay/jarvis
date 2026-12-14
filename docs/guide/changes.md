---
title: Changes
description: "Review, stage and commit a session's git changes, switch branches, pull, push and open a pull request."
---

# Changes

The Changes route shows the working tree of a session's project: which files changed, the diff for each, staging, and committing, plus branch, pull, push and pull request. This page is for anyone who wants to review and ship what an agent wrote without leaving Jarvis. For worktrees, see [Agents and sessions](./agents-and-sessions.md#worktrees).

<!-- shot: changes-overview | Changes route: changed files list with stage checkboxes, side-by-side diff, branch row with Pull/Push/Pull request, commit bar -->

## Open it

Changes is a route in the top bar. It describes one session's project. Open it from a session (on the Dashboard, the Session table or History), or press the **Changes** button in the top bar, which opens the most recently active session's project (it does nothing when no session exists); a session that has ended still shows its repository's current state, and the view says so. It is not a snapshot of what that agent did. On the phone, Changes is a section of Workspace.

## The file list and the diff

Under the header, **Changed files** lists each file with its status, its path and a stage button. Click a row to see its diff. The header shows the project, path, branch, and added and removed line counts. Choose **Side by side** or **Unified** above the diff.

## Stage and commit

1. Press the stage button on each file you want in the commit. Press again to unstage.
2. Type a message in **Commit message…**.
3. Press **Commit**. The button is disabled until at least one file is staged and the message is not empty, and its label counts the staged files.

A failure, such as a rejecting pre-commit hook, is shown and your message stays in the field.

## Branch, pull, push and pull request

A row under the header carries the rest of the loop:

- **The branch picker** switches branch. **New branch** creates one from where you are and switches to it. Uncommitted changes come along, as with `git switch`; git itself refuses a switch they would be lost in.
- **Where the branch stands**: `origin/main ↑2 ↓1` means two commits to push and one to pull. A branch that tracks nothing says so.
- **Pull** is fast-forward only. It never starts a merge or leaves conflicts; a diverged branch is reported, to be settled in the terminal.
- **Push** pushes the current branch. A branch's first push goes to `origin` (or the only remote) and starts tracking it. It is never forced.
- **Pull request** opens the branch's open pull request, or creates one with `gh pr create --fill`, pushing first if needed. It opens in the project's own browser tab. It needs the [GitHub CLI](https://cli.github.com/), signed in.

For a session running in a worktree of its own there are also **Merge into** (the branch the project's main checkout has out) and **Remove worktree** (once the session has ended; the branch is kept). A merge is refused while either side has uncommitted changes, and is backed out completely on a conflict. Remove worktree is refused while the agent is still working in it.

None of these waits on a password prompt: git and gh run with prompts switched off, so a remote needing credentials it does not have says so at once. Credential helpers and SSH keys you already use work as in your terminal.

## On the phone

The phone's Changes shows staged and unstaged files and a diff per file, and lets you stage, unstage and commit. It shows where the branch stands, with Pull, Push and Pull request, lets you switch or create a branch, and for a worktree session merge or remove it. It refreshes when the laptop's file counts change. See [Phone app](./phone-app.md).

## By voice

"What changed in acme?", "open the diff of src/app.ts" and "commit with message …" work through Jarvis; see [Voice](./voice.md).

## Troubleshooting

- **Pull request does nothing or errors.** Install `gh` and sign in (`gh auth login`).
- **Pull says the branch diverged.** Resolve it in the terminal; Jarvis never merges for you.
- **Commit is disabled.** Stage at least one file and type a message.
- **The view shows a different state than the session left.** It always shows the repository now.
