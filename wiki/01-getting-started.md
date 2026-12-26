---
okf_version: "0.2"
type: WikiPage
title: Getting Started
tier: beginner
generated: { by: "agentic/0.8.1", at: "2026-12-26T00:00:00Z" }
status: active
---

# Getting Started

## Requirements

- **VS Code** `1.85` or newer.
- **`pi-bolt`** or **`pi`** installed and reachable.

## Runtime Discovery

When neither override setting is configured, Pi Sidekick automatically prefers `pi-bolt` over stock `pi`:

1. `pi-bolt` on `PATH`
2. Standard Pi-Bolt installer directories (for example `~/.local/bin/pi-bolt`, `%USERPROFILE%\.pi-bolt\pi-bolt-win32-x64\pi-bolt.exe`, or `%USERPROFILE%\.pi-bolt\pi-bolt-win32-x64-jit\pi-bolt.exe`)
3. `pi` on `PATH`
4. A single login-shell fallback probe

To pin a specific runtime strictly (with zero fallback if missing), set either:

- `pi.executablePath` in VS Code settings (highest precedence), or
- `sidekick.executable` in `~/.pi/agent/settings.json` (command name or `~`-expanded path, e.g. `"pi-bolt"` or `"pi"`).

Resolution is cached per window and invalidated automatically whenever `pi.executablePath` or global `settings.json` changes.
