> *Engineered through **precision AI orchestration** and **frontier models**, under strict **Human Architectural Direction**.*

# Pi Sidekick

Pi Sidekick is a lightweight VS Code sidebar for the [pi](https://pi.dev) and Pi-Bolt coding agents. It keeps your sessions, delegated worker transcripts, installed packages, and configuration files one click away while letting the agent itself run in a normal VS Code terminal.

## Why It Matters

Jumping between terminal tabs, hunting for past session transcripts, or wondering which extensions are active breaks focus. Pi Sidekick stays deliberately thin: it never wraps or replaces the terminal, never launches background processes on its own, and gives you a calm, read-only window into your folder's sessions and packages.

## What It Gives You

- **Sessions tree**: lists every recorded session for your open workspace folders newest first, nests linked child and worker sessions under their parent, opens read-only transcript previews without launching terminals, and lets you start plain, Lead, or Pi-Bolt Relay sessions with one click.
- **Pi Extensions manager**: shows installed packages by scope, applies Pi-Bolt package overlays automatically when running under Pi-Bolt, and lets you install, update, or remove packages right from the sidebar.
- **Pi Config browser**: lists your Pi configuration directory folders-first so you can open settings and prompts in the editor without decoding or exposing secret files.
- **Safe session lifecycle**: tracks which session each terminal currently has open (even across resumes, forks, and window reloads), prevents duplicate terminals or accidental deletion of active sessions, and checks for Pi or Pi-Bolt runtime updates automatically.

## Explore the Documentation

- [Pi Sidekick documentation](wiki/index.md) maps the full guide from installation to development and packaging.
- [Getting started](wiki/01-getting-started.md) covers requirements, runtime discovery, and opening your first session.
- [Guides and workflows](wiki/02-guides-and-workflows.md) explains the three sidebar views, Relay and Lead sessions, settings, tab titles, and keyboard shortcuts.
- [Architecture and internals](wiki/03-architecture-and-internals.md) details the read-only session bridge, terminal adoption, and update checking.
- [Mastery and extension](wiki/04-mastery-and-extension.md) covers local development, testing, and VSIX packaging.

## Support the Tools That Make This Possible

Support the upstream open-source ecosystem via [thanks.dev](https://thanks.dev). See [CHANGELOG.md](CHANGELOG.md) for release history and [LICENSE](LICENSE) for license terms.
