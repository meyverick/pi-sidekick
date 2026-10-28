# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Pi activity-bar container with a Sessions view and a Pi Extensions view.
- Sessions view lists the open folder's pi sessions by name, newest first, and
  opens them as editor-area terminals; the toolbar button starts a new session.
- Pi Extensions view lists installed packages by scope with Update and
  Uninstall context actions, followed by `/reload` in open sessions.

### Changed

- Reuse a session summary while its file's size and modification time are
  unchanged, and produce one listing at a time, so a Sessions refresh costs work
  proportional to what changed instead of to the whole corpus.
- Start version checking when a Sessions or Pi Extensions view is first shown
  instead of at activation, queue one more check when refresh is pressed during
  a check, and cap registry reads at six in flight.
- Read pi's settings once per Pi Extensions refresh instead of once per scope
  group.

## 0.1.0 - 2026-10-13

### Added
- Initial project structure.
