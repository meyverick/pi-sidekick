---
okf_version: "0.2"
type: WikiPage
title: Architecture and Internals
tier: advanced
generated: { by: "agentic/0.8.1", at: "2026-12-26T00:00:00Z" }
status: active
---

# Architecture and Internals

## Read-Only Session Bridge

Every terminal launched by Pi Sidekick loads `bridge/pi-session-bridge.js`, which declares `messagesReadOnly: true` (`"pi": { "messages": "read-only" }` in `bridge/package.json`) so Pi-Bolt's request byte cache stays active. The bridge reports the active session file after `/resume`, `/new`, `/fork`, or `/clone`, allowing the sidebar's duplicate-terminal and delete guards to follow the terminal rather than its initial launch argument.

## Session Lifetime & Window Reloads

- Closing a terminal tab disposes its PTY and terminates its process tree; the session file remains on disk and resumes on next click.
- After a window reload, Pi Sidekick automatically re-adopts live `pi`, `pi-bolt`, and `pi-bin` terminals.
- CLI updates are refused while any Sidekick-managed session terminal is open.

## Update Checks

- Triggered immediately when the Sessions or Pi Extensions view is visible at activation, or when opened after the 30-minute freshness TTL (60-second retry cooldown after failures).
- Under `pi-bolt`, latest versions resolve from Pi-Bolt's GitHub Releases (with npm `pi-bolt` fallback); under stock `pi`, from `@earendil-works/pi-coding-agent` on npm.
- Transient failures preserve previously confirmed update badges.
