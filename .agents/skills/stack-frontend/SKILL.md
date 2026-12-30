---
name: stack-frontend
description: 'Frontend conventions for typescript, vscode-extension.'
managed-by: agy-harness
stack-fingerprint: 'sha256:ead7e58004525c85e588ce1ad65077a62ce7d544de1a2fdaac7ab0dbef305860'
evaluated-at: '2026-12-30T02:35:33.474Z'
---

# stack-frontend (typescript, vscode-extension)

- Keep UI state minimal and follow existing component/DOM patterns.
- Guard CJK IME composition events on text inputs.

## 参考サンプルファイル
- `src/acp/acpClient.ts`
- `src/acp/cliResolver.ts`
- `src/acp/pathInputHelper.ts`
- `src/acp/processTree.ts`
- `src/acp/uriHelper.ts`
