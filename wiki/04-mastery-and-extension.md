---
okf_version: "0.2"
type: WikiPage
title: Mastery and Extension
tier: master
generated: { by: "agentic/0.8.1", at: "2026-12-26T00:00:00Z" }
status: active
---

# Mastery and Extension

## Local Development

```bash
npm ci
npm run typecheck
npm run compile
npm test
```

Press `F5` in VS Code to launch an Extension Development Host. On POSIX hosts, run the full gate via `./scripts/check.sh --quick` or from the workshop root via:

```bash
cargo +nightly -Zscript scripts/check.rs --package pi-sidekick --quick
```

## Packaging a VSIX

```bash
npx @vscode/vsce package
```

The packaged `.vsix` ships only compiled output (`dist/`), `package.json`, `bridge/`, `README.md`, `CHANGELOG.md`, `LICENSE`, and the icon — with zero runtime dependencies.
