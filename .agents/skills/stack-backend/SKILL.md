---
name: stack-backend
description: 'Backend service conventions for typescript, vscode-extension.'
managed-by: agy-harness
stack-fingerprint: 'sha256:573d6c251b3287af41d117ec4b0075dcb15c211782268407eb51b19a9633386a'
evaluated-at: '2027-01-01T15:17:59.477Z'
---

# stack-backend (typescript, vscode-extension)

- Isolate I/O and process spawning in dedicated service modules.
- Handle errors explicitly with try/catch and resource cleanup.
- Follow the active DB access policy: in read-only mode, non-mutating commands like `prisma generate/validate/format` and `SELECT` are allowed, while DB mutations and destructive SQL are blocked unless Allow Edit is enabled.

## Reference Sample Files
- `src/acp/acpClient.ts`
- `src/acp/cliResolver.ts`
- `src/acp/pathInputHelper.ts`
- `src/acp/processTree.ts`
- `src/acp/uriHelper.ts`
