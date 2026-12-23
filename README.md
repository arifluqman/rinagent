# RinAgent

A web UI on top of the Claude Agent SDK (the engine inside Claude Code). Use it to work on a task that spans
a frontend and a backend repo at the same time.

> **Using RinAgent?** Read the **[user guide](docs/GUIDE.md)**. It's also in the app under **Help**.
> This README is for people changing RinAgent itself.

Made by **@heyakariin**. MIT licensed (see [LICENSE](LICENSE)). Icons from [Lucide](https://lucide.dev); mermaid, d3 and vis-network for the code map's views (see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).

**You need an Anthropic API key** (from the Claude Console, pay as you go) in the `ANTHROPIC_API_KEY` environment
variable. RinAgent is built on the Claude Agent SDK, and Anthropic doesn't allow apps like this to use a claude.ai
Free/Pro/Max subscription login, so a subscription on its own won't work here.

## Install

**Desktop app (Windows 10/11, 64-bit).** No Node needed.

1. Install [Git for Windows](https://git-scm.com/download/win), and set your API key once (then sign out and in, or restart):
   ```powershell
   setx ANTHROPIC_API_KEY "sk-ant-..."
   ```
2. Download `RinAgent-Setup-<version>.exe` from [Releases](https://github.com/arifluqman/rinagent/releases) and run it.
   The installer isn't code-signed, so Windows may say "Windows protected your PC": click **More info → Run anyway**.
3. Click **+ New** to set up a workspace: pick your repo folders, give each a short alias (`fe`, `be`), choose the one Claude starts in.

To update, run a newer installer; settings in `%APPDATA%\RinAgent` are kept.

**From source (browser version).** Needs Node 22.22.3+ (or 24.15+), Git and the API key.

```powershell
git clone https://github.com/arifluqman/rinagent.git
cd rinagent
.\start.ps1        # first run installs and builds (a few minutes), then opens http://localhost:4317
```

If PowerShell won't run the script, allow local scripts once: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.
To update: `git pull`, then `.\start.ps1` (it reinstalls and rebuilds when something changed).

Then read the **[user guide](docs/GUIDE.md)** (also in the app under **Help**).

The four themes, and the optional "Claude's voice" and other touches, are a fan tribute to Nightcord at 25:00 from
*Project SEKAI COLORFUL STAGE!*. RinAgent is a fan-made project, not affiliated with or endorsed by SEGA,
Colorful Palette or Crypton Future Media. It contains no art, music or text from the game: the palettes, character
descriptions and lines are original, and member names are used only to say which theme is which.

## Features

- **Several repos in one session.** Claude starts in the workspace's primary folder; the others are added as extra working directories.
- **Folder picker.** Create and edit workspaces in the app; saved to `workspaces.json`.
- **Code map (optional).** Per workspace, a map made with [graphify](https://github.com/Graphify-Labs/graphify)
  (installed on request, not bundled): `graphify extract --code-only --no-cluster` per repo into `maps/<workspace>/`
  next to the config, merged, plus RinAgent's own frontend→backend links (Angular `HttpClient`/Kendo URLs matched to
  ASP.NET attribute routes and Minimal API `Map*`/`MapGroup` routes, added as `calls` edges; `server/src/apilinks.ts`).
  A per-workspace leave-out list (`maps/<ws>/skip.json`) reaches graphify as a temporary `core.excludesFile` through
  `GIT_CONFIG_*` variables; builds can be stopped (the process tree is ended). Mediator handlers are linked to the code
  that creates their Query/Command (`addCqrsEdges`), from graphify's own `calls` and `generic_arg` edges.
- **Your own characters** (`server/src/characters.ts`, `web/src/app/character-editor.component.ts`): themes + voices
  beside the built-in Nightcord members, kept in `characters.json`. Claude writes one from a description (one Sonnet
  request, no tools, no project settings); every character is checked (lengths, colours, WCAG contrast fixes) before
  it's saved or used. Theme ids are `c-…`; the voice prompt, reactions, working phrases, notifications, review and
  background pattern all come from the character.
- **Performance log** (`server/src/perf.ts`): a `TurnTimer` per reply (prepare, Undo snapshot, Claude Code start,
  first output, Claude's time, hooks, waiting for approvals, wrap-up), request timings by route, page timings
  (`POST /api/perf/client`), and a side-by-side run of the console (`claude -p --output-format stream-json`) against
  the SDK. `GET /api/perf/report` gives Markdown without prompts or paths; kept in `logs/perf.jsonl`.
- **Impact check** (`server/src/impact.ts`): maps each uncommitted hunk to the methods it touches (each mapped method is
  found again in the current file; a method runs until the next one starts) and lists their callers through `calls`,
  HTTP and sends edges. Shown in the Changes panel, as a soft note when committing one repo, and when Claude runs
  `git commit` (a PreToolUse hook adds `additionalContext` and sends an `impact_note` event). Claude gets a short note and a once-per-reply
  nudge (PreToolUse hook) before searches; read-only lookups on that map are approved automatically. Updates only on
  click. "Draw around it" is RinAgent's own view (`web/src/app/map-view.component.ts`, vis-network, theme and folder
  colours, data from `GET …/codemap/around`); the whole map, call flow and folder tree are graphify's pages, restyled to
  the theme (`themePage`) and served with the drawing libraries from `web/public/vendor/` instead of CDNs.
  See `server/src/codemap.ts`.
- **Commit and commit history.** The Changes panel commits ticked files in each repo with one message
  (`git commit --only` with the paths, so other staged work stays out; new files are added first and un-added if a hook
  rejects the commit). *Draft with Claude* is a one-off `query()` on `haiku` with no tools, no settings and
  `persistSession: false`, given the ticked diffs (~6k tokens max) and recent subjects. The Commits view shows one
  repo at a time (its `git` calls run in parallel), marks unpushed commits (`@{u}..HEAD`), and marks commits made during a
  reply (HEAD before/after each turn, stored in `claude-commits.json`); see `server/src/commits.ts`.
- **Workspace tabs.** Several workspaces open at once, each with its own WebSocket and Claude Code process
  (`web/src/app/session.ts`; `agent.service.ts` keeps the tab list and exposes the active one). Tabs show live status;
  the window title, favicon and taskbar show the most urgent tab, and the desktop app notifies per tab
  (`rinagent:notify` → clicking sends `rinagent:activate`). Tabs that share a repo folder (same path or nested; compared
  in `clashes.ts`) get a warning, and sending while the other is busy asks first. A workspace can have its own `theme`.
- **Branch bar.** Current branch and changed-file count per repo, updated live (worktree-safe).
- **@-mentions.** Fuzzy file search across all repos (`@fe:src/app/...`, `@be:Controllers/...`). The file list (`fileIndex.ts`) is built
  on first use, refreshed in the background when older than 60 s, after each Claude run, and on demand
  (`POST /api/workspaces/:id/files/refresh`; status at `GET …/files/status`). Measured on a 40,000-file repo: build about 110 ms,
  search about 60 ms.
- **Claude's voice.** Optional: `server/src/persona.ts` appends a short tone description for the theme's member to the
  system prompt (chat replies only; files, code, commits, plans and warnings excluded). The system prompt is fixed per
  Claude Code process, so changing it closes the process and the next message resumes the same session with the new prompt.
- **Pictures in prompts.** Paste / drop / pick images; the page scales them to ≤1568 px on the long side (PNG, or JPEG if
  still over 3.75 MB) and sends them as base64 `image` blocks before the text (`server/src/app.ts` checks type, count ≤ 8
  and size ≤ 5 MB). History shows them again from the transcript.
- **Folded steps.** The page groups each run of 2+ finished tool calls (plus their answered approvals) into one summary
  line; nothing is folded while it's still running or waiting for you.
- **Docked panels / focus mode.** Drawer can float or dock (width via a drag handle, both in localStorage); focus mode hides
  the header and chip bar.
- **Context meter and auto-compact.** After each turn the server calls `getContextUsage({ detail: "summary" })` (a local
  estimate, no API call) and shows the size next to the message box. Compact sends `/compact` through the same input
  stream; its output is folded into one line using the `compact_boundary` message (`pre_tokens` → `post_tokens`).
  Auto-compact runs right after a reply that crosses the chosen size (default 200k), at most once per user message,
  because Claude Code's built-in auto-compact only triggers near the window's end (~784k+ on 1M-token models).
- **Per-reply cost.** `total_cost_usd` is cumulative per session (and carried over on resume), so the Done line shows the
  difference from the previous total, plus the running total.
- **Undo this turn.** Before and after each turn, every repo's working files are saved as a git tree using a throwaway
  index (`GIT_INDEX_FILE`), so the real index, branches and stash are untouched; see `server/src/snapshots.ts`. Undo restores the
  files that differ between the two trees, but only where the file still matches the "after" blob (`git hash-object`, which
  applies the repo's line-ending conversion); anything changed since is skipped. Redo is the same operation reversed.
  The next prompt tells Claude which files were put back.
- **Open in editor.** VS Code-style editors: `vscode://file/<path>:<line>` links (or cursor/windsurf/vscode-insiders) opened from
  the page; the desktop app passes those schemes to `shell.openExternal`. Visual Studio and WebStorm: `POST /api/workspaces/:id/open`
  (`server/src/editors.ts`) finds them (vswhere; PATH / Toolbox / install folders; or `RINAGENT_VISUALSTUDIO` / `RINAGENT_WEBSTORM`),
  checks the file is inside the workspace's roots, and spawns `webstorm64 --line <n> <file>` without a shell. For Visual Studio it
  first runs `vsOpen.ts` (PowerShell, path/line passed in env vars): it walks the Running Object Table for `!VisualStudio.DTE`
  instances, picks the one whose solution contains the file (`FindProjectItem`, else the solution folder), opens it, `GotoLine`,
  and activates the window; on any failure it falls back to `devenv /Edit <file>`.
  The page asks which editor to use (`opener.service.ts`), optionally remembering it per repo.
- **Approvals.** Edits and commands appear as Allow/Deny cards with a preview. "Always allow" buttons apply one of the
  `suggestions` Claude Code passes to `canUseTool` (returned as `updatedPermissions`, labelled with their scope); when it
  sends none, the fallback is conservative and lasts for the conversation only (accept edits, or that exact command).
- **Auto mode toggle.** `agent.ts` keeps one Claude Code session open per conversation (SDK *streaming input*: messages are
  pushed into `query()`'s prompt iterable; a turn ends at the `result` message). That lets `setPermissionMode()` switch
  between the workspace's mode and `auto` mid-run. The effective mode comes from the session's `init`/`status` messages and
  `setPermissionMode`'s answer (auto can be refused). Idle sessions close after 15 minutes and resume on the next message.
- **Formatted, streaming replies.** Markdown (headings, lists, code, tables) streamed word by word.
- **Real edit diffs.** Each edit card shows a line-numbered diff, captured with SDK `PreToolUse`/`PostToolUse` hooks.
- **Changes panel.** Every uncommitted change per repo (`git diff HEAD` + untracked files).
- **History.** Lists past sessions for the workspace and resumes them with their transcript.
- **Tasks.** One click creates a git worktree + branch in each repo. "Finish task" removes the worktrees and keeps the branches.
- **Syntax highlighting.** highlight.js (only the languages registered in `highlight.ts`) for markdown code blocks and diffs; diffs are
  highlighted per side as whole blocks and split back into lines, so multi-line comments and strings stay coloured.
- **Tab status.** Title and favicon show Working / Needs you / Done / Error / Disconnected (`tab-status.ts`).
- **Appearance.** Regular UI font with monospace for code (`.mono` class), or monospace everywhere; one-column or side-by-side diffs.
- **Workspace and chip colours.** Named colours (`colors.ts`), one per workspace/task (stripe + "Typing into" tag; tasks get
  an unused one automatically) and per repo chip (Auto falls back to theme colours).
- **Motion.** A few short animations (`styles.css`, "Motion"): entries slide in (not when replaying History), cards open/close with
  `animate.enter` / `animate.leave`, approval/question cards glow twice, ✻ spinner while working, theme/font crossfade via View Transitions.
  With reduced motion, animations are cut to 0.01 ms rather than removed, so `animationend` still fires and closing cards still get removed.
- **Themes.** Four Nightcord at 25:00 presets (`themes.ts`), applied as CSS variables. Every colour is contrast-checked:
  text ≈13:1, muted text and syntax ≥4.5:1, comments ≥4:1, main syntax hues ≥ΔE 20 apart.

## Setup and run

Requirements: Node 22.22.3+ (or 24.15+), git, and an Anthropic API key in `ANTHROPIC_API_KEY` (see [Install](#install)).

```powershell
cd D:\RinAgent
.\start.ps1        # installs/rebuilds when needed, then serves http://localhost:4317
```

`start.ps1` reinstalls packages when a `package.json` is newer than its `node_modules`, and rebuilds the UI when anything in
`web/src` is newer than the last build.

For development, with live reload of both server and UI:

```powershell
.\start.ps1 -Dev   # installs if needed, then server (tsx watch) + Angular dev server on http://localhost:4200
```

UI edits reload the page as you save. Server edits restart the server, which ends Claude's current turn (the
conversation can be resumed from History). The dev server forwards `/api` and `/ws` to the server's port through
`web/proxy.conf.cjs`, which reads `RINAGENT_PORT` (set by `start.ps1 -Dev` from `workspaces.json`, default 4317).
Without PowerShell: `npm install; npm run setup` once, then `npm run dev`.

The server binds to `127.0.0.1` only, because it can list folders and run Claude with file access.
Set `RINAGENT_HOST` / `RINAGENT_CONFIG` to override the bind address or config path.

## Desktop app (Electron)

`desktop/` wraps RinAgent as a Windows app. The Electron main process calls `startServer()` (from `server/src/app.ts`)
on a free local port and opens a window on it, so no PowerShell window, `start.ps1` or fixed port is needed.

```powershell
cd D:\RinAgent\desktop
npm install              # first time (downloads Electron)
npm start                # try it without installing
npm run dist             # build the installer: desktop\release\RinAgent-Setup-1.0.0.exe
```

Build the installer on Windows. Building it on Linux needs Wine.

How it fits together:

- `scripts/prepare.mjs` builds the server and UI and copies them into `desktop/app/` (`server/`, `web/`, `docs/`).
  It also checks that `desktop/package.json` dependencies match `server/package.json`, because the packaged app uses desktop's `node_modules`.
- **Claude Code program:** the Agent SDK runs Claude Code from a platform package (`@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe`).
  Programs can't start from inside `app.asar`, so it's listed in `asarUnpack`, and `main.ts` passes its unpacked path as `claudeExecutable`.
- **Settings** live in `%APPDATA%\RinAgent\` (`workspaces.json`, `window-state.json`). On first run the app offers to import an existing `workspaces.json`.
- **Desktop extras:** Windows folder dialog for **Browse…**, notifications when Claude finishes or needs you while you're in another window,
  taskbar status (coloured dot, progress bar while working, flashing on "Needs you"), remembered window position, and one instance at a time.
- **Security:** the page runs with `contextIsolation` and `sandbox`, has no Node access, and only gets the 3 functions in `preload.cjs`.
  Other sites open in your normal browser.
- **Size:** about 240 MB installer and 770 MB installed, mostly Claude Code (420 MB) and Electron.
- **Unsigned:** Windows SmartScreen shows "unknown publisher" the first time. Click **More info → Run anyway**, or sign it with a code-signing certificate.
- **electron-builder warnings:** the `overrides` in `desktop/package.json` pin fixed versions of `tar` and `minimatch` (used only by the packager).

## `workspaces.json`

Normally edited from the app. It holds folder paths on your computer, so it's **git-ignored**; without it RinAgent starts
with no workspaces and asks you to set one up. [`workspaces.example.json`](workspaces.example.json) shows the format:

```json
{
  "port": 4317,
  "workspaces": [
    {
      "id": "my-app",
      "name": "My App (Web + API)",
      "roots": [
        { "alias": "fe", "label": "Frontend", "path": "C:\\src\\my-app-web" },
        { "alias": "be", "label": "Backend",  "path": "C:\\src\\my-app-api" }
      ],
      "primary": "fe",
      "permissionMode": "default"
    }
  ]
}
```

- `permissionMode`: `default` (ask for edits and commands), `acceptEdits` (auto-approve edits), `plan` (read-only) or `auto`.
- Optional `color` (stripe and tab colour: `red`, `orange`, `yellow`, `green`, `blue`, `purple`, `brown`, `grey`) and
  `theme` (`kanade`, `mafuyu`, `ena`, `mizuki`; unset = the theme menu's choice).
- Task workspaces also have `"task": { "name", "branch", "parentId" }`, and their root paths point at worktrees
  (`<repo>.worktrees/<task-slug>` next to each repo).

## Layout

```
start.ps1                       install/build-if-needed + start
desktop/                        Electron app: src/main.ts, preload.cjs, scripts/prepare.mjs, build/icon.png
workspaces.json                 workspaces → folders (yours; git-ignored)
workspaces.example.json         sample of the above
LICENSE                         MIT, © @heyakariin
THIRD_PARTY_NOTICES.md          licences of included third-party material (Lucide icons)
docs/GUIDE.md                   user guide (also served at /api/guide for the Help panel)
server/src/
  app.ts                        startServer(): Express REST + WebSocket (/ws), binds 127.0.0.1
  index.ts                      `npm start` entry: startServer() on the configured port
  agent.ts                      one Claude session: query(), streaming, permissions, resume/history, session list
  diffs.ts                      edit-diff hooks (before/after snapshots) and the Changes view (git diff)
  commits.ts                    commit history, one commit's diff, committing chosen files, Draft with Claude, ✻ marks
  codemap.ts                    code map: finding/installing graphify, building and merging maps, what Claude is told
  apilinks.ts                   links Angular HTTP calls to the C# endpoints that serve them
  tasks.ts                      task worktrees: create (with rollback) / remove
  git.ts                        branch + dirty status, .git/HEAD watcher
  snapshots.ts                  per-turn git-tree snapshots for Undo / Redo
  editors.ts                    finds and starts Visual Studio / WebStorm
  fileIndex.ts                  git ls-files across roots, fuzzy search, @-mention expansion
  folders.ts                    folder browser (drives on Windows)
  config.ts                     workspaces.json load/save/validate
web/src/app/
  app.component.ts              header and workspace tabs, branch bar, transcript, permission cards
  agent.service.ts              open tabs, the active tab's state for the page, REST calls
  session.ts                    one open workspace: its WebSocket, conversation and status
  clashes.ts                    open workspaces that share a repo folder
  commits.component.ts          Changes panel: Commits view (history, one commit's diff)
  mention-input.component.ts    prompt box with @ autocomplete
  diff-view.component.ts        unified diff renderer with line numbers
  markdown.pipe.ts              marked → HTML (sanitized by Angular), code highlighting, in-page anchor links
  editor.ts                     "Open in editor" links (vscode://file/…), first changed line of a diff
  images.ts                     pasted/dropped pictures: scale down, base64
  opener.service.ts             "Open" buttons: ask which editor, remember per repo, launch
  nightcord.ts                  greetings, 25:00, reactions, notification titles, member reviews, motifs
  working.ts                    rotating "Working…" phrases
  highlight.ts                  highlight.js setup, language from file extension, line splitting for diffs
  proposed-patch.ts             diff for approval cards (Edit / MultiEdit / Write)
  themes.ts, theme.service.ts   the four theme palettes, font and diff-layout settings, applying/remembering them
  colors.ts                     named workspace/chip colours, chip colour fallback
  theme-picker.component.ts     theme menu in the header
  tab-status.ts                 window title, favicon, taskbar status and per-tab notifications
  panels.component.ts           Changes (with the commit box) / History / Help drawers
  codemap.component.ts          Code map panel; codemap.service.ts keeps maps and builds in progress
  map-view.component.ts         "Draw around it": the map around a name, drawn in the theme
  workspace-editor.component.ts create/edit workspace, finish task
  folder-picker.component.ts    folder browser dialog
  task-dialog.component.ts      new task dialog
```

## Versioning

When you add or change API routes or WebSocket messages, bump `API_VERSION` in **both** `server/src/version.ts`
and `web/src/app/version.ts`. The page checks `/api/info` at load and shows a red warning if the server is older,
which usually means an old RinAgent is still running. `start.ps1` also detects a RinAgent already on the port and offers to stop it.

## WebSocket protocol (browser ↔ server)

Browser → server: `open {workspaceId}`, `prompt {text}`, `permission {id, allow}`, `interrupt`, `new`, `resume {sessionId}`.

Server → browser: `status`, `session`, `busy`, `user`, `text`, `text_start` / `text_delta` / `text_end` (streaming),
`tool`, `tool_result`, `file_diff`, `permission`, `history`, `done`, `error`.

## Ideas for later

- Delete sessions from the History panel (`deleteSession`); renaming is done from the conversation strip (`renameSession`).
- Show token/cost totals per task.
