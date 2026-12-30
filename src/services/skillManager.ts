import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeJsonAtomic } from "../orchestrator/hookManager.js";
import type {
  WorkspaceSkillDetail,
  WorkspaceSkillSource,
  WorkspaceSkillSummary,
} from "../shared/types.js";

export const SKILL_NAME_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export interface ParsedSkillDocument {
  name: string;
  description: string;
  body: string;
  extras: Record<string, string>;
  rawFrontmatterLines: string[];
  hadFrontmatter: boolean;
}

export function validateSkillName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) {
    return "Please enter a skill name.";
  }
  if (trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) {
    return "Skill name cannot contain path separators.";
  }
  if (!SKILL_NAME_REGEX.test(trimmed)) {
    return "Skill name must contain only lowercase letters, numbers, hyphens, and underscores (starting with a letter or number, max 64 chars).";
  }
  return null;
}

function getSkillsRootDir(workspaceRoot: string, source: WorkspaceSkillSource): string {
  const folder = source === "agents" ? ".agents" : ".gemini";
  return path.join(workspaceRoot, folder, "skills");
}

/** Antigravity CLI (`agy`) ワークスペーススキルマニフェスト (`.agents/skills.json`) */
export function getSkillsManifestPath(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".agents", "skills.json");
}

function assertInsideDirectory(parentDir: string, targetPath: string): void {
  const resolvedParent = path.resolve(parentDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedParent, resolvedTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Disallowed path: ${targetPath}`);
  }
}

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\([n"\\])/g, (_, ch: string) => (ch === "n" ? "\n" : ch));
  }
  return trimmed;
}

function formatYamlFieldLines(key: string, value: string): string[] {
  const normalized = value.replace(/\r\n/g, "\n").trim();
  if (normalized.includes("\n")) {
    const indented = normalized
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n");
    return [`${key}: |`, ...indented.split("\n")];
  }
  if (/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(normalized) && !["true", "false", "null"].includes(normalized.toLowerCase())) {
    return [`${key}: ${normalized}`];
  }
  const escaped = normalized.replace(/'/g, "''");
  return [`${key}: '${escaped}'`];
}

/**
 * `SKILL.md` の YAML frontmatter と本文を安全に解析する。
 * `name` / `description` 以外の既存 frontmatter 行（`argument-hint`, `metadata` 等）はそのまま保持する。
 */
export function parseSkillMarkdown(rawContent: string, fallbackName: string): ParsedSkillDocument {
  const normalized = rawContent.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!match) {
    return {
      name: fallbackName,
      description: "",
      body: normalized.replace(/^\n+/, ""),
      extras: {},
      rawFrontmatterLines: [],
      hadFrontmatter: false,
    };
  }

  const fmText = match[1];
  const body = normalized.slice(match[0].length).replace(/^\n+/, "");
  const lines = fmText.split("\n");

  let name = fallbackName;
  let description = "";
  const extras: Record<string, string> = {};
  const keptRawLines: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const keyMatch = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!keyMatch) {
      keptRawLines.push(line);
      i++;
      continue;
    }

    const key = keyMatch[1];
    const rest = keyMatch[2];
    const blockLines: string[] = [];

    if (
      rest === "|" ||
      rest === "|-" ||
      rest === ">" ||
      rest === ">-" ||
      rest === ""
    ) {
      let j = i + 1;
      while (j < lines.length && (lines[j].startsWith(" ") || lines[j].startsWith("\t") || lines[j].trim() === "")) {
        blockLines.push(lines[j]);
        j++;
      }
      while (blockLines.length > 0 && blockLines[blockLines.length - 1].trim() === "") {
        blockLines.pop();
      }
      const dedented = dedentBlockLines(blockLines);
      if (key === "name") {
        name = dedented.trim() || fallbackName;
      } else if (key === "description") {
        description = rest.startsWith(">")
          ? dedented.replace(/\s*\n\s*/g, " ").trim()
          : dedented.trim();
      } else {
        extras[key] = dedented.trim();
        keptRawLines.push(line, ...blockLines);
      }
      i = j;
      continue;
    }

    const unquoted = unquoteYamlValue(rest);
    if (key === "name") {
      name = unquoted || fallbackName;
    } else if (key === "description") {
      description = unquoted;
    } else {
      extras[key] = unquoted;
      keptRawLines.push(line);
    }
    i++;
  }

  return {
    name,
    description,
    body,
    extras,
    rawFrontmatterLines: keptRawLines,
    hadFrontmatter: true,
  };
}

function dedentBlockLines(lines: string[]): string {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) return "";
  const minIndent = Math.min(
    ...nonEmpty.map((l) => {
      const m = l.match(/^[ \t]*/);
      return m ? m[0].length : 0;
    })
  );
  return lines.map((l) => (l.length >= minIndent ? l.slice(minIndent) : "")).join("\n");
}

export function serializeSkillMarkdown(
  name: string,
  description: string,
  body: string,
  preservedRawFrontmatterLines: string[] = []
): string {
  const fmLines = [
    ...formatYamlFieldLines("name", name),
    ...formatYamlFieldLines("description", description),
    ...preservedRawFrontmatterLines.filter((l) => l !== undefined),
  ];
  const cleanBody = body.replace(/\r\n/g, "\n").replace(/^\n+/, "").trimEnd();
  if (!cleanBody) {
    return `---\n${fmLines.join("\n")}\n---\n`;
  }
  return `---\n${fmLines.join("\n")}\n---\n\n${cleanBody}\n`;
}

interface SkillsManifest {
  entries?: Array<{ path?: string; include_only?: string[]; exclude?: string[] }>;
  inherits?: Array<{ path?: string; include_only?: string[]; exclude?: string[] }>;
  exclude?: string[];
  [key: string]: unknown;
}

function readSkillsManifest(workspaceRoot: string): {
  manifest: SkillsManifest;
  excludedSet: Set<string>;
  mapsGeminiSkills: boolean;
} {
  const manifestPath = getSkillsManifestPath(workspaceRoot);
  if (!fs.existsSync(manifestPath)) {
    return { manifest: {}, excludedSet: new Set(), mapsGeminiSkills: false };
  }
  const raw = fs.readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, "");
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(".agents/skills.json root must be an object.");
  }
  const manifest = parsed as SkillsManifest;
  const excluded = Array.isArray(manifest.exclude)
    ? manifest.exclude.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : [];
  const mapsGeminiSkills =
    Array.isArray(manifest.entries) &&
    manifest.entries.some((e) => {
      const p = (e?.path || "").replace(/\\/g, "/").replace(/^\.\//, "");
      return p === ".gemini/skills" || p.endsWith("/.gemini/skills");
    });
  return {
    manifest,
    excludedSet: new Set(excluded),
    mapsGeminiSkills,
  };
}

/**
 * CLI (`agy`) が最優先で読み込むグローバルスキル (`~/.gemini/antigravity-cli/skills/`, `~/.gemini/skills/`)
 * のスキル名集合を取得する（同名のワークスペーススキルより優先され、`exclude` でも隠せない）。
 */
function readGlobalCliSkillNames(homeDir: string = os.homedir()): Set<string> {
  const names = new Set<string>();
  const globalDirs = [
    path.join(homeDir, ".gemini", "antigravity-cli", "skills"),
    path.join(homeDir, ".gemini", "skills"),
  ];
  for (const rootDir of globalDirs) {
    if (!fs.existsSync(rootDir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name.startsWith(".")) continue;
      const filePath = path.join(rootDir, entry.name, "SKILL.md");
      if (!fs.existsSync(filePath)) continue;
      try {
        const parsed = parseSkillMarkdown(fs.readFileSync(filePath, "utf8"), entry.name);
        names.add(parsed.name);
      } catch {
        names.add(entry.name);
      }
    }
  }
  return names;
}

export function listWorkspaceSkills(
  workspaceRoot: string,
  homeDir: string = os.homedir()
): WorkspaceSkillSummary[] {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) {
    return [];
  }

  let excludedSet = new Set<string>();
  let mapsGeminiSkills = false;
  try {
    const manifestInfo = readSkillsManifest(workspaceRoot);
    excludedSet = manifestInfo.excludedSet;
    mapsGeminiSkills = manifestInfo.mapsGeminiSkills;
  } catch {
    excludedSet = new Set();
  }
  const globalSkillNames = readGlobalCliSkillNames(homeDir);

  const sources: WorkspaceSkillSource[] = ["agents", "gemini"];
  const rawItems: WorkspaceSkillSummary[] = [];
  const agentsNames = new Set<string>();

  for (const source of sources) {
    const rootDir = getSkillsRootDir(workspaceRoot, source);
    if (!fs.existsSync(rootDir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name.startsWith(".")) continue;
      const dirPath = path.join(rootDir, entry.name);
      const filePath = path.join(dirPath, "SKILL.md");
      if (!fs.existsSync(filePath)) continue;

      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) continue;
        const raw = fs.readFileSync(filePath, "utf8");
        const parsed = parseSkillMarkdown(raw, entry.name);
        const excludedByManifest =
          excludedSet.has(parsed.name) || excludedSet.has(entry.name);
        const shadowedByGlobal = globalSkillNames.has(parsed.name);
        const isShadowed = source === "gemini" && agentsNames.has(parsed.name);
        if (source === "agents") {
          agentsNames.add(parsed.name);
        }

        rawItems.push({
          name: parsed.name,
          dirName: entry.name,
          description: parsed.description,
          source,
          filePath,
          dirPath,
          enabled: !excludedByManifest,
          disabledByUserConfig: shadowedByGlobal,
          shadowedByAlias: isShadowed,
          shadowedByGlobal,
          legacyGeminiDir: source === "gemini" && !mapsGeminiSkills,
          managedBy: parsed.extras["managed-by"] || undefined,
        });
      } catch {
        // 読み込めない個別スキルはスキップして一覧を壊さない
      }
    }
  }

  rawItems.sort((a, b) => {
    const byName = a.name.localeCompare(b.name, "en");
    if (byName !== 0) return byName;
    return a.source === "agents" ? -1 : 1;
  });

  return rawItems;
}

export function readWorkspaceSkillDetail(
  workspaceRoot: string,
  source: WorkspaceSkillSource,
  dirName: string,
  homeDir: string = os.homedir()
): WorkspaceSkillDetail {
  const rootDir = getSkillsRootDir(workspaceRoot, source);
  const dirPath = path.join(rootDir, dirName);
  assertInsideDirectory(rootDir, dirPath);
  const filePath = path.join(dirPath, "SKILL.md");
  if (!fs.existsSync(filePath)) {
    throw new Error(`SKILL.md not found for skill '${dirName}'.`);
  }

  const rawContent = fs.readFileSync(filePath, "utf8");
  const parsed = parseSkillMarkdown(rawContent, dirName);
  const summaryList = listWorkspaceSkills(workspaceRoot, homeDir);
  const summary = summaryList.find(
    (s) => s.source === source && s.dirName === dirName
  );

  return {
    name: parsed.name,
    dirName,
    description: parsed.description,
    source,
    filePath,
    dirPath,
    enabled: summary?.enabled ?? true,
    disabledByUserConfig: summary?.disabledByUserConfig ?? false,
    shadowedByAlias: summary?.shadowedByAlias ?? false,
    shadowedByGlobal: summary?.shadowedByGlobal ?? false,
    legacyGeminiDir: summary?.legacyGeminiDir ?? false,
    managedBy: parsed.extras["managed-by"] || undefined,
    body: parsed.body,
    rawContent,
    frontmatterExtras: parsed.extras,
  };
}

export function saveWorkspaceSkill(
  workspaceRoot: string,
  input: {
    isNew: boolean;
    source?: WorkspaceSkillSource;
    dirName?: string;
    name: string;
    description: string;
    body: string;
  },
  homeDir: string = os.homedir()
): WorkspaceSkillDetail {
  const description = input.description.trim();
  if (!description) {
    throw new Error("Please enter a skill description.");
  }

  if (input.isNew) {
    const cleanName = input.name.trim();
    const err = validateSkillName(cleanName);
    if (err) {
      throw new Error(err);
    }
    // agy CLI が自動検出する `.agents/skills/` に新規作成する
    const rootDir = getSkillsRootDir(workspaceRoot, "agents");
    const targetDir = path.join(rootDir, cleanName);
    assertInsideDirectory(rootDir, targetDir);
    if (fs.existsSync(targetDir)) {
      throw new Error(`Skill '${cleanName}' already exists.`);
    }
    fs.mkdirSync(targetDir, { recursive: true });
    const filePath = path.join(targetDir, "SKILL.md");
    const content = serializeSkillMarkdown(cleanName, description, input.body, []);
    fs.writeFileSync(filePath, content, "utf8");
    return readWorkspaceSkillDetail(workspaceRoot, "agents", cleanName, homeDir);
  }

  const source: WorkspaceSkillSource = input.source === "gemini" ? "gemini" : "agents";
  const dirName = (input.dirName || "").trim();
  if (!dirName || dirName.includes("..") || dirName.includes("/") || dirName.includes("\\")) {
    throw new Error("Invalid skill name for editing.");
  }
  const rootDir = getSkillsRootDir(workspaceRoot, source);
  const targetDir = path.join(rootDir, dirName);
  assertInsideDirectory(rootDir, targetDir);
  const filePath = path.join(targetDir, "SKILL.md");
  if (!fs.existsSync(filePath)) {
    throw new Error(`SKILL.md not found for skill '${dirName}'.`);
  }

  const existingRaw = fs.readFileSync(filePath, "utf8");
  const existingParsed = parseSkillMarkdown(existingRaw, dirName);
  const nextName = existingParsed.name || dirName;
  const content = serializeSkillMarkdown(
    nextName,
    description,
    input.body,
    existingParsed.rawFrontmatterLines
  );
  fs.writeFileSync(filePath, content, "utf8");
  return readWorkspaceSkillDetail(workspaceRoot, source, dirName, homeDir);
}

/**
 * `.agents/skills.json` の `exclude` 配列を更新してワークスペーススキルの有効/無効を切り替える。
 * `entries`, `inherits` 等の既存キーは保持する。
 */
export function setWorkspaceSkillEnabled(
  workspaceRoot: string,
  skillName: string,
  enabled: boolean
): void {
  const cleanName = skillName.trim();
  if (!cleanName) {
    throw new Error("Skill name is empty.");
  }

  const manifestPath = getSkillsManifestPath(workspaceRoot);
  let manifest: SkillsManifest = {};

  if (fs.existsSync(manifestPath)) {
    const raw = fs.readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, "");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(
        ".agents/skills.json contains invalid JSON and cannot be updated. Please fix it manually."
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(".agents/skills.json root must be an object.");
    }
    manifest = parsed as SkillsManifest;
  }

  const currentExcluded = Array.isArray(manifest.exclude)
    ? manifest.exclude.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : [];

  const nextSet = new Set(currentExcluded);
  if (enabled) {
    nextSet.delete(cleanName);
  } else {
    nextSet.add(cleanName);
  }

  const nextExcluded = Array.from(nextSet).sort((a, b) => a.localeCompare(b, "en"));
  if (nextExcluded.length > 0) {
    manifest.exclude = nextExcluded;
  } else {
    delete manifest.exclude;
  }

  writeJsonAtomic(manifestPath, manifest);
}

export function deleteWorkspaceSkill(
  workspaceRoot: string,
  source: WorkspaceSkillSource,
  dirName: string,
  skillName?: string
): void {
  const cleanDir = dirName.trim();
  if (!cleanDir || cleanDir.includes("..") || cleanDir.includes("/") || cleanDir.includes("\\")) {
    throw new Error("Invalid skill name for deletion.");
  }
  const rootDir = getSkillsRootDir(workspaceRoot, source);
  const targetDir = path.join(rootDir, cleanDir);
  assertInsideDirectory(rootDir, targetDir);
  if (!fs.existsSync(targetDir)) {
    throw new Error(`Skill '${cleanDir}' not found.`);
  }

  fs.rmSync(targetDir, { recursive: true, force: false });

  try {
    setWorkspaceSkillEnabled(workspaceRoot, skillName || cleanDir, true);
  } catch {
    // skills.json が破損している場合でも削除自体は完了している
  }
}
