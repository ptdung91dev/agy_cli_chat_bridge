---
name: stack-frontend
description: 'Frontend conventions for typescript, vscode-extension.'
managed-by: agy-harness
stack-fingerprint: 'sha256:573d6c251b3287af41d117ec4b0075dcb15c211782268407eb51b19a9633386a'
evaluated-at: '2027-01-01T15:17:59.477Z'
---

# stack-frontend (typescript, vscode-extension)

- Keep UI state minimal and follow existing component/DOM patterns.
- Guard CJK IME composition events on text inputs.
- Keep rendered labels concise and natural; never use em-dashes ('—'/'―') or decorative AI filler copy.
- Before finishing, scan edited files and replace all long-hyphens ('—', '―', '–') with natural punctuation (',', ':', '-', or '·').

## Reference Sample Files
- `src/acp/acpClient.ts`
- `src/acp/cliResolver.ts`
- `src/acp/pathInputHelper.ts`
- `src/acp/processTree.ts`
- `src/acp/uriHelper.ts`
