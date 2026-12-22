---
title: Terminal
description: "The Terminal tab in full: command blocks, the input editor, splits, the file sidebar, the agent chat view, the plan panel and the command palette."
---

# Terminal

This page is the complete guide to the Terminal tab in the Workspace: your login shell under a real pty, grouped into blocks, with splits, a file sidebar, a Chat view for agents, a plan panel and a command palette. It is for anyone who works in a project's terminal. For the other tab kinds, see [Workspace tabs](./workspace-tabs.md); for the settings behind it, see [Configuration](./configuration.md). The agent's own terminal on the Session route is described in [Agents and sessions](./agents-and-sessions.md).

## The shell

![The Terminal tab: command blocks with exit state, duration and directory, the file sidebar on the left, and the chip row under the prompt.](../media/shots/workspace-terminal.webp)

Your login shell (`$SHELL -l`), rooted at the project, under a real pty. One
per tab — two terminals in the same project is an ordinary thing to want.
Scrollback survives switching tabs; closing the tab kills the shell.

**Shift+Enter** sends ESC+CR rather than a bare carriage return, which is what
makes it mean *newline* to Claude Code and every other agent UI. **⌘F** finds,
**⌘C** copies the selection, **⌘V** pastes, **⌘K** clears. **⌘+**, **⌘-** and
**⌘0** make every terminal's font bigger, smaller, or back to the size in
Settings → Terminal, and scale an agent's Chat view with it. Ctrl chords are left alone — those are real control
bytes a program may want.

**On Linux and Windows** the chords are mostly Ctrl+Shift plus the same letter
as the ⌘ chord on macOS (Ctrl+Shift+F finds, Ctrl+Shift+C copies, and so on).
These differ:

| Action | macOS | Linux and Windows |
|---|---|---|
| Show only failed blocks | ⌘⇧F | Ctrl+Shift+G |
| Split down | ⌘⇧D | Ctrl+Shift+E |
| Move focus between panes | ⌥⌘← / ⌥⌘→ | Alt+← / Alt+→ |
| Previous / next block | ⌘↑ / ⌘↓ | Ctrl+Shift+↑ / Ctrl+Shift+↓ |
| Bigger text | ⌘+ | Ctrl+Shift+= (Ctrl++ also works) |
| Smaller text | ⌘- | Ctrl+Shift+- |

### Blocks

With a zsh, bash or PowerShell shell (see *Autocomplete*, below — the same
shell integration this needs), the terminal groups each command and its output into a block: an
addressable thing you can collapse, copy, re-run and jump between, instead of
an undifferentiated scroll of text.

```
┌ ✔ pnpm test                    2.4s   ~/projects/jarvis   ▾ ⧉ ↻ ⋯
│ 42 passed
└
```

The header shows the exit status, how long the command took, and the
directory it ran in. Its controls:

| Control | Does |
| --- | --- |
| ▾ | Collapse the block's output (it becomes ▸, which expands it again) |
| ⧉ | Copy the output |
| ↻ | Fill the input with this command |
| ⋯ | Copy command, copy both, filter the list to this command |

**The one thing to know about every one of these: none of them run anything.**
Re-run does not re-run — it fills the input editor (or, with the editor off,
types the command at the prompt) and stops there. A stray click on a block
whose command was `rm -rf build` must not fire it. You always press Enter
yourself. Workflows, history search and the AI's generated command all follow
the same rule — see below.

Dragging across a block's frozen text is ordinary text selection, so ⌘C works
on it with nothing special going on; the live terminal at the bottom of the
pane keeps its own selection behaviour, as before.

**Navigating blocks.** Clicking a header selects it. **⌘↑** / **⌘↓** move the
selection between blocks and scroll it into view. **⌘⇧F** toggles a filter
that narrows the list to failed blocks. **⌘F** — the same find bar as
always — searches the live screen first and, only if that finds nothing,
searches the frozen blocks above it too, so one find covers what is running
and what already finished.

**A full-screen program takes the whole pane.** `top`, `vim`, `git rebase -i`,
a `sudo` password prompt, an agent's TUI — anything that switches to the
terminal's alternate screen — gets the pane back exactly as before blocks
existed: the block list and the input editor step aside until it exits. This
is also why the Session route's agent terminal looks unchanged most of the
time — an agent holds the alternate screen for as long as it runs, and blocks
only appear for the shell moments between agent runs.

**Blocks need the shell integration** (zsh, bash or PowerShell). Without it — any other shell, or the
integration failing to install — nothing above happens and the tab is exactly
today's terminal. To turn blocks off deliberately, see
`terminal.blocks.enabled` in **[configuration](configuration.md)**.

### The input editor

At an idle prompt — a command just finished or the tab just opened, nothing
running, the primary screen — the typed line lives in a small editor rather
than going straight to the pty: multiline editing (Shift+Enter for a newline,
Enter to run) and lightweight syntax highlighting of the command word, flags
and paths. It is visible only there. The moment a command starts, or the
alternate screen takes over, it hides and every keystroke goes to the pty raw
again, exactly as it always did — so a `sudo` prompt, an interactive rebase or
a `^C` for a hung command are untouched.

↑ and ↓ in an empty editor walk Jarvis's own command log, not zsh's history.
`^R` opens the palette's history search (below). To turn the editor off on
its own, keeping blocks, see `terminal.blocks.inputEditor` in
**[configuration](configuration.md)**.

An empty editor shows one line of grey hint text, `Type a command · ⌘P for
actions`; the first keystroke removes it. It is not Warp's wording on
purpose — Warp's input doubles as an AI prompt, and this one does not, so the
hint says what the box is for and points at the palette, which is otherwise
discoverable only by already knowing it exists.

Above the editor sits a row of chips, the same strip Warp draws above its
own input:

```
 v22.11.0    ~/projects/jarvis    master    ± 4
```

Runtime version, the pane's directory (`$HOME` collapsed to `~`), the git
branch, and a `±` count of insertions and deletions. They refresh once per
prompt — the same moment the file sidebar re-roots — never on a timer, so a
slow repository shows a beat-old row rather than blocking the input. The
directory they name is the pane's own live directory, so a `cd` moves the
path chip and the branch and `±` chips with it, exactly as it moves the
sidebar. A burst of prompts (a held Enter, a pasted script) does not mean a
burst of `git` reads: one read is in flight per pane at a time, and one
answer per directory is shared for a second, so the row you end up with is
the one for the last prompt.

A chip that does not apply is **absent, not empty**: no git repository means
no branch chip and no `±` chip, not a blank one; no `package.json` means no
runtime chip; a detached HEAD shows its short SHA in place of a branch name.
Without the shell integration the pane's directory isn't known at all,
so there are no chips whatsoever, rather than a guessed one. The same holds
for a shell that has left the project — `cd /`, or into another checkout:
the directory can no longer be checked against the project root, so the row
empties rather than going on describing the project you started in.

**These chips are drawn by Jarvis, above the editor — your shell's own
`PS1` still renders inside it.** If your prompt already prints a branch,
you will see it twice: once from Jarvis's chip, once from your own prompt.
This is a known trade-off for v1, not a bug.

### Splits

A Terminal tab holds a tree of panes rather than a single shell. **⌘D** splits
the focused pane to the right, **⌘⇧D** splits it down, **⌥⌘←** / **⌥⌘→** move
focus between panes. Each pane is a full terminal in its own right — its own
blocks, its own editor, its own autocomplete. Drag the divider between two
panes to resize them.

**⌘W** (Ctrl+Shift+W) closes the focused pane; closing the last pane closes
the tab. The palette has **Close pane** too. Closing a pane kills its shell;
closing the tab kills every shell under it.

### The file sidebar

A tree of the project on the left of the tab, **one per tab, not one per
pane** — a three-way split would otherwise be mostly tree, and three toggles
to manage. It follows whichever pane has focus: split with ⌘D and `cd`
somewhere in the new pane, and the tree re-roots to that pane's directory;
click back into the first pane and it re-roots again, to wherever that shell
is. It needs the same shell integration blocks does, since it re-roots on the
same signal a returning prompt sends — a pane without it never grows a
sidebar at all.

Clicking a folder expands it, listing its immediate children only; nothing is
listed before you ask. Clicking a file opens that file itself in the
project's **Editor tab** — not just its folder.

There is **one editor per project**, rooted at the project directory: the
same code-server instance and the same tab the toolbar's Editor button opens
for a project with no `editors:` roots. Every file you click lands in it. The
editor is rooted at the project rather than at the clicked file's folder
because rooting it deeper buys nothing — it is the "open this file"
instruction in the URL that opens the file, not the root — while costing a
whole Node process, a port and a cold start per folder you happen to click.

Reuse costs something of its own: code-server only honours the "open this
file" instruction at page load, so opening a second file means reloading that
tab, and whatever the tab's own browser session held — an unsaved change made
in that editor, say — is lost. The tab is the project's own Editor tab,
titled `project — Editor`, so which tab a click will land on and reload is
visible before you click.

**The tree cannot show anything outside the project root** — the directory
`projects:` gives for this project in `jarvis.yaml`, not wherever the shell
currently is. A shell can `cd /`, and the tree does not follow it out: it
simply stops at the root, symlinks resolved first so a link pointing outside
the project doesn't reopen the door. This is the feature's actual security
boundary, not an incidental limit.

Drag its edge to make it wider or narrower, and double-click the edge to go back
to the normal width. The width is the same in every Terminal tab and is
remembered on this computer.

It is dismissable from **⌘P → "Toggle file sidebar"** — there is no keyboard
chord for it, only the palette entry.

In the [vertical layout](./workspace-tabs.md#vertical-layout) the sidebar starts
closed. Jarvis remembers whether it is open separately for each layout, so a tab
where you open it stays open there, and switching back to horizontal tabs
restores what you had.

**It keeps itself current without watching the disk.** A recursive watch on
a large repository costs more than a sidebar is worth, and behaves
differently on every OS, so the tree re-reads instead: after every command
(each prompt the shell draws), every few seconds while the sidebar is on
screen, and on **⌘P → "Refresh file sidebar"**. A re-read keeps open folders
open and leaves every row whose folder did not change exactly as it was, so
nothing under the pointer jumps. A file an agent writes in another tab shows
up within a few seconds; a `git checkout` shows up as soon as its prompt
returns.

**New file, New folder, Rename and Move to Trash.** Right-click a folder for
all four, a file for the last two, or the empty space below the rows to
create at the root; the two buttons beside the header create at the root
too. A name is typed in place — **Enter** commits, **Escape** or clicking
away cancels — and a rename preselects the name without its extension.
Nothing is ever overwritten: a name that is already taken is refused, and
says so under the tree. Move to Trash asks nothing, because it goes to the
system trash and can be put back from there. The same boundary as listing
applies to every one of them: the folder is checked against the project
after symlinks are resolved, and a symlink is renamed or trashed as the
link, never what it points to. These are desktop-only. A paired phone
browses the same files from a terminal's **Files** button — folders open in
place, and a file's path can be typed into the terminal — but cannot change
them.

### Chat view for an agent

A Terminal pane that runs Claude Code, Copilot or Codex gets a **Chat | Term**
switch in a header row (file sidebar toggle, the session's title, search, the
switch). Term is the terminal as always; Chat is the same session as a
conversation, so you should not need Term to work with an agent. Desktop only:
the phone's chat view is unchanged.

- **Reading.** Messages and tool calls in the order they happened. Edits and
  shell commands are cards: a diff opens by itself when it is short, command
  output shows its last six lines with *Show all*, and a note says when the
  output was cut. Runs of reading and searching tools are one collapsed row
  ("Read 2 files, searched once"). Tools show a neutral done or failed mark and
  how long they took where the transcript has times; a tool with no recorded
  result shows no mark. Code is highlighted and every code block, command and
  message has **Copy**. Older history loads as you scroll up, and a reader who
  has scrolled up is never moved; *Jump to latest* brings you back. **⌘F**
  (Ctrl+F) searches the chat, loading older pages as it goes, with a Stop.
- **Width.** The width button in the header steps the chat through Normal, Wide
  and Full (the whole pane), for the messages and the box together. The choice
  is remembered on this computer and applies to every agent chat. The button
  shows in Chat only, in a pane wide enough for it to change something.
- **Writing.** The box grows as you type; Enter sends, Shift+Enter is a new
  line. Attach files with the **+** button, paste an image, or drop files on
  the chat: a file with a path on disk is sent as that path, anything else
  (a pasted image) is stored privately (25 MB at most, kept 7 days) and sent as
  a path. Type `/` for every command the agent offers, with its description
  (built-ins, your own commands and skills, and plugins; Codex skills also
  after `$`), narrowing as you type; Enter or Tab on a part of a name fills it in,
  Enter on a whole name sends it. A `/` after a space inside a message suggests
  too. Type `@` for project files. Up and Down in an empty box walk through
  earlier messages, and an unsent draft is kept for the pane. While the agent
  works the button says **Queue** for an agent that queues messages (Claude
  Code). If the agent's own input line already holds typed text, nothing is sent
  and the chat says so.
- **Limits and status line.** One quiet row under the box: on the left the
  account and the git branch (the folder when there is no branch), on the right
  each usage limit (Claude Code's session and weekly windows, Codex's 5-hour and
  weekly windows, Copilot's plan) as a small meter and the percent used. From
  80% used a limit turns amber and adds when it resets (screen readers hear
  *High*), from 95% red (*Almost out*); every limit has the used percent and
  reset time as its tooltip. Clicking a limit opens the side panel (a popover in
  a narrow pane); in a narrow pane the account and branch go first, then the
  meters, and the percents stay. The side panel, after To-do, Sub-agents and
  Changed files, has **Usage limits**, **Context**, **Session** (account, folder,
  branch, model) and a closed **Status line** with the agent's own rows as they
  were drawn. Everything is read from what the pane shows and from Codex's
  transcript, never guessed: what cannot be read is only in the raw rows, a
  section with nothing to show is left out, and while a menu hides the screen
  the last values stay, dimmed. The context reads the same everywhere (the
  composer and the panel): the used percent from your Claude status line when it
  shows one, else what is left until auto-compact, else the tokens used. Desktop
  only.
- **File icons.** Files and folders in the Terminal tab's file sidebar, the
  chat's `@` list, changed files and attachments, and the Changes and Reviews
  pages wear the Material icon of their name (the set VS Code uses), always on.
- **Dictation.** The microphone button after the **+** (or **⌘⇧M**, Ctrl+Shift+M)
  records what you say, shows the time with **Done** and **Cancel**, and puts the
  words in the box at the caret, replacing a selection, for you to edit before
  you send. It never sends by itself: Enter while recording is Done, Escape
  cancels, and Send waits until the text is in. It needs `ffmpeg` and a whisper
  model (Settings → Tools), records on the laptop only, keeps the recording just
  long enough to transcribe it, and stops by itself after 5 minutes. The voice
  hotkey and dictation share the one microphone, so one waits for the other.
  A recording ends, and its words go to the box, when the chat is switched to
  Term or the tab is left.
- **Control.** **Stop** interrupts a working agent. Claude Code's **mode**
  (Ask first, Accept edits, Plan, Auto) and **model** can be switched from the
  box; Copilot and Codex open their own model menu. Controls a vendor does not
  have are not shown.
- **Questions.** A permission prompt or a numbered question the screen proves is
  a card with one button per option. The question or plan the agent recorded is
  shown beside it, read-only. A menu that can only be answered in the terminal,
  or one with several choices, opens the terminal inside the card (*Hide
  terminal* closes it); Escape and every key you type there go to the agent,
  and Jarvis never types for you. The card closes when the menu is gone.
- **Side panel.** To-do, sub-agents, changed files (click to open one in the
  editor) and context left or used, for a pane at least 1000px wide. It can be
  hidden, and that is remembered. In a narrower pane (a split) the same
  sections are chips above the box that open in a popover.

### The plan panel

A plan, rendered and editable beside the terminal, with comments you can hand
back to the agent in one message.

**Where it opens.** When the tab's Claude Code session writes a plan in plan
mode, the panel opens beside the pane on its own, without taking focus from
the terminal. Close it and it stays closed for that tab, splits included.
Toggle it from **⌘P → "Toggle plan panel"** or the tab's right-click menu.

**What it can show.** The header's file name opens a picker with three groups:

- **This session** — the plan the session's own transcript last pointed at.
- **Plan mode · recent** — Claude Code's plan-mode scratch files, under
  `~/.claude/plans` (or each agent's `configDir`).
- **Repo · docs/superpowers** — specs and plans committed under the
  project's `docs/superpowers/specs` and `docs/superpowers/plans`.

Nothing else can be opened, from the desktop or a phone: every read and write
is checked against those folders after symlinks are resolved, only `.md`
files, and nothing over 1 MB. **Source** shows the raw markdown instead of the
rendered view. A plan with a checklist (`- [ ]` / `- [x]` items) shows how far
through it is in the header — "3/7 done" and a small meter — which moves as
the agent ticks items off.

**Editing a section.** Click a heading, paragraph, list or code block to edit
it in place; **⌘S** writes back that section and nothing else, so the rest of
the file keeps its exact bytes. If the file changed on disk while you were
typing — the agent revised the plan, say — the save is refused and a notice
keeps your text, rather than one edit silently overwriting the other. Remote
images in a plan are never loaded, and links open only if they are `http`,
`https` or `mailto`.

**Comments.** Select text and press **Comment**, or use the **+** in a
section's gutter to comment on the whole section. Each comment becomes a
numbered pin in the gutter: amber while it is **queued**, in the accent colour once it
is **sent**. A comment follows its section through edits — by the section's
identity first, then by the text it quoted — and one whose section was
removed is listed as **Section changed** rather than dropped. Click a pin to
edit or delete its comment. Comments are kept in
`~/.config/jarvis/plan-comments.json`, so they survive restarts.

**Sending them.** The tray at the bottom counts what is queued.
**Send to Claude** pastes every queued comment into the tab as one message,
and submits it:

```
Comments on /Users/you/projects/acme/docs/superpowers/plans/arabic-voice.md:

1. On "fuzzy-match the transcript against project keys": also match transliterations.

2. On the section "Tests first": add a test for mixed scripts.

Please update the plan to address these.
```

**Keep for later** folds the tray away and leaves them queued. The message is
pasted as one bracketed paste with control bytes stripped, so nothing in a
plan or a comment can act as a keystroke in the terminal.

**On the phone.** The terminal screen has a **Plan** sheet with the same
picker, comments, per-section editing and Send — the same files, the same
checks, and the same comment store as the desktop.

### The command palette

**⌘P** opens a filterable list of everything the focused pane can do: copy or
re-run the selected block, collapse every block, jump to the next failed one,
toggle the failed-only filter, split right / split down / close pane, clear
the terminal, toggle or refresh the file sidebar, run a saved workflow,
generate or explain a command with the AI, and history search. The list is built for the pane as it is right now, so
an action with nothing to act on — re-run with no block selected, splits on
the Session route's terminal — is left out rather than offered and ignored.
(Blocks themselves are turned on and off in configuration, not from here: see
`terminal.blocks.enabled`.)

**`^R`** jumps straight to history search — Jarvis's own command log, the same
one the editor's ↑/↓ walk, not zsh's. Picking a history line **fills the input
editor**; it does not run it.

### Workflows

A saved workflow is a YAML file with a name, a description, and a command
that can carry `{{placeholder}}` slots. "Run workflow…" in the palette lists
them, asks for each placeholder in turn, and **fills the editor** with the
result — never runs it. See `workflows:` in
**[configuration](configuration.md)** for where the files live.

### Notifications

A block that takes longer than `terminal.notifyAfterSeconds` (30s by default)
to finish, in a pane that is not the one you're looking at, raises a
notification naming the command and whether it succeeded. Set it to `0` to
turn this off.

### AI, strictly on demand

Two actions in the ⌘P palette, and nothing else — there is no AI while you
type. The user declined that twice while this terminal was being designed,
and it stays declined: nothing here is sent anywhere unless you choose one of
these two actions yourself.

- **Generate command…** — describe what you want in plain language; the
  result is written into the input editor for you to read, exactly like a
  re-run or a workflow. It does not run.
- **Explain this failure** — offered only on a selected block that actually
  failed. Sends that block's command, exit code and the tail of its output to
  Jarvis's brain, and shows the answer inside the block itself.

### Autocomplete

As you type, a dropdown appears under the cursor with the commands you
actually run. **↑/↓** move, **Tab** or **Enter** accepts, **Esc** closes.
Accepting only fills the line in — you still press Enter yourself.

Suggestions come from three places, in order:

1. **Your shell history**, whole, arguments included — `saml2aws login`, not
   `saml2aws`. Ranked by how often and how recently you have run something,
   and boosted for the directory you are in, so `./scripts/port-forward-dev2.sh`
   surfaces in the repo it belongs to and stays out of the way everywhere else.
2. **Paths**, completed against the directory the token you are typing names.
3. **A small built-in table** of subcommands and flags for `git`, `docker`,
   `npm`, `pnpm`, `gh` and `go`.

While the dropdown is shut, every key goes to zsh unchanged — Tab is still
zsh's own completion, ↑ is still history. Nothing is intercepted until there
is something to intercept it for.

Finding the prompt needs a shell hook. All three shells emit the same prompt
marks (OSC 133 and OSC 7), so everything above behaves the same. For zsh,
Jarvis installs it by pointing the terminal's `ZDOTDIR` at a directory of its
own whose files source yours. For bash (the default on Linux), it starts the
shell with `--rcfile` pointing at a wrapper that loads your own profile and
rc. For PowerShell (Windows), it passes an encoded command that wraps
`prompt`; your `$PROFILE` still loads and is never modified.
**For zsh, your `~/.zshrc`, `~/.zprofile`, `~/.zshenv` and `~/.zsh_history` are
read and never modified.** Directory affinity needs a working directory that zsh's
history does not record, so Jarvis keeps its own log at
`~/.config/jarvis/terminal-commands.log`.

Under any shell other than zsh, bash or PowerShell, nothing is installed and no dropdown appears —
the terminal is exactly the one you have today. The same is true of every
failure: an unreadable history, a wrapper that cannot be written, a prompt with
no marks. To turn the whole thing off, including the `ZDOTDIR` injection:

```yaml
terminal:
  completion:
    enabled: false
```

See **[configuration](configuration.md)** for `historyPath` and
`commandLogPath`.
