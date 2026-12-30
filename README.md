<div align="center">

<img src="media/extension-icon.png" alt="Antigravity CLI Chat Bridge" width="96" height="96" />

# Antigravity CLI Chat Bridge

**VS Code chat bridge and autonomous Team AI orchestrator for Antigravity CLI (`agy acp --stdio`).**

![Version](https://img.shields.io/badge/version-0.1.1%20Beta-0e639c?style=flat-square)
![VS Code](https://img.shields.io/badge/VS%20Code-%3E%3D%201.90.0-2c2c32?style=flat-square)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D%2020-2c2c32?style=flat-square)
![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-3f3f46?style=flat-square)

</div>

> **Beta Release Notice:** Version `0.1.1` is the initial **Beta** release for real-world workflow testing. Defaults and ergonomics may continue to be refined based on feedback.

![Antigravity CLI Chat Bridge Workspace](media/preview-workspace.jpg)

## Core Highlights

| Area | Capabilities |
| :--- | :--- |
| **Chat Workspace** | Two dedicated tabs (**Chat** & **Team AI**) in the Secondary Sidebar, inline CJK/Japanese IME guard without floating composition windows, FIFO queued prompts (edit inline, delete, pause/resume on error or cancellation), and `Up`/`Down` prompt history safe with IME, autocomplete, and text selection. |
| **Safety & Governance** | Per-prompt file checkpoints (**Restore** & **Redo**), approval modes (`default` / `accept-edits` / `auto` / `plan`) with a single permission card above the composer, configurable rules (`allowWorkspaceFiles`, `allowOutsideWorkspaceFiles`, `dbAccessMode`, `doFirstAskLess`), enforced via prompts, `~/.gemini/GEMINI.md`, and `PreToolUse` hook guards. |
| **Team AI Orchestrator** | Coordinated multi-agent execution on the same working tree with exclusive file leases, `PreToolUse` hook guards, Pre-image rollback, safety caps, Resource Governor, and automatic Chat/Team AI conflict protection. |
| **Productivity & Localization** | Image and file attachments, `@file` mentions, Explorer/Editor context actions, compact context and daily quota rings (`agy usage`) with `/usage` popover, `.agents/skills` manager in Settings, and dynamic UI localization in **English** (default), **Tiếng Việt**, and **日本語**. |

## Team AI Architecture

![Team AI Orchestrator Workflow](media/team-ai-workflow.jpg)

**Team AI** executes structured development workflows on a single working tree without colliding with your active **Chat** session:

1. **Exclusive File Leases:** Parallel workers receive disjoint file ownership (`ownedPaths`). Edits outside assigned scope are blocked automatically.
2. **`PreToolUse` Hook Guard:** Enforces active workspace, outside-workspace, and database (`readonly` / `readwrite`) policies before tools execute.
3. **Pre-image Rollback:** Snapshots touched files prior to changes so failed or stopped runs can revert cleanly.
4. **Resource Governor:** Dynamically adjusts parallel worker count based on available RAM, C: drive free space, and remaining quota.

## Prerequisites

- **VS Code:** `>= 1.90.0`
- **Node.js:** `>= 20` (for building from source and running tests)
- **Antigravity CLI (`agy`):** installed locally and authenticated

## Installation (Beta VSIX)

```powershell
code --install-extension "agy-cli-chat-bridge-0.1.1.vsix"
```

## Quick Start

1. Open **Antigravity CLI Chat Bridge** from the Secondary Sidebar.
2. Use the **Chat** tab for direct single-CLI conversations. Each prompt saves a checkpoint automatically for **Restore** and **Redo**.
3. Switch to the **Team AI** tab to delegate multi-step tasks across coordinated agents with file lease protection and **Stop All**.
4. Open **Settings** (gear icon) to configure UI/reply language, permission rules (`doFirstAskLess`, workspace/outside access, DB `readonly`/`readwrite`), shared rules, and `.agents/skills`.
5. Open **User Manual** (`?`) inside the panel anytime for button references and safety details.

## Settings Reference

| Setting | Default | Description |
| :--- | :--- | :--- |
| `geminiCliChat.cliPath` | `""` | Optional custom path to the `agy` / `agy.exe` executable. |
| `geminiCliChat.defaultModel` | `""` | Optional default `modelId` applied to new sessions. |
| `geminiCliChat.defaultApprovalMode` | `"auto"` | Default approval mode (`default` / `accept-edits` / `auto` / `plan`). |
| `geminiCliChat.dangerouslySkipPermissions` | `false` | Pass `--dangerously-skip-permissions` to `agy acp` (hook guards remain enforced). |
| `geminiCliChat.maxParallelWorkers` | `3` | Maximum parallel Team AI workers (`1` to `6`; dynamically capped by Resource Governor). |
| `geminiCliChat.orchestratorWorkerModel` | `"gemini-helium-high"` | Default model ID for Team AI workers. |
| `geminiCliChat.orchestratorReviewerModel` | `"gemini-4-neon-medium"` | Default model ID for independent Team AI reviewer / acceptor. |
| `geminiCliChat.maxImageSizeMB` | `5` | Maximum image attachment size in MB (`1` to `20`). |
| `geminiCliChat.replyLanguage` | `"en"` | AI reply and UI language preset (`en` / `vi` / `ja` / `custom`). |
| `geminiCliChat.replyLanguageCustom` | `""` | Custom language/style instruction when `replyLanguage` is `"custom"`. |
| `geminiCliChat.allowWorkspaceFiles` | `true` | Allow creating, editing, and deleting files inside the workspace. |
| `geminiCliChat.allowOutsideWorkspaceFiles` | `false` | Allow file operations outside the workspace. |
| `geminiCliChat.dbAccessMode` | `"readonly"` | Database policy (`readonly` / `readwrite`). Non-mutating commands like `prisma generate` are allowed in `readonly`. |
| `geminiCliChat.doFirstAskLess` | `true` | Auto-pick the best-fitting project option and execute directly without asking A-or-B questions. |

## Building from Source

```powershell
npm install
npm run build:installer
```

Optional flags for `build:installer`:

- `npm run build:installer -- --skip-checks` (skip typecheck and tests for faster packaging)
- `npm run build:installer -- --install` (auto-install the packaged VSIX if `code` CLI is available)
- `npm run build:installer -- --out release` (write the `.vsix` file to a custom directory)

> **Note:** When `repository` is not yet set in `package.json`, `build:installer` passes `--allow-missing-repository` and `--no-rewrite-relative-links` automatically so relative images under `media/` pack cleanly for local use. Once you set your `repository` URL in `package.json`, `vsce` rewrites those image links to HTTPS for VS Code Marketplace and Open VSX automatically.

## Development & Testing

```powershell
npm run typecheck
npm test
npm run build
npm run watch
npm run build:installer
```

## Project Structure

```text
.
├── .agents/
│   ├── hooks.json
│   ├── scripts/agy-harness-guard.js
│   └── skills/
├── .vscode/
├── media/
│   ├── extension-icon.png
│   ├── gemini-icon.svg
│   ├── preview-workspace.jpg
│   └── team-ai-workflow.jpg
├── scripts/
│   └── build-installer.mjs
├── src/
│   ├── acp/
│   ├── extension/
│   ├── orchestrator/
│   ├── services/
│   └── shared/
├── tests/
├── webview/
├── CHANGELOG.md
├── esbuild.mjs
├── LICENSE
├── package.json
├── tsconfig.json
└── README.md
```

## License

**PolyForm Noncommercial License 1.0.0** (<https://polyformproject.org/licenses/noncommercial/1.0.0>). Free for personal, educational, research, and other non-commercial use only; commercial use and commercialization require written permission. See `LICENSE` in the repository/package for the full license text.
