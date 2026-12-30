---
name: stack-ui-ux
description: 'UI/UX styling and accessibility conventions for typescript, vscode-extension.'
managed-by: agy-harness
stack-fingerprint: 'sha256:ead7e58004525c85e588ce1ad65077a62ce7d544de1a2fdaac7ab0dbef305860'
evaluated-at: '2026-12-30T02:35:33.474Z'
---

# stack-ui-ux (typescript, vscode-extension)

- Reuse existing CSS variables/theme tokens and support dark/light contrast.
- Keep status indicators, escalation cards, and Stop All clearly visible.
- Avoid stereotypical AI UI traits: no gratuitous purple/neon gradients, glowing shadows, glassmorphism blur cards, or colored border-left accent stripes.
- Use crisp, restrained radii (2px-6px), subtle hairline borders, compact spacing, and avoid box-inside-box nesting.
- Never use em-dashes ('—'/'―') or en-dashes ('–') in UI copy; keep text concise and natural.
- Before finishing, scan edited files and replace all long-hyphens ('—', '―', '–') with natural punctuation (',', ':', '-', or '·').

## 参考サンプルファイル
- `src/acp/acpClient.ts`
- `src/acp/cliResolver.ts`
- `src/acp/pathInputHelper.ts`
- `src/acp/processTree.ts`
- `src/acp/uriHelper.ts`
