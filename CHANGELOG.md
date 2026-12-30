# Changelog

All notable changes to **Antigravity CLI Chat Bridge** (`agy-cli-chat-bridge`) will be documented in this file.

## [0.1.1] - 2026-12-30 (Initial Beta Release)

### Added
- Two dedicated tabs: **Chat** (single-CLI session) and **Team AI** (Orchestrator Harness) operating on the same working tree.
- Inline CJK/Japanese IME composition guard to prevent premature submission on Enter confirmation.
- Per-prompt file checkpoints with **Restore** and **Redo**.
- FIFO queued prompts with inline editing, deletion, and pause/resume on error or cancellation.
- Prompt history navigation (`Up` / `Down`) safe with IME composition, autocomplete, and text selection.
- Approval modes (`default` / `accept-edits` / `auto` / `plan`) with single permission card UI and configurable rules (`allowWorkspaceFiles`, `allowOutsideWorkspaceFiles`, `dbAccessMode`, `doFirstAskLess`).
- Chat and Team AI conflict protection via exclusive file leases and `PreToolUse` hook guards.
- Quota and context usage monitoring rings (`agy usage`) and `/usage` detail popover.
- Workspace skill management for `.agents/skills` and `.agents/skills.json` inside Settings.
- Dynamic UI localization supporting English (`en`), Vietnamese (`vi`), and Japanese (`ja`).
- Image and file attachments, `@file` mentions, and Explorer/editor context menu actions.
