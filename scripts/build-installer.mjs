import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

/** Print CLI usage information */
function printHelp() {
  console.log(`Usage: npm run build:installer [-- [options]]

Options:
  --skip-checks   Skip TypeScript typecheck and unit tests
  --install       Automatically install the generated .vsix via VS Code / Antigravity CLI
  --out <path>    Output .vsix file path or directory
  -h, --help      Show this help message
`);
}

function parseArgs(argv) {
  const opts = {
    skipChecks: false,
    install: false,
    out: "",
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--skip-checks") {
      opts.skipChecks = true;
    } else if (arg === "--install") {
      opts.install = true;
    } else if (arg === "--out") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("Missing value for --out option.");
      }
      opts.out = next;
      i++;
    } else if (arg.startsWith("--out=")) {
      opts.out = arg.slice("--out=".length);
    } else if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function runNodeScript(label, args) {
  console.log(`\n==> ${label}`);
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT_DIR,
    stdio: "inherit",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${label} failed with exit code ${result.status ?? "null"}.`);
  }
}

/** Read all entry names and sizes from the ZIP (VSIX) central directory */
function listZipEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  const EOCD_SIG = 0x06054b50;
  const CD_SIG = 0x02014b50;

  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let pos = buf.length - 22; pos >= minOffset; pos--) {
    if (buf.readUInt32LE(pos) === EOCD_SIG) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid VSIX/ZIP archive: EOCD signature not found.");
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = [];
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== CD_SIG) {
      throw new Error("Invalid VSIX/ZIP archive: central directory is corrupted.");
    }
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameStart = cursor + 46;
    const name = buf.subarray(nameStart, nameStart + nameLen).toString("utf8");
    entries.push({ name, size: uncompSize });
    cursor = nameStart + nameLen + extraLen + commentLen;
  }

  return entries;
}

/** Verify required bundles are present and sensitive files (.env, etc.) are excluded */
function verifyVsixContents(vsixPath) {
  const entries = listZipEntries(vsixPath);
  const names = entries.map((e) => e.name);

  const required = [
    "extension/package.json",
    "extension/dist/extension.js",
    "extension/dist/webview.js",
    "extension/dist/styles.css",
    "extension/media/gemini-icon.svg",
    "extension/media/extension-icon.png",
  ];
  for (const reqFile of required) {
    if (!names.includes(reqFile)) {
      throw new Error(`VSIX verification failed: required file '${reqFile}' is missing.`);
    }
  }

  const forbiddenPatterns = [
    /(^|\/)\.env(\.|$)/i,
    /(^|\/)\.git(\/|$)/i,
    /(^|\/)\.vscode(\/|$)/i,
    /^extension\/node_modules\//i,
    /^extension\/src\//i,
    /^extension\/webview\//i,
    /^extension\/tests\//i,
    /\.map$/i,
    /\.zip$/i,
  ];
  for (const name of names) {
    for (const pattern of forbiddenPatterns) {
      if (pattern.test(name)) {
        throw new Error(`VSIX verification failed: excluded file '${name}' was packaged.`);
      }
    }
  }

  return entries;
}

function resolveOutputPath(pkg, customOut) {
  const defaultFileName = `${pkg.name}-${pkg.version}.vsix`;
  if (!customOut) {
    return path.join(ROOT_DIR, defaultFileName);
  }
  const absOut = path.resolve(ROOT_DIR, customOut);
  const endsWithSep = customOut.endsWith("/") || customOut.endsWith("\\");
  const isExistingDir = fs.existsSync(absOut) && fs.statSync(absOut).isDirectory();
  if (endsWithSep || isExistingDir || !absOut.toLowerCase().endsWith(".vsix")) {
    fs.mkdirSync(absOut, { recursive: true });
    return path.join(absOut, defaultFileName);
  }
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  return absOut;
}

function tryInstallExtension(vsixPath) {
  const candidates =
    process.platform === "win32"
      ? ["code.cmd", "code", "antigravity.cmd", "antigravity"]
      : ["code", "antigravity"];
  const finder = process.platform === "win32" ? "where.exe" : "which";

  for (const bin of candidates) {
    try {
      const found = execFileSync(finder, [bin], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      })
        .split(/\r?\n/)[0]
        ?.trim();
      if (!found) continue;

      console.log(`\n==> Installing extension using ${found}`);
      const isWinCmd = process.platform === "win32" && found.toLowerCase().endsWith(".cmd");
      const res = isWinCmd
        ? spawnSync(
            "cmd.exe",
            ["/d", "/s", "/c", `""${found}" --install-extension "${vsixPath}" --force"`],
            {
              cwd: ROOT_DIR,
              stdio: "inherit",
              windowsVerbatimArguments: true,
            }
          )
        : spawnSync(found, ["--install-extension", vsixPath, "--force"], {
            cwd: ROOT_DIR,
            stdio: "inherit",
          });
      if (res.status === 0) {
        return found;
      }
    } catch {
      // Try next CLI candidate
    }
  }
  return null;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const pkgPath = path.join(ROOT_DIR, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));

  const tscBin = path.join(ROOT_DIR, "node_modules", "typescript", "bin", "tsc");
  const vsceBin = path.join(ROOT_DIR, "node_modules", "@vscode", "vsce", "vsce");
  if (!fs.existsSync(vsceBin)) {
    throw new Error("@vscode/vsce not found. Run `npm install` first.");
  }

  if (!opts.skipChecks) {
    runNodeScript("TypeScript typecheck", [tscBin, "--noEmit"]);
    const testsDir = path.join(ROOT_DIR, "tests");
    if (fs.existsSync(testsDir)) {
      const testFiles = fs
        .readdirSync(testsDir)
        .filter((f) => f.endsWith(".test.mjs"))
        .map((f) => path.join(testsDir, f));
      if (testFiles.length > 0) {
        runNodeScript("Running unit tests", ["--test", ...testFiles]);
      }
    }
  }

  console.log("\n==> Cleaning dist/ and generating production bundle");
  fs.rmSync(path.join(ROOT_DIR, "dist"), { recursive: true, force: true });
  runNodeScript("esbuild bundle", [path.join(ROOT_DIR, "esbuild.mjs")]);

  const outPath = resolveOutputPath(pkg, opts.out);
  if (fs.existsSync(outPath)) {
    fs.rmSync(outPath, { force: true });
  }

  const vsceArgs = [vsceBin, "package", "--no-dependencies"];
  if (!pkg.repository) {
    vsceArgs.push("--allow-missing-repository", "--no-rewrite-relative-links");
  }
  vsceArgs.push("-o", outPath);

  runNodeScript("VSIX packaging", vsceArgs);

  console.log("\n==> Verifying VSIX contents");
  let entries;
  try {
    entries = verifyVsixContents(outPath);
  } catch (err) {
    fs.rmSync(outPath, { force: true });
    throw err;
  }

  const sizeKb = (fs.statSync(outPath).size / 1024).toFixed(2);
  console.log(`\nInstaller build completed!`);
  console.log(`- Output file: ${outPath}`);
  console.log(`- File size: ${sizeKb} KB (${entries.length} entries)`);

  if (opts.install) {
    const installedWith = tryInstallExtension(outPath);
    if (!installedWith) {
      console.log(
        "- Note: Neither `code` nor `antigravity` CLI was found on PATH; skipping automatic installation."
      );
    }
  } else {
    console.log(`- Install command: code --install-extension "${path.basename(outPath)}"`);
  }
}

main().catch((err) => {
  console.error("\nInstaller build failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
