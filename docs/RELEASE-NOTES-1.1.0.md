# RinAgent 1.1.0

## What's new

**Several workspaces at once**
- Open workspaces in tabs, each with its own theme. Each tab shows whether Claude is working, waiting for you, or done.
- RinAgent warns you when two tabs share a repo.

**Git helper**
- Commit from the Changes panel, with a message Claude can draft for you.
- A Commits view shows the history, one repo at a time.
- The Changes panel is much faster on big repos.

**Code map (optional)**
- Map your repos with graphify, including links from frontend calls to backend endpoints (Minimal APIs and CQRS handlers).
- Views around a name, the whole map, call flow and the folder tree, drawn in your theme.
- Leave folders out, stop a mapping run, and hover anywhere for tips.
- Impact check: see what else uses the code you changed, including before Claude commits.

**Working with Claude**
- Queue messages while Claude works.
- Drafts are kept per tab.
- Desktop and browser notifications when Claude finishes or needs you.
- Ctrl+K command box and Ctrl+F search in the conversation.
- A Settings page.
- A reconnect bar if the connection drops.
- A conversation strip with the session name (rename it there), cost so far and message count.

**Characters and voices**
- Make your own characters: Claude writes the theme and voice, and they sit beside the Nightcord members. You can add, edit and delete them.
- Voice strength: Light, Normal or Strong.
- The theme menu is more compact.

**Speed and polish**
- Long conversations open faster: you see the latest part first, with a loading card.
- Loading states with real counters across the app.
- One consistent icon set; the image button is easier to spot.
- A performance report that compares Claude's time with RinAgent's own (timings and counts only).

## Fixes
- Creating a character, drafting a commit message and the performance check now use the same sign-in as conversations, so they no longer fail with an authentication error. If the fixed model they ask for isn't available, they retry with your usual model.
- The character editor accepts typing again.
- The theme menu wraps long hints and import errors.

## Upgrading
Run `RinAgent-Setup-1.1.0.exe` over your current install. Your workspaces, settings and characters are kept in `%APPDATA%\RinAgent\`.

The code map is optional: install graphify from inside RinAgent if you want it.
