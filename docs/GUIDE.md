# RinAgent user guide

RinAgent lets you ask Claude to make changes across your **frontend and backend at the same time**, from one screen in your browser.
You type what you want, Claude reads and edits the code, and you approve each change and review it before committing.

**Contents**

1. [First-time setup](#1-first-time-setup)
2. [Starting RinAgent each day](#2-starting-rinagent-each-day)
3. [Set up a workspace (pick your folders)](#3-set-up-a-workspace-pick-your-folders)
4. [Ask Claude to do something](#4-ask-claude-to-do-something)
5. [Point Claude at a file with @](#5-point-claude-at-a-file-with-)
6. [Approve changes, answer questions](#6-approve-changes-answer-questions)
7. [Review what changed](#7-review-what-changed)
   - [Commit from RinAgent](#commit-from-rinagent)
   - [What else uses your changes (impact check)](#what-else-uses-your-changes-impact-check)
   - [See recent commits](#see-recent-commits)
8. [Work on a task in its own branch](#8-work-on-a-task-in-its-own-branch)
   - [Several workspaces at once (tabs)](#several-workspaces-at-once-tabs)
   - [Code map (optional)](#code-map-optional)
9. [Continue an earlier conversation](#9-continue-an-earlier-conversation)
10. [Reading the screen](#10-reading-the-screen)
11. [Change the theme and appearance](#11-change-the-theme-and-appearance)
12. [Keyboard shortcuts](#12-keyboard-shortcuts)
13. [Troubleshooting](#13-troubleshooting)

---

## 1. First-time setup

You only do this once.

**You need:**

- **Node.js 22.22.3 or newer** (or 24.15 or newer). Check with `node -v` in PowerShell.
- **Git**. Check with `git --version`.
- **An Anthropic API key**, from the Claude Console (pay as you go). Set it as the `ANTHROPIC_API_KEY` environment variable
  (Windows: *Start → "Edit environment variables for your account" → New*), then restart PowerShell.
  A claude.ai Pro/Max subscription on its own won't work: Anthropic doesn't allow apps built on the Agent SDK, like RinAgent,
  to sign in with one.

Using the **desktop app** (the installer from the Releases page)? You only need Git and the API key: Node is built in.

**Install:** nothing extra. The first time you start RinAgent (next section), it installs everything it needs.
This takes a few minutes once.

---

## 2. Starting RinAgent each day

**Desktop app:** if RinAgent is installed as an app, open **RinAgent** from the Start menu or desktop shortcut. That's all;
skip the rest of this section. (To install it, see [Install the desktop app](#install-the-desktop-app) below.)

**From the folder:**

```powershell
cd D:\RinAgent
.\start.ps1
```

Your browser opens at **http://localhost:4317**. Keep the PowerShell window open while you work; closing it stops RinAgent.

`start.ps1` checks for updates every time. If RinAgent's own code or packages changed, it installs and rebuilds
before starting, so you always get the latest version. You'll see *Installing packages…* or *Building the UI…* when that happens.

> **"running scripts is disabled on this system"?** Run this once, then try again:
> `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`

### Install the desktop app

The desktop app is RinAgent in its own window, with a few extras:

- **Browse…** opens the normal Windows folder dialog.
- When you're working in another window, a **Windows notification** tells you when Claude finishes or needs you.
- The **taskbar icon** shows a coloured dot for what Claude is doing, a moving progress bar while it works, and flashes when it needs you.
- It remembers its size and position, and opening it again just brings the existing window forward.

To build and install it (once, or after RinAgent is updated):

```powershell
cd D:\RinAgent\desktop
npm install
npm run dist
```

Then run `D:\RinAgent\desktop\release\RinAgent-Setup-1.0.0.exe`. Windows may say it's from an **unknown publisher**,
because the app isn't signed. Click **More info → Run anyway**.

The first time it opens, it asks whether to **bring in your existing workspaces**. Choose `D:\RinAgent\workspaces.json` to keep
the folders you already set up. The app keeps its own copy in `%APPDATA%\RinAgent\`; to open that folder, press **Alt** and choose **Help → Open settings folder**.

> The desktop app and `start.ps1` can run at the same time. They're separate, each with its own list of workspaces.

---

## 3. Set up a workspace (pick your folders)

A **workspace** is a set of folders Claude is allowed to work in, usually your frontend repo and your backend repo.

1. Click **+ New** at the top.
2. Type a **Name**, e.g. `Billing Portal`.
3. For each folder, click **Browse…**, find the folder, and click **Use this folder**.
   Folders marked **⎇ git repo** are code repositories. That's usually what you want.
4. Check the other columns:

   | Column | What it means |
   |---|---|
   | **Starts in** | The folder Claude "stands in". Pick your main one. It can still read and edit the others. |
   | **Label** | The name shown on screen, e.g. *Frontend*. |
   | **Alias (@)** | A short nickname used when you mention files, e.g. `fe` or `be`. |
   | **Chip colour** | The colour of this folder's label in the top bar and the @ list. **Auto** picks one for you. |

5. Pick a **Colour** (optional). It's shown as a stripe across the top of the screen and around the message box,
   so you can see at a glance which workspace you're in.
6. Choose **Approvals**:
   - **Ask before edits and commands**: safest. You approve every change. *Start here.*
   - **Auto-approve file edits, ask for commands**: faster. Claude edits files freely but still asks before running anything.
   - **Plan only**: Claude reads and explains but changes nothing. Good for "how would you do this?" questions.
   - **Auto**: Claude decides whether each action is safe and only asks you when it's unsure. You can also switch this
     on and off at any time with the **Auto** switch next to the message box (see [section 6](#6-approve-changes-answer-questions)).
7. Click **Save**.

8. Pick a **Theme** (optional). **Default** follows the theme menu. Pick a member to have this workspace always look like
   that, and, with **Claude's voice** on, to have Claude talk like her here. Handy for telling workspaces apart.

Need another folder, e.g. a shared library? Click **+ Add folder**. To change a workspace later, open its tab and click
the **✎** on it.

---

## 4. Ask Claude to do something

Type in the box at the bottom and press **Enter**. (**Shift + Enter** adds a new line.)

Write it like you'd brief a colleague: what you want, where, and anything to watch out for.

> ✅ *Add a "Status" column to the member list grid. The API should return it from the Member table. Show it as a coloured badge.*
>
> ❌ *add status*

While Claude works you'll see:

- **⏺ text**: Claude explaining what it's doing. It appears as it's written.
- **Grey cards** like `✓ Read fe:src/app/...`: things Claude did. Click a card to see details.
- **✻ Starting Claude Code…**: the first message after opening RinAgent, a conversation, or a quiet spell starts Claude
  Code, which takes a few seconds. (**Getting ready (noting your files for Undo)…** can show first in a big repo.)
- **✻ Working…**: still busy, with how long it's been going. The word changes every few seconds (*Pondering…*, *Tinkering…*), and with **Claude's voice** on it's in that member's manner (Ena: *Ugh, fine, working on it…*). Press **Esc** or click **Stop** to interrupt.
- **Done · 12.3s**: finished. Type your next message to carry on. Claude remembers the conversation.

**Type your next message while Claude works.** The box stays usable. Press **Enter** and the message waits above the box
as **Queued: sends when Claude finishes**, then goes out by itself the moment Claude is done. **Edit** puts it back in the
box, **×** cancels it, and **Stop and send now** stops Claude and sends it straight away. Typing more while one is queued
adds to it.

**Unsent text is kept.** What you've typed (and pasted pictures) belongs to its tab: switching tabs keeps it there, and
it's still there after a reload, a crash or a restart.

**Search the conversation:** **Ctrl + F** opens a search box at the top right. It searches the whole conversation,
including folded steps, file contents Claude read, and earlier steps not drawn yet. **Enter** goes to the previous
(older) match, **Shift + Enter** the next one; matches are highlighted and the conversation unfolds or scrolls to show them.

**Go anywhere: Ctrl + K** (or the **⌘ Ctrl K** button at the top). Type a few letters to jump to an open tab, open
another workspace, reopen an earlier conversation, run an action (Changes, New session, Compact, Code map, Settings,
Focus mode, New task…) or switch theme. Type a file name to put its **@-mention** in your message.

Once Claude has finished a batch of steps, they **fold into one line**, such as
**▸ Edited 3 files, ran 2 commands, read 4 files +24 −3**, so the conversation stays easy to scroll. A failed step shows
**· 1 failed** in red. Click the line to see every step again. Steps still running, and anything waiting for you, are never folded.

### Show Claude a screenshot

To show Claude a bug on screen, **paste a screenshot with Ctrl + V** into the message box (for example after
**Win + Shift + S**). You can also **drop picture files** onto the box, or click the **Image** button beside the box to pick them (its number shows how many are attached). They appear as
thumbnails above the box: click **✕** to remove one. Then type your message as usual, or send the picture on its own.

- PNG, JPEG, GIF and WebP work, up to 8 per message.
- Large screenshots are scaled down before sending (Claude doesn't see more detail than that anyway), which keeps them quick and cheaper.
- In the conversation, click a picture to see it full size.

---

## 5. Point Claude at a file with @

Type **@** then part of a file name. A list pops up with matching files from **all** your workspace's folders:

```
@member
  fe  src/app/members/member-list.component.ts
  be  Controllers/MemberController.cs
```

The list of files is made the first time a tab opens. In a big repo that can take a little while on Windows; if you type
**@** before it's ready, the list says **Listing this workspace's files for the first time** and how many folders are done.

Use **↑ ↓** to choose and **Enter** or **Tab** to insert. The colour and prefix (`fe` / `be`) tell you which repo it's from.

Mentioning a file makes sure Claude reads it first. It's the quickest way to say "this one, not that one".

**Can't find a file?** The list of files you can mention updates by itself when you open a workspace, after each
Claude run, and in the background about once a minute. If you've just created a file outside RinAgent (in your
editor, say), click **Refresh** at the bottom of the @ list, or the **@ … files** button on the right of the second row.
Hover over that button to see how many files each folder has and when the list was last updated.

Only files in **git repos** can be listed (new files count too, as long as `.gitignore` doesn't exclude them). If a folder
isn't a git repo, you'll see **⚠** next to the file count.

---

## 6. Approve changes, answer questions

With **Ask before edits and commands**, Claude stops and shows a yellow card before it changes a file or runs a command:

- For edits, you see the old text in **red** and the new text in **green**.
- For commands, you see the exact command, e.g. `npm test`.

Click **Allow** to let it go ahead, or **Deny** to refuse. If you deny, Claude is told and will usually suggest another way.
You can then type a message to explain what you'd prefer.

**Don't want to be asked again?** Most cards also have an **always allow** button, which says what it covers and for how long:

| Button | What happens |
|---|---|
| **Allow all file edits** *in this conversation* | Claude edits files without asking until you start a new session. The text under the **Auto** switch changes to *Accept edits*. |
| **Always allow `npm test …` commands** *in this project, on this computer* | Saved to the project's `.claude/settings.local.json`, so Claude won't ask again for that kind of command in this project, not even in later conversations. |
| **Always allow `rm -rf dist`** *in this conversation* | Only that exact command, only until you start a new session. |

The choices come from Claude Code itself, so they match what it would offer in the terminal. To undo a rule saved to the project,
remove it from `.claude/settings.local.json` in that repo.

**From the keyboard:** press **A** to allow, **Shift + A** for the first *always allow* button, or **D** to deny
(on a plan: **A** approves, **D** keeps planning). The keys are shown on the buttons. While you're typing in the message
box, those letters just type, so use **Alt + Y** (allow), **Alt + Shift + Y** (always allow) or **Alt + N** (deny)
instead. None of them work while a panel such as *Changes* is open, so a key pressed there can't answer a card by accident.

**Get told when Claude needs you.** When a tab finishes, needs an approval or stops with an error while you're in another
window (Visual Studio, say), RinAgent shows a Windows notification; clicking it opens that tab. In the browser, allow
notifications once under **Settings → Notifications**. **Play a sound** adds a short chime. Turn either off there too.

**Auto mode.** The **Auto** switch next to the message box lets Claude decide on its own whether each action is safe,
and only ask you when it's unsure. You can flip it **while Claude is working**: switch it on after the first few approvals
when you're happy with the direction, or off again when it reaches something you want to check yourself. Switching it off
returns to the workspace's own **Approvals** setting. The text under the switch shows the mode that's actually in effect.

Auto mode isn't available on every account or model. If it isn't, the switch stays off and a note explains why.

**When Claude asks you a question.** Sometimes Claude needs a decision before it continues, like *"Which grid should get
the Status column?"*. You'll see an orange **❓ Claude has a question** card:

- Click an option. Questions marked *choose any* let you pick more than one.
- None fit? Pick **Other** and type your own answer.
- Want to add context? Type it in **Add a note for Claude**.
- Click **Send answer**. If you'd rather not answer, click **Skip** and Claude will continue with its best judgement.

**When Claude shows you a plan.** In a workspace set to **Plan only**, Claude explores first and then shows
**Claude's plan is ready** with the plan written out. Click **Approve plan** to let it start making changes,
or **Keep planning** and then type what you'd like changed. (If Claude saved the plan to a file instead of sending it,
RinAgent shows that file's contents and its location under the plan.)

---

## 7. Review what changed

**After each edit**, the edit's card shows the change with line numbers: red lines removed, green lines added, and `+3 −1` totals.
Code is coloured for its language (C#, TypeScript, HTML, CSS/SCSS, SQL, JSON, PowerShell and more), in diffs and in Claude's replies.
Click the card header to fold it away.

**For the full picture**, click **Changes** at the top (the number shows how many files are changed). Its **Uncommitted**
view has every uncommitted change in every folder, file by file. Click a file to open its diff, and **Refresh** to update.
The **Commits** view next to it lists recent commits (see below). Each folder appears as soon as it's ready, so a small repo doesn't wait for a big one. While a folder loads, you see
what it's doing (*Comparing with the last commit*, then *Reading new files 37 / 120*) and, after two seconds, for how long.

Files are listed by name only. Hover over one to see its full path, or click **Full paths** to show the folders
for every file (click **File names** to go back; RinAgent remembers your choice). If two changed files share a name,
such as two `index.ts`, the folder each one is in appears beside it.

Prefer before-and-after next to each other? Click **Side by side** in the Changes panel (or set **Diffs** in the theme menu,
see [section 11](#11-change-the-theme-and-appearance)). Removed lines then show on the left and their replacements on the right.

**One screen?** Click **Dock** in the panel's title bar. *Changes* (and *History* and *Help*) then open as a column beside
the conversation instead of covering it, so you can read Claude's reply and the diff together. Drag the panel's left edge to
make it wider or narrower (double-click the edge to reset). Click **⇤ Float** to go back. RinAgent remembers both.

### Open a file in your editor

Every edit card, and every file in *Changes*, has an **Open** button that opens the file at the first change. You can
also **click a line number** in any diff to jump to that exact line.

RinAgent asks which editor to use: **VS Code, Visual Studio, WebStorm, Cursor, Windsurf** or **VS Code Insiders**. Tick
**Always use this for Frontend** (or whichever repo) and it won't ask again for that repo, so the frontend can open in
WebStorm and the backend in Visual Studio. To always use one editor everywhere, or to hide the buttons (**Off**), change
**Open files in** in the theme menu ([section 11](#11-change-the-theme-and-appearance)); remembered per-repo choices are
listed there too, with **Forget** to be asked again.

- **VS Code, Cursor, Windsurf**: the first time, your browser asks whether to open the link. Tick *Always allow* there and
  it won't ask again. The desktop app opens them straight away.
- **WebStorm** opens at the line, in the window you have open.
- **Visual Studio** opens the file at the line in the Visual Studio window whose solution contains it, and brings that window
  to the front, so with two solutions open in two windows each file lands in the right one. If no open
  solution contains the file, it opens in a running Visual Studio (or starts one) at the top of the file. It never opens
  a solution a second time.
- While it's on its way, a note at the bottom says **Opening member.ts in Visual Studio**, then **Sent to Visual
  Studio**, since an IDE can take a few seconds to appear. Clicking **Open** again meanwhile doesn't open it twice.
- Visual Studio and WebStorm are found automatically. If one shows **not found** because it's installed somewhere unusual,
  set the environment variable `RINAGENT_VISUALSTUDIO` (path to `devenv.exe`) or `RINAGENT_WEBSTORM` (path to
  `webstorm64.exe`) before running `start.ps1`.

### Undo what Claude just did

After each turn that changed files, a row lists them, e.g. **Changed 3 files** `~ app.component.ts` `+ members.service.ts`
`− old.ts` (`~` changed, `+` new, `−` deleted). Click a name to open it.

Click **↶ Undo this turn** to put those files back exactly as they were before the turn: edits are reversed, new files
are removed and deleted files come back. It only touches files that turn changed. If you (or a later turn) changed one of
them again afterwards, that file is **left alone** and listed, so your own work is never overwritten. Changed your mind?
Click **↷ Redo**. With your next message, Claude is told which files were put back, so it reads them again before editing.

It works in any folder that's a git repository, and doesn't stage, commit or stash anything. It also works after you
**Stop** Claude halfway, which makes it handy for trying Auto mode. Undo is available until RinAgent is restarted.

> RinAgent **never commits on its own.** You commit from *Changes* (below), the way you normally do (VS Code, Visual
> Studio, `git commit`…), or by asking Claude: *"commit this with a short message"*.

### Commit from RinAgent

At the top of **Changes → Uncommitted**:

1. **Choose the files.** Every file is ticked. Untick the ones to leave out; the box beside a folder's name ticks or
   unticks all of its files.
2. **Write the message**, or click **✻ Draft with Claude**. Claude (the small, cheap Haiku model) reads the ticked
   changes and your last few commit messages, and writes one in the same style, e.g. with your team's `feat(claims):`
   prefix. It's separate from your conversation: it doesn't make the conversation longer, and Claude's voice isn't used.
   Hover over the button to see about how many tokens it sends. Afterwards it shows what the draft cost (usually a
   fraction of a cent). Edit the draft as you like.
3. Click **Commit 4 files to Frontend and Backend** (or press **Ctrl + Enter** in the message box).

You get **one commit in each repo** that has ticked files, all with the same message, which suits a change made across
frontend and backend together. Only the ticked files go in: anything you'd already staged in your editor stays staged and
out of this commit. New files are added for you.

Your repos' own git hooks run as usual (linting, tests, commit-message checks). If a hook stops the commit, its message
appears in red and **nothing is committed in that repo**. Fix it and commit again. The button waits while Claude is
working in this tab; if Claude is busy in another tab on the same repo, RinAgent asks **Commit anyway?** first.

Commits use your normal git name and email. RinAgent doesn't push: push from your editor or ask Claude.

### What else uses your changes (impact check)

In a workspace with a [code map](#code-map-optional), each changed file in **Changes → Uncommitted** gets a line per
method it touches, saying how it changed and what uses it:

- **removed or renamed** (red): the map has it, but the file doesn't any more. Anything calling it will break.
- **signature changed** (yellow): its declaration line changed, so its parameters or return type may have.
- **fields changed** / **declaration changed** (yellow): a class's or record's own lines, such as a `Response` record.
- **changed**: only the body. Callers are probably fine, but they're listed to check.

A coloured **⚠ Frontend** (or **⚠ Backend**) tag means something in the other repo uses it. Click the line for the list:
direct callers, frontend calls that reach a backend endpoint over HTTP (with the route), the endpoint that sends a
handler its Query or Command, and one step further to the screens behind them. Names are links that open the file at
that line. **Draw around** shows it on the code map; **Ask Claude to check these** puts a request in the message box,
listing every place with its file, for you to send or edit. Nothing goes to Claude unless you send it.

**When you commit only one repo** and a ticked change is used from the other, a yellow note above the button says so,
with **Show** to open those changes. It's a reminder, not a block: commit anyway if that's expected.

**When Claude commits** (a `git commit` in its terminal), RinAgent checks the changes going in the same way. If something
in another repo uses them, a note appears in the conversation, saying whether that repo has uncommitted changes in those
files, and Claude is told too, so it can mention a frontend change that's still needed. The commit isn't blocked.

It goes by the map, so it sees what the map sees: calls through reflection or strings, templates written as strings,
and left-out folders aren't covered. The map can also be older than your code: the check finds each method in the file
as it is now, and anything new since the last map update isn't listed yet. **Update now** in the Code map panel brings
it up to date. After this RinAgent update, use **Rebuild from scratch** once so the map gets the handler links.

### See recent commits

**Changes → Commits** lists the newest commits on a folder's current branch, newest first. With several folders, pick
one at the top (**Frontend**, **Backend**…); RinAgent remembers your pick for each workspace and starts on the `cwd`
folder. Under it you see the branch and whether it's pushed. **Show older commits** loads more.

| You see | It means |
|---|---|
| `develop`, `🏷 v1.2` | Branches and tags pointing at that commit |
| **✻** | Made while Claude was running a reply (Claude committed it) |
| **not pushed** | Only on this computer so far |
| **· 2 commits not pushed to origin/develop** (top) | How far your branch is ahead of the remote |
| **· not on the remote yet** (top) | The branch has never been pushed |

Click a commit to see its full message and what it changed, file by file, with **Open** buttons. For a merge you see what
the merge brought in. In a task's tab you see the task branch's commits. RinAgent remembers which view you used last.

The **✻** marks are kept in `claude-commits.json` next to `workspaces.json` (in the desktop app, `%APPDATA%\RinAgent\`).
Nothing is written into your repos.

---

## 8. Work on a task in its own branch

Use this when you start a piece of work like a ticket or a bug fix. Each task gets its **own branch and its own copy of the
folders**, so you can switch between tasks, or run two at once, without them getting mixed up.

**Start a task**

1. Open your main workspace's tab.
2. Click **＋** at the end of the tabs and choose **New task from …**. Type a name (e.g. `claims status column`) and choose a prefix (`feature/`, `bugfix/`, `hotfix/`).
3. Check the preview. It shows the branch name and where the folders will be created. Click **Create task**.

The task opens in its own tab, marked **⎇**, and the top bar shows the new branch. Each task gets
its own colour automatically, different from its workspace and the other tasks, so the stripe and the **Typing into …** tag
make it obvious which task you're about to message. You can change the colour with the **✎** on the task's tab. A task starts
with its workspace's theme, if that has one.

**Good to know**

- Your normal folders are **not touched**. Unsaved or uncommitted work there stays there.
- A task folder starts **without installed packages** (`node_modules`, `bin/obj`). Claude knows this and will
  run `npm install` or `dotnet restore` when it needs to build. You can also ask it to.

**Finish a task**

1. Commit your work on the task branch, then merge it or open a pull request as usual.
2. Open the task's tab, click its **✎**, then **Finish task**.

The task's folders are removed. **The branch and its commits are kept.** If something is still uncommitted, RinAgent
warns you first. Commit it, or choose **Remove anyway** to throw it away.

### Several workspaces at once (tabs)

Each open workspace (or task) has a **tab** at the top. Claude can work in several tabs at the same time: start something
in one, switch to another and carry on there. Each tab keeps its own conversation.

- **Open another:** click **＋** at the end of the tabs and pick a workspace. **New workspace…** and **New task from …** are
  in the same menu.
- **Switch:** click a tab, or press **Alt + 1** to **Alt + 9**. In the desktop app, **Ctrl + Tab** and **Ctrl + Shift + Tab**
  work too.
- **Close:** the **✕** on the tab, or middle-click it. If Claude is still working there, RinAgent asks first. Drag tabs to
  reorder them. Your open tabs come back the next time you start RinAgent.

Each tab shows what Claude is doing there:

| Tab shows | It means |
|---|---|
| **●** (grey) | Nothing going on |
| **✻** and a timer | Claude is working, for that long |
| **!** (yellow) | Claude needs you: an approval or a question |
| **✓** | Finished while you were in another tab. Clears when you open it |
| **✗** | Stopped with an error while you were in another tab |
| **⚠** (red) | Disconnected from RinAgent |
| **⚠** (yellow, after the name) | This tab shares a folder with another open tab (see below) |

The window title, the tab icon and the desktop app's taskbar icon show the most urgent tab, e.g. **● Needs you — Billing**.
In the desktop app each tab notifies you on its own, and clicking the notification opens that tab.

**Two tabs on the same repo.** If two open tabs use the same folder (or one inside the other), a yellow bar tells you which.
Claude in both tabs could then edit the same files and undo each other's work. If you send a message while Claude is busy in
the other tab, RinAgent asks **Send anyway?** first. To work on two things in one repo safely, use a **task** instead: it has
its own branch in its own folder, so it never clashes. **✕** hides the bar until the tabs change.

**Memory.** Each tab you've sent a message in keeps its own Claude running in the background, roughly 150–300 MB each. Past
four tabs, the **＋** menu reminds you. Close tabs you're not using if your computer slows down.

**Themes per workspace.** Give a workspace its own theme in its settings (**✎**), or in the theme menu choose **Theme for:
Only this workspace**. Switching tabs then crossfades between them, and the tab shows the member's emoji. Workspaces without
their own theme follow the theme menu. Claude's voice on/off and its strength apply to every tab.

### Code map (optional)

A **code map** lists a workspace's classes and methods, and what calls what, across all its folders. With one, Claude
looks things up ("who calls this?", "where is that defined?", "how does this screen reach the database?") instead of
searching file after file, which is faster and usually cheaper on big repos. It's made by
[graphify](https://github.com/Graphify-Labs/graphify), a free, open-source program that RinAgent installs only if you ask.

**Turn it on:** in the workspace's settings (**✎** on its tab), tick **Code map**, and save. A **Map** chip appears under
the tabs, next to the folder chips. Click it:

1. **Install graphify**, the first time. RinAgent finds what this computer can install it with (`uv`, `pipx`, or Python
   3.11.5 or newer with `pip`) and shows the exact command; nothing is installed until you click. With no Python at all,
   it tells you to install Python from python.org first.
2. **Build the map.** graphify reads every code file in the workspace's folders. It runs **offline** (code only, no API
   key, nothing sent anywhere) and keeps the map in RinAgent's own folder (`maps\` next to `workspaces.json`), so
   **nothing is added to your repos** and the Changes panel doesn't see it.

**How long it takes** depends mostly on how many files graphify reads, and Windows is much slower at it than Linux: a
real Angular repo with 5,300 files took 24 minutes, a .NET repo with 2,200 files about 6. The panel shows a timer while
it builds, how long each folder took afterwards, and a **Stop** button. Stopping loses nothing: graphify keeps the files
it finished, so the next build carries on from there. Later **Update now** runs only read the files that changed.

**Leave out what isn't your code.** Under **Leave out of the map** in the panel, RinAgent lists the folders that make up
most of the map, each with a **Leave out** button. Icon packs, copied libraries and generated files often turn out to be
half the map (and of the build time), and they only get in Claude's way. The rules are written like `.gitignore`, one
per line; new maps start with these, which are never code someone wrote:
`*.min.js`, `*.bundle.js`, `*.chunk.js`, `**/assets/**/*.js` and `wwwroot/lib/`. Changes apply from the next build; use
**Rebuild from scratch** to take things already in the map out. RinAgent hands the list to graphify for the run only:
nothing is written into your repos or your git settings.

**Frontend and backend, linked.** After mapping, RinAgent links your Angular HTTP calls (`HttpClient` and Kendo
`DataSource` URLs) to the C# code that serves them:

- **Controllers** with attribute routes (`[Route]`, `[RoutePrefix]`, `[HttpGet("…")]`…): linked to the action method.
- **Minimal APIs** (`app.MapGet("…")`, `group.MapPost("…")` with `MapGroup("api/…")` prefixes in the same file): linked to
  the method that registers the route, such as `MapEndpoints()`, and from there to the query or command it sends.
- **Handlers (CQRS / mediator).** Nothing calls a handler directly: an endpoint creates a `Query` or `Command` and sends
  it. RinAgent links the code that creates it to the handler that takes it (a class implementing a `…Handler` interface,
  such as `IRequestHandler<Query, Response>`), so "who uses this handler?" reaches the endpoint, and from there the
  Angular screens. The panel shows how many it linked.

So "who calls this endpoint?" finds the Angular service, and Claude can follow a click all the way from a component to
the database. The panel shows how many calls and endpoints it found and how many it linked. Not linked: routes set up
only in `WebApiConfig`, route groups created in another file, and routes built from constants instead of text.

**Keeping it up to date.** The map only changes when you click **Update now** (only changed files are read again) or
**Rebuild from scratch**. The chip shows when it was last updated, e.g. **Map · 2h ago**, and turns yellow when a
folder has new commits since then. Claude is told when the map was made, and to check a file before changing it.

**What Claude does with it.** In a workspace with a map, Claude is told about it when a conversation starts, and gets a
one-line reminder (once per reply) when it goes to search files. Its lookups (`graphify query`, `def`, `callers`,
`callees`, `chain`…) run **without an approval card**, because they only read the map; anything else still asks.
You'll see them as ordinary terminal steps.

**See the map.** Under *See the map* in the panel:

**Draw around it** opens RinAgent's own map view over the window. Type a class, method or file (e.g. `ClaimsService`) and
pick how far around it to draw (1–3 steps). It works on any size of map, and it's drawn in your theme:

- Each item is in its folder's chip colour (Frontend, Backend…). Classes are labelled boxes, methods are dots, files are
  dashed boxes, and things outside your code (libraries, framework types like `Injectable`) are small hollow circles.
  What you asked about glows in the theme's accent colour.
- **Frontend → backend HTTP calls** are dashed accent lines labelled with the route (`GET /api/claims/{id}/status`);
  ordinary calls are arrows; "belongs to" lines are faint.
- **Hover** an item to light up its neighbours. **Click** it for a card: its file and line, how many calls go in and
  out (and how many over HTTP), **Open** (in your editor, at that line), **Draw around this**, and **Ask Claude**, which
  puts a question about it in the message box for you to edit and send. **Double-click** draws around it straight away.
- **Scroll** to zoom, **drag** to move things around. The list button shows the same items as a list, by folder;
  **Esc** closes the view. If a name isn't found, it suggests close matches.

The other three open in a browser tab, restyled in your theme's colours (folders in their chip colours):

| View | What you see |
|---|---|
| **Whole map** | Everything as one graph. Only for maps up to 5,000 items; bigger ones are too much to draw at once, so draw around something instead. |
| **Call flow** | Diagrams of how calls flow through the code, section by section, with tables of who calls what. |
| **Folders and files** | The folders and files as a tree you can fold and unfold, with each file's classes and methods. |

The first time one of these is drawn takes a moment (a few seconds on big maps); after that it opens straight away until
the next update. Everything works offline: RinAgent serves the drawing libraries itself.

**Turn off** stops Claude using the map (the files stay); **Delete the map files** removes them.

---

## 9. Continue an earlier conversation

Click **History** to see past conversations in the current workspace (or task), newest first. Click one to reopen it.
The earlier messages appear, and your next message carries on from where it left off.

A long conversation takes a moment to open. A card shows **Reading the conversation** while its transcript is loaded,
then **Drawing its steps** with a real count (`1,240 / 3,100`) and a progress bar. The message box waits until it's done.
Opening another conversation or clicking **New session** meanwhile simply switches to that one. A quick one opens with no card.

Long conversations show their **latest part**, so the page stays quick. **Show earlier steps** at the top adds more,
and keeps your place.

Click **New session** to start fresh. Claude forgets the conversation, but not your code or your settings.

**The conversation strip.** The thin line under the folder chips shows the open conversation's name, what it has cost so
far and how many messages you've sent, e.g. `💬 Claims status column · $0.4213 so far · 12 messages`. A new conversation
says *New conversation* until your first message; after that Claude Code names it from what you're working on.

To give it your own name, click the name, type, and press **Enter** (**Esc** cancels). The name is saved with the
conversation, so **History** shows it, and so does Claude Code's own resume list in a terminal. Each tab shows its own
conversation's strip. Focus mode hides it with the other top bars.

---

## 10. Reading the screen

**Top row:** one tab per open workspace (with **✎** to edit the active one) · **＋** to open more · **Changes** · **History** · **New session** · **Help**
(see [Several workspaces at once](#several-workspaces-at-once-tabs))

**Coloured stripe** (very top, if the workspace has a colour) and the **Typing into …** tag above the message box: which
workspace or task your next message goes to.

**Second row:** one chip per folder:

| You see | It means |
|---|---|
| **Frontend** ⎇ `develop` | The folder's current git branch |
| **●3** | 3 files changed and not yet committed |
| `cwd` | The folder Claude starts in |
| *not a git repo* | The folder isn't a git repository (branches and *Changes* won't work there) |
| **@ 2,090 files · 12s ago ↻** (right) | How many files you can mention, and when that list was last updated. Click to refresh it |
| **Green dot** (right) | Connected to RinAgent. **Red** means the PowerShell window was closed or RinAgent stopped |

Hover over a chip to see the full folder path.

**Under the chips:** the conversation strip, with the conversation's name, cost so far and message count
(see [section 9](#9-continue-an-earlier-conversation)).

**The browser tab** also tells you what's happening, so you can work in another tab or window and glance back:

| Tab title | It means |
|---|---|
| **✻ Working** — *workspace* | Claude is busy |
| **● Needs you** — *workspace* | Claude is waiting for you to approve something or answer a question |
| **✓ Done** — *workspace* | Claude finished while you were away (clears when you come back) |
| **✗ Error** — *workspace* | The run ended with an error |
| **⚠ Disconnected** | RinAgent stopped (see [Troubleshooting](#13-troubleshooting)) |

With several tabs open, the title shows the most urgent one, plus how many others are working, e.g. **✻ Working — Billing (+1 working)**.

The tab icon shows your theme's emoji with a coloured dot for the same states.

### Nightcord touches

Little things that go with the Nightcord at 25:00 themes. The ones marked *voice* only appear when **Claude's voice** is on
in the theme menu.

- **Greeting.** A new, empty conversation shows a line from your member (or a plain "Ready when you are" with the voice off)
  over a faint pattern of her motif: notes for Kanade, flowers for Mafuyu, paint dabs for Ena, sparkles for Mizuki.
- **25:00.** At 1 AM (25:00, Nightcord's meeting time), a **🕐 25:00** pill lights up at the top. *Voice:* your member also
  says something about the hour, once a night: click **✕** to dismiss it until tomorrow.
- **Ask her to review.** In *Changes*, **🎨 Ask Ena to review** (or your member) has Claude review every uncommitted change
  in her style without changing anything: Kanade checks the flow of the logic, Mafuyu lists real problems and nothing else,
  Ena looks at UI, naming and messy structure, Mizuki hunts edge cases.
- **Footer status.** While Claude works, the footer says who's working and for how long ("Claude is working · 14s";
  *voice:* "🎨 Ena is sketching · 14s"), so you can see it even when you've scrolled up.
- **Notifications** (desktop app, *voice*). The pop-up title is in her manner ("Done. Go look at it. Now."); the text under it
  stays factual.
- **Reactions** (*voice*). A one-line reaction when tests pass after failing, when you Undo or Redo a turn, and after compacting.

All the lines are in `web/src/app/nightcord.ts` if you want to change them.

### Focus mode

On a laptop screen, click **⤢** at the top right (or press **Ctrl + Shift + F**) to hide the two top bars and give the
conversation the room. A small **Changes** button and **⤡ Exit focus** stay at the top right. The message box, context meter
and Auto switch stay where they are. RinAgent remembers focus mode until you turn it off.

### Context meter: why long conversations cost more

Next to the message box, **Context 92k / 200k** shows how big the conversation is, in tokens. Claude doesn't remember
earlier messages: every time you send something, the **whole conversation** is sent again, including every file Claude
read and every command output. So in a big conversation even "hi" is a big request. The bar turns yellow as it nears
the auto-compact point.

**Compact** has Claude write a summary of the conversation so far and continue from that, so each later message sends much
less. Claude keeps what matters (the task, decisions, files involved) but forgets the exact details of old outputs.
It takes a little while, and you can press **Esc** to cancel. The conversation shows a line like
*Compacted the conversation: 182k → 11k tokens*.

**Auto-compact** does this for you: after a reply that takes the conversation past **200k tokens**, RinAgent compacts it
straight away, while it's still cheap to read. Change the point (100k, 200k, 400k or Off) under **Auto-compact** in the
theme menu. With *Off*, Claude Code still compacts on its own, but only when the conversation is nearly full, which on
newer models can be around 800k tokens. That's why RinAgent compacts much earlier by default.

Tips that keep costs down:

- **Start a New session for each new task** instead of one conversation all day. Your CLAUDE.md rules load again automatically.
- **Reply within about 5 minutes when you can.** Recent conversation is cached and costs about a tenth as much to send
  again. After a longer pause the whole conversation is sent at full price once more.
- **Use @ to point at files** rather than asking Claude to search: everything it reads stays in the conversation.

The cost on each **Done** line is that reply's own cost, followed by the conversation total. Hover over it to see the
tokens. These are Claude Code's estimates at API prices; on a Pro or Max plan they count toward your usage limits instead.

---

## 11. Change the theme and appearance

**Settings** (in the theme menu: *All settings*, or **Ctrl + K** → *Settings*) has everything in one place: notifications
and their sound, Claude's voice and auto-compact, which editor opens files, the look (font, diffs, panels, focus mode),
and a list of keyboard shortcuts.

Click the button at the far right of the top bar (it shows the current theme, e.g. **🎼 Kanade**).

At the top of the menu are these settings:

| Setting | Choices |
|---|---|
| **Text font** | **Regular** (default): an easy-to-read font for text, with code, file paths and branch names in monospace. **Monospace**: everything in a code font, like a terminal. |
| **Claude's voice** | **Off** (default), or **Like Kanade / Mafuyu / Ena / Mizuki**: just for fun, Claude chats in the manner of your theme's member (Kanade gentle and quietly determined, Mafuyu flat and deadpan, Ena dramatic and opinionated, Mizuki cheerful and teasing), and its replies get the member's emoji. Only the tone of chat changes: code, files, commit messages, plans and warnings stay normal. It follows the theme (each workspace's own theme, if it has one), and a change applies from your next message in the same conversation. Each theme card in the menu describes its voice, with a sample line. |
| **Strength** (with a voice on) | **Light**: one short in-character line per reply, and the working phrases, reactions and notifications stay plain. **Normal** (default): noticeable throughout, with those extras on. **Strong**: fully in character from the first line to the last. The menu shows what each level adds: the voice instructions (about 420–590 tokens per message, cached, so they cost about a tenth after the first message) and a rough estimate of how much longer replies get (Light ~10–20 tokens, Normal ~30–60, Strong ~80–150). |
| **Open files in** | What **Open** buttons and diff line numbers use: **Ask each time** (default; can remember per repo), or always VS Code, Visual Studio, WebStorm, Cursor, Windsurf or VS Code Insiders, or **Off**. Remembered per-repo choices show underneath, with **Forget**. |
| **Auto-compact** | When to compact the conversation automatically: at **100k**, **200k** (default) or **400k** tokens, or **Off** (Claude Code's own, near full). See [the context meter](#context-meter-why-long-conversations-cost-more). |
| **Diffs** | **One column** (default): removed and added lines one under the other. **Side by side**: before on the left, after on the right. |

Below them, pick one of the four Nightcord at 25:00 themes. With a workspace open, **Theme for** chooses whether your pick is
for **All workspaces** (every one without a theme of its own) or **Only this workspace**. Each option shows a small code sample in its own colours,
so you can compare them first.

| Theme | Feel |
|---|---|
| 🎼 **Kanade** | Midnight composer. Indigo night, silver text, rose accents. *(default)* |
| 🥀 **Mafuyu** | Empty SEKAI. The calmest one: quiet grey-lavender, code fading from violet to sky blue. |
| 🎨 **Ena** | Dawn sketchbook. Warm charcoal and cream paper, earthy paint colours. Least blue light, nice for late nights. |
| 🎀 **Mizuki** | Before sunrise. Deep plum with soft candy pastels. |

All four are dark themes tuned for long coding sessions, and code is easy to read in all of them. Added lines are always
green and removed lines always red, so diffs read the same whichever you choose. Your choices are remembered in this browser.

**Animations.** RinAgent uses a few short animations: new messages slide in, cards open and close smoothly, the ✻ turns while
Claude works, approval and question cards glow briefly when they appear, and themes crossfade. They all switch off if you turn off
**Windows Settings → Accessibility → Visual effects → Animation effects**.

---

### Your own characters

Under the four Nightcord members, the theme menu has a second list, **Your characters**. The Nightcord members are built
in: they're always there and can't be changed or deleted. Your characters you can add, edit and delete freely.

1. **New character…** (in the theme menu, or **Ctrl + K** → *New character*).
2. Say **who it is**: a character from a game, show or book ("Hatsune Miku, Vocaloid"), or your own ("a sleepy cat who
   loves tidy code"). Optionally add notes ("green accents", "keep the voice light") and **Start from** a Nightcord
   member's colours.
3. **Ask Claude to write it.** In about 20–40 seconds (a few cents, on Sonnet, with no access to your files) Claude writes
   the whole set: colours (page, panels, text, accent, success / warning / error, your two repo colours, code colours),
   the voice (how they talk, example lines), and the little touches (greeting, working phrases, footer word, reactions,
   notification titles, the 25:00 line, how their review sounds, a background pattern).
4. Check it in the **preview**, drawn in its own colours. **Ask Claude to change it** ("warmer colours", "less dramatic",
   "more food jokes"), or edit any field yourself; the preview follows. The voice's size per message is shown.
5. **Save** (with **Use it now** ticked, it becomes your theme straight away, or this workspace's if it has its own).

Rules, the same as for the Nightcord members: no artwork, only colours and an emoji; for a real character Claude
describes the personality in its own words, without quoting their lines or songs; and the voice only colours Claude's
chat, never code, commands or warnings. Themes are dark (the app is designed for it), and RinAgent lightens any colour
that would be hard to read.

Each character card has **✏ Edit** and **🗑 Delete**. Deleting one that a workspace uses puts that workspace back on the
theme menu's choice. **Export** (in the editor) saves a character as a small `.json` file; **Import…** in the theme menu
adds one, so you can share characters. They're kept in `characters.json` next to `workspaces.json`.

## 12. Keyboard shortcuts

| Keys | Does |
|---|---|
| **Ctrl + K** | Go to a tab, workspace, conversation, file or action |
| **Ctrl + F** | Search this conversation (Enter: older match, Shift + Enter: newer) |
| **Enter** | Send your message (while Claude works: queue it) |
| **Shift + Enter** | New line in your message |
| **@** | Mention a file |
| **↑ / ↓**, **Enter / Tab** | Choose and insert a file from the @ list |
| **Esc** | Stop Claude / close a floating panel |
| **Ctrl + V** | Paste a screenshot into your message |
| **Ctrl + Enter** | In the commit message box: commit the ticked files |
| **Ctrl + Shift + F** | Focus mode on / off (in focus mode, a dot per tab at the top right; click one to switch) |
| **Alt + 1** … **Alt + 9** | Switch to that workspace tab |
| **Ctrl + Tab** / **Ctrl + Shift + Tab** | Next / previous tab (desktop app only; the browser keeps these for its own tabs) |
| **A** / **Shift + A** / **D** | On an approval card: allow / the first *always allow* choice / deny |
| **Alt + Y** / **Alt + Shift + Y** / **Alt + N** | The same, while typing in the message box |

---

## 13. Troubleshooting

**RinAgent feels slower than the Claude Code console.**
Open **Settings → Performance** (or **Ctrl + K** → *Performance report*). For each reply it shows how long each step
took, split into Claude's own time (the API and Claude Code: the same as in the console) and RinAgent's own time
(expanding @-mentions, recording your files for Undo, its hooks, and recording what changed afterwards), plus starting
Claude Code, time spent waiting for you on approvals, slow server requests, and timings in the page (opening a
conversation, the Changes panel). **Side-by-side check** runs one tiny prompt with your usual `claude` console and with
RinAgent's way in the same folder, and compares start-up and response times (about 20–40 s, well under a cent, on Haiku).
**Copy report** or **Save as file** gives you Markdown to send. It holds timings and counts only: no prompts, code or
file paths. The log is also kept in `logs\perf.jsonl` next to `workspaces.json`.

**A red bar says "Lost the connection to RinAgent".**
The page can't reach the RinAgent server, usually because it was closed or restarted. The page tries again by itself
(after 1 s, then 2, 4, 8 and every 10 s), and **Try now** tries straight away. Your conversation and anything you've
typed stay on screen; once it reconnects, your next message carries on the same conversation. If a reply was running
when the connection dropped, that reply stopped, and the conversation says so. If the bar stays, start RinAgent again
(`start.ps1`, or reopen the desktop app).

**Desktop app: Windows says "Windows protected your PC".**
The app isn't signed with a certificate. Click **More info → Run anyway**. You only need to do this once.

**Desktop app: no notifications appear.**
Check **Windows Settings → System → Notifications** and make sure notifications are on for **RinAgent**. Notifications only
appear when RinAgent isn't the window you're looking at.

**The dot is red / "Not connected".**
RinAgent isn't running. Start it again with `.\start.ps1`, then refresh the browser.

**Claude replies with an authentication or API key error.**
Check that `ANTHROPIC_API_KEY` is set (`echo $env:ANTHROPIC_API_KEY` in PowerShell), then restart RinAgent.

**I changed RinAgent's code but the screen looks the same.**
Stop RinAgent (close the PowerShell window or press **Ctrl + C**), run `.\start.ps1` again, and refresh the browser.
It rebuilds automatically when the code has changed.

**"Folder not found" when saving a workspace.**
The path is wrong or the drive isn't connected. Use **Browse…** instead of typing it.

**A folder shows "not a git repo".**
Branches, *Changes* and *Tasks* need git. Pick the repo's top folder (the one that contains `.git`), not a sub-folder.

**"+ Task" fails with "folder already exists".**
A task with that name was created before. Pick another name, or finish or delete the old task first.

**The build fails inside a task.**
The task folder doesn't have packages installed yet. Ask Claude: *"run npm install"* or *"run dotnet restore"*.

**"Finish task" refuses because of uncommitted changes.**
That's protecting your work. Commit it first, or use **Remove anyway** if you really want to discard it.

**Changes, History or Help show "404", or there's a red ⚠ bar at the top.**
An older RinAgent is still running in another PowerShell window, and the page is talking to it. Close the other
RinAgent windows, run `.\start.ps1` again (it offers to stop the old one for you), and click **Reload this page**.

**"Port 4317 is already in use".**
Another RinAgent is already running. `.\start.ps1` asks whether to stop it; answer **Y**. If a different program
uses that port, change `"port"` in `workspaces.json`.

**Claude did something I didn't want.**
Nothing is committed automatically. Open **Changes** to see exactly what changed, then ask Claude to undo it
(*"revert your change to member-list.component.ts"*) or discard it in your git tool.
