import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ProjectFingerprint } from "./types.js";

const MARKER_FILES = [
  "package.json",
  "tsconfig.json",
  "next.config.js",
  "next.config.mjs",
  "next.config.ts",
  "vite.config.ts",
  "vite.config.js",
  "tailwind.config.js",
  "tailwind.config.ts",
  "pyproject.toml",
  "requirements.txt",
  "go.mod",
  "Cargo.toml",
  "Package.appxmanifest",
];

function findCsprojFiles(workspaceRoot: string): string[] {
  const results: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 2) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "bin" || entry.name === "obj") {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.toLowerCase().endsWith(".csproj")) {
        results.push(full);
      } else if (entry.isDirectory()) {
        walk(full, depth + 1);
      }
    }
  };
  walk(workspaceRoot, 0);
  return results;
}

function collectSampleFiles(workspaceRoot: string, maxFiles: number = 12): string[] {
  const samples: string[] = [];
  const preferredDirs = ["src", "app", "pages", "components", "api", "webview", "tests"];
  const skip = new Set(["node_modules", ".git", "dist", ".agy-run", "bin", "obj", "__pycache__"]);

  const walk = (dir: string, depth: number) => {
    if (samples.length >= maxFiles || depth > 3) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (samples.length >= maxFiles) return;
      if (skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isFile() && /\.(ts|tsx|js|jsx|mjs|cs|xaml|py|go|rs|css)$/i.test(entry.name)) {
        samples.push(path.relative(workspaceRoot, full).replace(/\\/g, "/"));
      } else if (entry.isDirectory()) {
        walk(full, depth + 1);
      }
    }
  };

  for (const d of preferredDirs) {
    const p = path.join(workspaceRoot, d);
    if (fs.existsSync(p)) walk(p, 0);
  }
  if (samples.length < 4) {
    walk(workspaceRoot, 0);
  }
  return Array.from(new Set(samples)).slice(0, maxFiles);
}

/**
 * Zero-token deterministic project fingerprinting for Auto Skill Bootstrap & Curator (REQ-09).
 */
export function fingerprintProject(workspaceRoot: string): ProjectFingerprint {
  const detectedStacks = new Set<string>();
  const scripts: Record<string, string> = {};
  const hash = crypto.createHash("sha256");

  const hasGit = fs.existsSync(path.join(workspaceRoot, ".git"));

  for (const file of MARKER_FILES) {
    const full = path.join(workspaceRoot, file);
    if (!fs.existsSync(full)) continue;
    try {
      const content = fs.readFileSync(full, "utf8");
      hash.update(`${file}:${content}\n`);
      if (file === "package.json") {
        const pkg = JSON.parse(content.replace(/^\uFEFF/, "")) as {
          scripts?: Record<string, string>;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
          engines?: { vscode?: string };
        };
        const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
        if (pkg.scripts) {
          for (const [k, v] of Object.entries(pkg.scripts)) {
            if (typeof v === "string") scripts[k] = v;
          }
        }
        if (pkg.engines?.vscode || allDeps["@types/vscode"]) detectedStacks.add("vscode-extension");
        if (allDeps["next"]) {
          detectedStacks.add("nextjs");
          if (fs.existsSync(path.join(workspaceRoot, "app")) || fs.existsSync(path.join(workspaceRoot, "src", "app"))) {
            detectedStacks.add("nextjs-app-router");
          } else {
            detectedStacks.add("nextjs-pages-router");
          }
        }
        if (allDeps["react"]) detectedStacks.add("react");
        if (allDeps["electron"] || allDeps["nextron"]) detectedStacks.add("electron");
        if (allDeps["vite"]) detectedStacks.add("vite");
        if (allDeps["tailwindcss"]) detectedStacks.add("tailwind");
        if (allDeps["typescript"]) detectedStacks.add("typescript");
        if (allDeps["express"] || allDeps["fastify"] || allDeps["@nestjs/core"]) detectedStacks.add("node-backend");
      } else if (file === "pyproject.toml" || file === "requirements.txt") {
        detectedStacks.add("python");
        if (/fastapi/i.test(content)) detectedStacks.add("fastapi");
        if (/django/i.test(content)) detectedStacks.add("django");
        if (/flask/i.test(content)) detectedStacks.add("flask");
      } else if (file === "go.mod") {
        detectedStacks.add("go");
      } else if (file === "Cargo.toml") {
        detectedStacks.add("rust");
      } else if (file === "Package.appxmanifest") {
        detectedStacks.add("winui");
      }
    } catch {
      // Ignore malformed marker files
    }
  }

  for (const csproj of findCsprojFiles(workspaceRoot)) {
    try {
      const content = fs.readFileSync(csproj, "utf8");
      hash.update(`${path.relative(workspaceRoot, csproj)}:${content}\n`);
      detectedStacks.add("dotnet");
      if (/<UseWinUI>\s*true\s*<\/UseWinUI>/i.test(content)) detectedStacks.add("winui");
      if (/<UseWPF>\s*true\s*<\/UseWPF>/i.test(content)) detectedStacks.add("wpf");
      if (/Microsoft\.NET\.Sdk\.Web/i.test(content)) detectedStacks.add("aspnet-core");
    } catch {
      // Ignore read errors
    }
  }

  if (detectedStacks.size === 0) {
    detectedStacks.add("generic");
  }

  return {
    workspaceRoot,
    detectedStacks: Array.from(detectedStacks).sort(),
    hasGit,
    scripts,
    sampleFiles: collectSampleFiles(workspaceRoot),
    stackFingerprintHash: `sha256:${hash.digest("hex")}`,
    capturedAt: new Date().toISOString(),
  };
}

/**
 * Compact 0-token overview of project size, layout, and stack so the AI Triage Agent
 * can judge request complexity relative to THIS specific codebase (not prompt length).
 */
export function summarizeProjectContext(workspaceRoot: string): string {
  const fp = fingerprintProject(workspaceRoot);
  const skipDirs = new Set([
    "node_modules",
    ".git",
    "dist",
    "build",
    ".next",
    ".agy-run",
    "bin",
    "obj",
    "__pycache__",
    ".venv",
    "venv",
    "target",
  ]);
  const codeExtRe = /\.(ts|tsx|js|jsx|mjs|cjs|cs|xaml|py|go|rs|java|kt|vue|svelte|css|scss|html|sql|prisma)$/i;
  const maxScannedFiles = 4000;
  let codeFileCount = 0;
  let totalFiles = 0;
  let hitCap = false;
  const extCounts = new Map<string, number>();
  const topEntries: string[] = [];
  const subAppMarkers: string[] = [];

  try {
    for (const entry of fs.readdirSync(workspaceRoot, { withFileTypes: true })) {
      if (entry.name.startsWith(".") && entry.name !== ".github" && entry.name !== ".agents") continue;
      if (skipDirs.has(entry.name)) continue;
      topEntries.push(entry.isDirectory() ? `${entry.name}/` : entry.name);
      if (entry.isDirectory()) {
        const subPkg = path.join(workspaceRoot, entry.name, "package.json");
        if (fs.existsSync(subPkg)) subAppMarkers.push(`${entry.name}/`);
      }
    }
  } catch {
    // Ignore unreadable root
  }

  const walk = (dir: string, depth: number) => {
    if (hitCap || depth > 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (totalFiles >= maxScannedFiles) {
        hitCap = true;
        return;
      }
      if (skipDirs.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        totalFiles++;
        if (codeExtRe.test(entry.name)) {
          codeFileCount++;
          const ext = path.extname(entry.name).toLowerCase();
          extCounts.set(ext, (extCounts.get(ext) || 0) + 1);
        }
      }
    }
  };
  walk(workspaceRoot, 0);

  const topExts = Array.from(extCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([ext, cnt]) => `${ext}(${cnt})`)
    .join(", ");
  const scriptNames = Object.keys(fp.scripts).slice(0, 12).join(", ");
  const scaleLabel =
    codeFileCount >= 250 || hitCap
      ? "large"
      : codeFileCount >= 40
      ? "medium"
      : "small";

  const lines = [
    `Project scale: ${scaleLabel} (~${codeFileCount}${hitCap ? "+" : ""} code files, ${totalFiles}${hitCap ? "+" : ""} scanned files)`,
    `Stacks: ${fp.detectedStacks.join(", ")} | Git: ${fp.hasGit ? "yes" : "no"}`,
    topEntries.length > 0 ? `Top-level: ${topEntries.slice(0, 20).join(", ")}` : "",
    subAppMarkers.length > 0 ? `Sub-packages/apps: ${subAppMarkers.slice(0, 10).join(", ")}` : "",
    topExts ? `Dominant extensions: ${topExts}` : "",
    scriptNames ? `Scripts: ${scriptNames}` : "",
  ].filter(Boolean);
  return lines.join("\n");
}
