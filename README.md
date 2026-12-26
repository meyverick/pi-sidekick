> *Architected and directed by Human Intelligence, **implemented by AI**.*

# Pi for VS Code

A thin sidebar for the [pi](https://pi.dev) and Pi-Bolt coding agents. It lists
the sessions of the open folder and the packages installed on this machine, and
does nothing else: the agent itself runs in a normal VS Code terminal.

## Requirements

- VS Code 1.85 or newer.
- `pi-bolt` or `pi` installed and reachable. By default the extension prefers
  `pi-bolt` (checking `PATH`, standard Pi-Bolt installer directories, and the
  login shell) and falls back to `pi`. To pin one strictly, set
  `pi.executablePath` in VS Code or `sidekick.executable` in
  `~/.pi/agent/settings.json`.

## Views

The Pi icon in the activity bar holds three views.

**Sessions** lists the pi sessions recorded for the open folder, newest first,
labelled with the session's name or, when it has none, an excerpt of its first
message. Sessions linked through `parentSession` nest under their parent,
newest first; a child whose parent is not listed stays at the top with an
orphan badge. No live spawned or despawned status is shown: rows show only
last-activity time. Clicking a parent session opens it in an editor tab,
next to your files, or focuses its tab when that session is already open in
this window. Clicking a linked child opens a read-only viewer instead, so no
terminal launches; the context menu offers the viewer for any session. The
viewer renders the bounded tail of the transcript (512 KiB) with a truncation
notice and skips malformed lines. The `+` button opens a new session. When
`@meyverick/pi-team` is installed, a **New Lead Session** button starts a
`--lead` session and right-clicking a session row offers **Start as Lead**.
When `@meyverick/pi-bolt-relay` is installed, a **New Relay Session** button
starts a `--relay` session and right-clicking a session row offers **Start as
Relay**. A session file keeps a single terminal: if it is already running in
another mode (`plain`, `lead`, or `relay`), its tab is focused and a message
explains that it must be closed before restarting. With several folders open,
the view lists sessions from each and the new-session button asks which folder
to use. A session that delegated background work expands to show its child
runs: the current turn's runs directly, older turns grouped in an "Earlier
turns" folder that holds one folder per prompt, newest first. Each run shows
the agent, its state, the current tool and elapsed time, and still-updating
runs keep the view fresh while it is visible. Clicking a run opens its recorded
output read-only. Only small status files are read, never full transcripts.
Branched sessions merge their prompts by time, so turn grouping there is
approximate. Verified against `pi-subagents` 0.90.0. Foreground children run
inside the parent session and leave no run behind, so they are not listed.

**Pi Extensions** lists installed packages grouped by scope. Under `pi-bolt`,
the extension applies `piBolt.packages` on top of `packages` (including
additions, version replacements, and `-<source>` exclusions); under stock `pi`,
`piBolt.packages` is ignored. Right-click a package to update or uninstall it;
the extension runs `<cli> update` and `<cli> remove` and then tells open
sessions to reload. Pasting either `pi install …` or `pi-bolt install …` into
the install box normalizes to the package source. Entries under `extensions` in
settings (builtin toggles, local resource paths) are listed but not actionable.

**Pi Config** lists pi's configuration folder (`~/.pi/agent`, or wherever
`PI_CODING_AGENT_DIR` points), folders first. Clicking a file opens it in the
editor. The view reads names only — it never decodes `auth.json` or anything
under `secrets/`.

Right-click a session to rename it, open the read-only viewer, or delete it.
Delete collects every descendant through `parentSession`, asks once naming the
session count, then moves the files deepest-first to the platform trash
(Recycle Bin, Trash, or XDG trash). It is refused while that session or any
descendant is running in a tab.

## Settings

| Setting | Location | Default | Meaning |
| --- | --- | --- | --- |
| `pi.executablePath` | VS Code settings | `""` | Highest-precedence **strict** override (command name or path). Never falls back if missing. |
| `sidekick.executable` | `~/.pi/agent/settings.json` | unset | Shared **strict** override (command name or `~`-expanded path, e.g. `"pi-bolt"` or `"pi"`). Never falls back if missing. |

When both are unset, discovery prefers `pi-bolt` (`PATH` -> standard Pi-Bolt
installer folders such as `~/.local/bin/pi-bolt` or
`%USERPROFILE%\.pi-bolt\pi-bolt-win32-x64\pi-bolt.exe`) before `pi` (`PATH`),
falling back to a single login-shell probe. Resolution is cached per window and
invalidated automatically when `pi.executablePath` or global `settings.json`
changes.

## Session lifetime

Each session terminal loads a small bundled extension
(`bridge/pi-session-bridge.js`, declaring read-only messages so Pi-Bolt's
request byte cache stays enabled) that reports which session it currently has
open. That report is what the sidebar uses to decide whether a session is in
use: after `/resume`, `/new`, `/fork`, or `/clone` inside a tab, the guard
follows the terminal rather than the session it started with. If the report is
unavailable — pi started with extensions disabled, for example — the extension
falls back to the session it launched with.

Closing a tab ends that session's process: VS Code disposes the terminal and
closes its pty, which terminates the process tree started inside it. The
conversation is already on disk, so the session stays in the list and one click
resumes it; at most the reply that was in flight is lost.

Closing the window or quitting the editor ends every session the same way. With
VS Code's default `terminal.integrated.persistentSessionReviveProcess`, the
buffers are restored and the processes recreated — running `--session <file>`
again — when the workspace is reopened. After a plain window reload the
processes usually survive and reconnect, and the extension re-adopts `pi`,
`pi-bolt`, and `pi-bin` terminals automatically.

The extension itself never leaves a process behind: the only children it spawns
are short-lived CLI commands (`--version`, `install`, `update`, `remove`),
which run to completion.

Updating the CLI is refused while a session tab started here is still running,
since replacing an installed binary under a live process can break it. Close
those tabs (or quit inside them) and try again. For package-managed Pi-Bolt
installs (Homebrew, npm, Scoop, mise), `pi-bolt update` prints the package
manager's own update command.

Update checks run automatically when the Sessions or Pi Extensions view is
already visible at activation or whenever either view is opened after the
30-minute freshness window (or after a 60-second cooldown following a failed
check). Under `pi-bolt`, CLI updates compare against Pi-Bolt's GitHub Releases
(with npm `pi-bolt` fallback); under stock `pi`, updates compare against
`@earendil-works/pi-coding-agent` on npm. Transient network or probe failures
preserve previously confirmed update badges rather than clearing them. The
refresh button in either view header re-checks immediately; a press made while
a check is running re-checks once more as soon as that check finishes.

## Tab titles

A stock pi session is a Node script, so VS Code's default tab template
(`${process}`) labels the tab `node`. The extension therefore ships a default
for `terminal.integrated.tabs.title` of `${sequence}`, which shows the title
the process reports. pi / pi-bolt reports `π - <session name> - <folder>` and
re-reports it when the session is renamed, so renaming inside a session updates
its tab.

That default applies to every terminal in the window, not only pi's. To restore
the previous behaviour, set it back in your settings:

```json
{
  "terminal.integrated.tabs.title": "${process}"
}
```

## Keyboard shortcuts

VS Code handles some chords before the terminal sees them, which includes pi's
model cycling. To forward them, add these to your settings:

```json
{
  "terminal.integrated.commandsToSkipShell": [
    "-workbench.action.quickOpen",
    "-workbench.action.showCommands"
  ]
}
```

This affects every terminal in the window. Images do not render in the
integrated terminal, and a fullscreen pi (`tuiMode: fullscreen`) uses the
alternate screen, which costs scrollback; `tuiMode: regular` keeps history.

## Development

```bash
npm install
npm run compile
npm test
```

Press `F5` in VS Code to launch an Extension Development Host. The lanes run
with `./scripts/check.sh --quick`.

## Packaging

```bash
npx @vscode/vsce package
```

The package contains compiled output, the manifest, the bridge, and the icon.
It has no runtime dependencies, so an updated `pi` or `pi-bolt` never requires
a new build.
