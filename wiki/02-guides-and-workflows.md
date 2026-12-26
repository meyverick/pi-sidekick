---
okf_version: "0.2"
type: WikiPage
title: Guides and Workflows
tier: practitioner
generated: { by: "agentic/0.8.1", at: "2026-12-26T00:00:00Z" }
status: active
---

# Guides and Workflows

## Sidebar Views

The Pi icon in the VS Code activity bar provides three views:

### Sessions
- Lists recorded sessions for each open workspace folder, newest first.
- Nests sessions linked via `parentSession` underneath their parent; orphaned children remain at the top with an orphan badge.
- Clicking a parent session opens or focuses its VS Code terminal tab. Clicking a linked child opens a bounded (512 KiB tail) read-only transcript viewer without launching a terminal.
- Use `+` to open a plain session. When `@meyverick/pi-bolt-relay` is installed, **New Relay Session** and context-menu **Start as Relay** launch `--relay`. When `@meyverick/pi-team` is installed, **New Lead Session** and **Start as Lead** launch `--lead`.
- Each session file keeps a single live terminal: attempting to open an active session in a different mode focuses the existing tab and notifies you to close it first.
- Right-clicking a session lets you rename, view read-only, or trash-delete it (cascading deepest-first across descendants; refused while any session in the tree is active).

### Pi Extensions
- Lists installed packages grouped by scope.
- Under `pi-bolt`, applies `piBolt.packages` overlays (additions, version overrides, and `-<source>` exclusions) on top of `packages`; under stock `pi`, `piBolt.packages` is ignored.
- Pasting `pi install …` or `pi-bolt install …` into the install input normalizes cleanly to the package source.

### Pi Config
- Lists `~/.pi/agent` (or `PI_CODING_AGENT_DIR`) folders-first and opens files in the editor without decoding `auth.json` or `secrets/`.

## Settings

| Setting | Location | Default | Meaning |
|---|---|---|---|
| `pi.executablePath` | VS Code settings | `""` | Highest-precedence strict override (command name or path). |
| `sidekick.executable` | `~/.pi/agent/settings.json` | unset | Shared strict override (command name or `~`-expanded path). |

## Tab Titles & Keyboard Shortcuts

Pi Sidekick defaults `terminal.integrated.tabs.title` to `${sequence}` so terminals show the dynamic title reported by `pi` / `pi-bolt`. To restore VS Code's default:

```json
{
  "terminal.integrated.tabs.title": "${process}"
}
```

To forward model-cycling chords to the integrated terminal instead of VS Code:

```json
{
  "terminal.integrated.commandsToSkipShell": [
    "-workbench.action.quickOpen",
    "-workbench.action.showCommands"
  ]
}
```
