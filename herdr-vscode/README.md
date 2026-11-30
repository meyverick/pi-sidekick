> *Architected and directed by Human Intelligence, **implemented by AI**.*

# Herdr for VS Code

One Herdr session per workspace folder, opened as a terminal tab, with your
agents browsed from the Herdr sidebar. Each folder gets its own isolated
herdr server, so external Herdr windows never disturb the editor and the
editor never disturbs them.

## Use it

Click the Herdr icon in the activity bar (or run **Herdr: Open Herdr**).
The first click starts a herdr server just for the open folder and opens it
as a terminal tab with all of herdr's own chrome hidden, giving panes the
full width. Click again any time to jump back to that tab.

The Herdr sidebar shows the session's workspaces, tabs, and agents with
their live status (working, blocked, done, idle). Click an agent or a tab
to focus it in the terminal. The tree refreshes on its own every few
seconds and whenever the window regains focus; use the refresh button to
update it immediately.

With several folders open in one window, the session belongs to the first
folder. With no folder open, the extension says so instead of launching.

## Requirements

The `herdr` executable, version 0.9.5 or newer, on `PATH` (or set
`herdr.executablePath`). The extension reports a clear error when herdr is
missing or too old instead of opening a broken terminal.
