---
name: stack-ui-ux
description: 'UI/UX styling and accessibility conventions for typescript, vscode-extension.'
managed-by: agy-harness
stack-fingerprint: 'sha256:573d6c251b3287af41d117ec4b0075dcb15c211782268407eb51b19a9633386a'
evaluated-at: '2027-01-01T15:17:59.477Z'
---

# stack-ui-ux (typescript, vscode-extension)

- Reuse existing CSS variables/theme tokens and support dark/light contrast.
- Keep status indicators, escalation cards, and Stop All clearly visible.
- Avoid stereotypical AI UI traits: no gratuitous purple/neon gradients, glowing shadows, glassmorphism blur cards, or colored border-left accent stripes.
- Use crisp, restrained radii (2px-6px), subtle hairline borders, compact spacing, and avoid box-inside-box nesting.
- Never use em-dashes ('—'/'―') or en-dashes ('–') in UI copy; keep text concise and natural.
- Before finishing, scan edited files and replace all long-hyphens ('—', '―', '–') with natural punctuation (',', ':', '-', or '·').

## Reference Sample Files
- `src/acp/acpClient.ts`
- `src/acp/cliResolver.ts`
- `src/acp/pathInputHelper.ts`
- `src/acp/processTree.ts`
- `src/acp/uriHelper.ts`
