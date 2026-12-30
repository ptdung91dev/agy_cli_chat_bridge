import fs from "node:fs";
import path from "node:path";
import { parseSkillMarkdown } from "../services/skillManager.js";
import type { ProjectFingerprint, SkillHealthSignal } from "./types.js";

export const MANAGED_STACK_SKILLS = [
  "stack-frontend",
  "stack-backend",
  "stack-api",
  "stack-ui-ux",
  "stack-testing",
] as const;

const MANAGED_BY_VALUE = "agy-harness";

function getSkillPath(workspaceRoot: string, skillName: string): string {
  return path.join(workspaceRoot, ".agents", "skills", skillName, "SKILL.md");
}

function extractReferencedPaths(body: string): string[] {
  const matches = new Set<string>();
  const re = /`((?:src|app|pages|components|webview|tests|scripts|\.agents)[\\/][^`\s:#]+)`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const candidate = m[1].replace(/\\/g, "/").replace(/[.,;)]+$/, "");
    if (!candidate.includes("*") && !candidate.includes("<") && !candidate.includes("...")) {
      matches.add(candidate);
    }
  }
  return Array.from(matches);
}

/**
 * Inspect workspace `.agents/skills/stack-*` health using deterministic zero-token checks:
 * missing skills, stale `stack-fingerprint`, broken referenced file paths, and token budget (>20k approx).
 */
export function inspectSkillHealth(
  workspaceRoot: string,
  fingerprint: ProjectFingerprint,
  options: { repeatedFailures?: number; budgetBytes?: number } = {}
): SkillHealthSignal[] {
  const signals: SkillHealthSignal[] = [];
  const skillsRoot = path.join(workspaceRoot, ".agents", "skills");
  let totalBytes = 0;

  if (fs.existsSync(skillsRoot)) {
    for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const p = path.join(skillsRoot, entry.name, "SKILL.md");
      if (fs.existsSync(p)) {
        try {
          totalBytes += fs.statSync(p).size;
        } catch {
          // ignore
        }
      }
    }
  }

  // Rough conservative estimate: ~3.5 chars/token, reserve budget headroom under 20k total tokens (~60 KB)
  const budgetBytes = options.budgetBytes ?? 56_000;
  const overBudget = totalBytes > budgetBytes;

  for (const name of MANAGED_STACK_SKILLS) {
    const filePath = getSkillPath(workspaceRoot, name);
    if (!fs.existsSync(filePath)) {
      signals.push({
        skillName: name,
        status: "missing",
        reasons: ["Skill file has not been created yet."],
        brokenPaths: [],
      });
      continue;
    }

    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = parseSkillMarkdown(raw, name);
    const reasons: string[] = [];
    const brokenPaths: string[] = [];

    if (parsed.extras["stack-fingerprint"] && parsed.extras["stack-fingerprint"] !== fingerprint.stackFingerprintHash) {
      reasons.push("stackFingerprintHash changed (dependencies or configuration updated).");
    }

    for (const ref of extractReferencedPaths(parsed.body)) {
      if (!fs.existsSync(path.join(workspaceRoot, ref))) {
        brokenPaths.push(ref);
      }
    }
    if (brokenPaths.length > 0) {
      reasons.push(`Referenced sample file(s) not found: ${brokenPaths.join(", ")}`);
    }

    if ((options.repeatedFailures ?? 0) >= 2) {
      reasons.push(`Similar errors occurred ${options.repeatedFailures} times recently.`);
    }

    if (overBudget) {
      reasons.push(`Total skill size is over budget (${Math.round(totalBytes / 1024)} KB).`);
    }

    let status: SkillHealthSignal["status"] = "ok";
    if (brokenPaths.length > 0) {
      status = "broken_ref";
    } else if (reasons.length > 0 && overBudget && parsed.extras["stack-fingerprint"] === fingerprint.stackFingerprintHash) {
      status = "over_budget";
    } else if (reasons.length > 0) {
      status = "stale";
    }

    signals.push({ skillName: name, status, reasons, brokenPaths });
  }

  return signals;
}

/**
 * Safely apply an update to a harness-managed skill.
 * - Refuses to overwrite hand-authored skills (missing `managed-by: agy-harness`), writing `<name>.proposed.md` instead.
 * - Verifies all referenced workspace paths exist on disk.
 * - Saves a timestamped backup under `.agents/skills/.history/<name>/` for rollback.
 */
export function applyManagedSkillUpdate(
  workspaceRoot: string,
  skillName: string,
  content: string
): {
  action: "written" | "proposed" | "rejected";
  targetPath: string;
  backupPath?: string;
  reason?: string;
} {
  const skillDir = path.join(workspaceRoot, ".agents", "skills", skillName);
  const filePath = path.join(skillDir, "SKILL.md");
  const parsedIncoming = parseSkillMarkdown(content, skillName);

  // Verify referenced paths exist before accepting generated skill
  const brokenRefs = extractReferencedPaths(parsedIncoming.body).filter(
    (ref) => !fs.existsSync(path.join(workspaceRoot, ref))
  );
  if (brokenRefs.length > 0) {
    return {
      action: "rejected",
      targetPath: filePath,
      reason: `Referenced path(s) do not exist: ${brokenRefs.join(", ")}`,
    };
  }

  let backupPath: string | undefined;
  if (fs.existsSync(filePath)) {
    const existingRaw = fs.readFileSync(filePath, "utf8");
    const existingParsed = parseSkillMarkdown(existingRaw, skillName);
    if (existingParsed.extras["managed-by"] !== MANAGED_BY_VALUE) {
      // Never overwrite user-authored skills (REQ-09 / AC-09)
      const proposedPath = path.join(skillDir, `${skillName}.proposed.md`);
      fs.writeFileSync(proposedPath, content, "utf8");
      return {
        action: "proposed",
        targetPath: proposedPath,
        reason: "User-authored skill preserved; wrote proposed update file instead.",
      };
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const historyDir = path.join(workspaceRoot, ".agents", "skills", ".history", skillName);
    fs.mkdirSync(historyDir, { recursive: true });
    backupPath = path.join(historyDir, `${stamp}.md`);
    fs.writeFileSync(backupPath, existingRaw, "utf8");
  }

  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
  return {
    action: "written",
    targetPath: filePath,
    backupPath,
  };
}

/** Restore the latest backup for a managed skill from `.agents/skills/.history/<name>/`. */
export function rollbackManagedSkill(workspaceRoot: string, skillName: string): { restored: boolean; from?: string } {
  const historyDir = path.join(workspaceRoot, ".agents", "skills", ".history", skillName);
  if (!fs.existsSync(historyDir)) return { restored: false };
  const files = fs
    .readdirSync(historyDir)
    .filter((f) => f.endsWith(".md"))
    .sort();
  if (files.length === 0) return { restored: false };
  const latest = path.join(historyDir, files[files.length - 1]);
  const target = getSkillPath(workspaceRoot, skillName);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(latest, target);
  return { restored: true, from: latest };
}

/** Generate clean, grounded starter stack skills using zero-token project fingerprint. */
export function bootstrapDefaultStackSkills(
  workspaceRoot: string,
  fingerprint: ProjectFingerprint
): { written: string[]; proposed: string[]; skipped: string[] } {
  const stackLabel = fingerprint.detectedStacks.join(", ");
  const sampleLines =
    fingerprint.sampleFiles.length > 0
      ? fingerprint.sampleFiles.slice(0, 5).map((f) => `- \`${f}\``).join("\n")
      : "- (no sample files detected yet)";
  const testCmd = fingerprint.scripts.test ? "`npm test`" : "project test command";
  const typecheckCmd = fingerprint.scripts.typecheck ? "`npm run typecheck`" : "compiler typecheck";
  const buildCmd = fingerprint.scripts.build ? "`npm run build`" : "project build command";
  const now = new Date().toISOString();

  const makeDoc = (name: string, desc: string, rules: string): string =>
    [
      "---",
      `name: ${name}`,
      `description: '${desc.replace(/'/g, "''")}'`,
      `managed-by: ${MANAGED_BY_VALUE}`,
      `stack-fingerprint: '${fingerprint.stackFingerprintHash}'`,
      `evaluated-at: '${now}'`,
      "---",
      "",
      `# ${name} (${stackLabel})`,
      "",
      rules,
      "",
      "## Reference Sample Files",
      sampleLines,
      "",
    ].join("\n");

  const specs: Array<{ name: string; desc: string; rules: string }> = [
    {
      name: "stack-frontend",
      desc: `Frontend conventions for ${stackLabel}.`,
      rules: "- Keep UI state minimal and follow existing component/DOM patterns.\n- Guard CJK IME composition events on text inputs.\n- Keep rendered labels concise and natural; never use em-dashes ('—'/'―') or decorative AI filler copy.\n- Before finishing, scan edited files and replace all long-hyphens ('—', '―', '–') with natural punctuation (',', ':', '-', or '·').",
    },
    {
      name: "stack-backend",
      desc: `Backend service conventions for ${stackLabel}.`,
      rules: "- Isolate I/O and process spawning in dedicated service modules.\n- Handle errors explicitly with try/catch and resource cleanup.\n- Follow the active DB access policy: in read-only mode, non-mutating commands like `prisma generate/validate/format` and `SELECT` are allowed, while DB mutations and destructive SQL are blocked unless Allow Edit is enabled.",
    },
    {
      name: "stack-api",
      desc: `API and IPC message contract conventions for ${stackLabel}.`,
      rules: "- Validate inputs strictly and keep shared request/response types in one module.\n- Preserve backward compatibility when evolving message/API contracts.",
    },
    {
      name: "stack-ui-ux",
      desc: `UI/UX styling and accessibility conventions for ${stackLabel}.`,
      rules: "- Reuse existing CSS variables/theme tokens and support dark/light contrast.\n- Keep status indicators, escalation cards, and Stop All clearly visible.\n- Avoid stereotypical AI UI traits: no gratuitous purple/neon gradients, glowing shadows, glassmorphism blur cards, or colored border-left accent stripes.\n- Use crisp, restrained radii (2px-6px), subtle hairline borders, compact spacing, and avoid box-inside-box nesting.\n- Never use em-dashes ('—'/'―') or en-dashes ('–') in UI copy; keep text concise and natural.\n- Before finishing, scan edited files and replace all long-hyphens ('—', '―', '–') with natural punctuation (',', ':', '-', or '·').",
    },
    {
      name: "stack-testing",
      desc: `Testing and verification commands for ${stackLabel}.`,
      rules: `- Typecheck: ${typecheckCmd}\n- Tests: ${testCmd}\n- Build: ${buildCmd}\n- Always run real commands and cite exit codes.`,
    },
  ];

  const written: string[] = [];
  const proposed: string[] = [];
  const skipped: string[] = [];

  for (const s of specs) {
    const filePath = getSkillPath(workspaceRoot, s.name);
    if (fs.existsSync(filePath)) {
      const existing = parseSkillMarkdown(fs.readFileSync(filePath, "utf8"), s.name);
      if (
        existing.extras["managed-by"] === MANAGED_BY_VALUE &&
        existing.extras["stack-fingerprint"] === fingerprint.stackFingerprintHash
      ) {
        skipped.push(s.name);
        continue;
      }
    }
    const res = applyManagedSkillUpdate(workspaceRoot, s.name, makeDoc(s.name, s.desc, s.rules));
    if (res.action === "written") written.push(s.name);
    else if (res.action === "proposed") proposed.push(s.name);
    else skipped.push(s.name);
  }

  return { written, proposed, skipped };
}
