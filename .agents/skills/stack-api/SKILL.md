---
name: stack-api
description: 'API and IPC message contract conventions for typescript, vscode-extension.'
managed-by: agy-harness
stack-fingerprint: 'sha256:ead7e58004525c85e588ce1ad65077a62ce7d544de1a2fdaac7ab0dbef305860'
evaluated-at: '2026-12-30T02:35:33.474Z'
---

# stack-api (typescript, vscode-extension)

- Validate inputs strictly and keep shared request/response types in one module.
- Preserve backward compatibility when evolving message/API contracts.

## 参考サンプルファイル
- `src/acp/acpClient.ts`
- `src/acp/cliResolver.ts`
- `src/acp/pathInputHelper.ts`
- `src/acp/processTree.ts`
- `src/acp/uriHelper.ts`
