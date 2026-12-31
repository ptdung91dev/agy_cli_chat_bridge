import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import * as esbuild from "esbuild";

async function loadBundledModule(entryRelPath) {
  const result = await esbuild.build({
    entryPoints: [path.resolve(entryRelPath)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "node20",
  });
  const code = result.outputFiles[0].text;
  const encoded = Buffer.from(code, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${encoded}`);
}

const GUARD_PATH = path.resolve(".agents/scripts/agy-harness-guard.js");

function runGuard(inputObj, env = {}) {
  const res = spawnSync(process.execPath, [GUARD_PATH], {
    input: JSON.stringify(inputObj),
    encoding: "utf8",
    env: { ...process.env, AGY_HARNESS_RUN: "", AGY_HARNESS_TASK: "", ...env },
    timeout: 5000,
  });
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout || "{}");
}

describe("permissionPolicy & smart guard", () => {
  it("isDbMutatingCommand classifies prisma generate etc. as read-only and push/migrate/DML/DDL as mutations", async () => {
    const { isDbMutatingCommand, buildPermissionRuleLines } = await loadBundledModule(
      "src/shared/permissionPolicy.ts"
    );

    // Read-only (allowed in readonly mode)
    assert.equal(isDbMutatingCommand("npx prisma generate"), false);
    assert.equal(isDbMutatingCommand("prisma validate"), false);
    assert.equal(isDbMutatingCommand("prisma format"), false);
    assert.equal(isDbMutatingCommand("npx prisma migrate status"), false);
    assert.equal(isDbMutatingCommand("prisma --version"), false);
    assert.equal(isDbMutatingCommand("SELECT * FROM users"), false);

    // Mutating (blocked in readonly mode)
    assert.equal(isDbMutatingCommand("npx prisma db push"), true);
    assert.equal(isDbMutatingCommand("npx prisma migrate deploy"), true);
    assert.equal(isDbMutatingCommand("npx prisma migrate dev --name init"), true);
    assert.equal(isDbMutatingCommand("npx drizzle-kit push"), true);
    assert.equal(isDbMutatingCommand("DELETE FROM users WHERE id=1"), true);
    assert.equal(isDbMutatingCommand("UPDATE users SET name='a'"), true);
    assert.equal(isDbMutatingCommand("INSERT INTO users (a) VALUES (1)"), true);
    assert.equal(isDbMutatingCommand("DROP TABLE users"), true);
    assert.equal(isDbMutatingCommand("ALTER TABLE users ADD COLUMN x INT"), true);

    const viLines = buildPermissionRuleLines(
      { allowWorkspaceFiles: true, allowOutsideWorkspaceFiles: false, dbAccessMode: "readonly" },
      "vi"
    );
    assert.equal(viLines.length, 4);
    assert.match(viLines[2], /prisma generate/);
    assert.match(viLines[3], /Chủ động làm trước/);

    const viStrict = buildPermissionRuleLines(
      { allowWorkspaceFiles: true, allowOutsideWorkspaceFiles: false, dbAccessMode: "readonly", doFirstAskLess: false },
      "vi"
    );
    assert.equal(viStrict.length, 3);
  });

  it("allows safe PowerShell verification commands and enforces all three permission toggles", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-policy-"));
    const outsideFile = path.join(os.tmpdir(), "outside-agy-test.txt");
    try {
      fs.mkdirSync(path.join(ws, ".agy-run"), { recursive: true });
      const writePolicy = (p) =>
        fs.writeFileSync(path.join(ws, ".agy-run", "active-policy.json"), JSON.stringify(p), "utf8");

      writePolicy({
        allowWorkspaceFiles: true,
        allowOutsideWorkspaceFiles: false,
        dbAccessMode: "readonly",
      });

      // Complex PowerShell test chain must NOT trigger false-positive block!
      const psCmd =
        'node --test tests/i18n.test.mjs; $t=$LASTEXITCODE; Write-Host "TEST_EXIT=$t"; npm run typecheck; if ($t -ne 0) { exit $t }; exit $t';
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: psCmd } } }),
        {}
      );

      // prisma generate allowed in readonly; prisma db push denied
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "npx prisma generate" } } }),
        {}
      );
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "npx prisma db push" } } }).decision,
        "deny"
      );

      // Outside workspace denied when allowOutsideWorkspaceFiles=false
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "write_file", args: { Path: outsideFile } } }).decision,
        "deny"
      );

      // Flip policy: allow outside + readwrite DB + block workspace writes
      writePolicy({
        allowWorkspaceFiles: false,
        allowOutsideWorkspaceFiles: true,
        dbAccessMode: "readwrite",
      });
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "npx prisma db push" } } }),
        {}
      );
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "write_file", args: { Path: outsideFile } } }),
        {}
      );
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "write_file", args: { Path: path.join(ws, "a.ts") } } }).decision,
        "deny"
      );

      // READ commands stay allowed even when all file mutations (EDIT & DELETE) & scopes are off
      writePolicy({
        allowWorkspaceFiles: false,
        allowOutsideWorkspaceFiles: false,
        allowFileEdit: false,
        allowFileDelete: false,
        dbAccessMode: "readonly",
        turboNoQuestion: false,
      });
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "Get-Content package.json" } } }),
        {}
      );

      // Turbo opens workspace + outside scopes automatically, while STILL enforcing independent EDIT and DELETE
      writePolicy({
        allowWorkspaceFiles: false,
        allowOutsideWorkspaceFiles: false,
        allowFileEdit: false,
        allowFileDelete: false,
        dbAccessMode: "readonly",
        turboNoQuestion: true,
      });
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "write_file", args: { Path: outsideFile } } }).decision,
        "deny"
      );
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "Remove-Item -LiteralPath src/a.ts" } } }).decision,
        "deny"
      );

      // Turbo + EDIT=true + DELETE=false allows outside writes but still blocks delete
      writePolicy({
        allowWorkspaceFiles: false,
        allowOutsideWorkspaceFiles: false,
        allowFileEdit: true,
        allowFileDelete: false,
        dbAccessMode: "readonly",
        turboNoQuestion: true,
      });
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "write_file", args: { Path: outsideFile } } }),
        {}
      );
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "write_file", args: { Path: path.join(ws, "a.ts") } } }),
        {}
      );
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "Remove-Item -LiteralPath a.ts" } } }).decision,
        "deny"
      );

      // Independent DELETE=true + EDIT=false allows delete but blocks write_file/Set-Content
      writePolicy({
        allowWorkspaceFiles: true,
        allowOutsideWorkspaceFiles: false,
        allowFileEdit: false,
        allowFileDelete: true,
        dbAccessMode: "readonly",
        turboNoQuestion: false,
      });
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "write_file", args: { Path: path.join(ws, "a.ts") } } }).decision,
        "deny"
      );
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "Remove-Item -LiteralPath a.ts" } } }),
        {}
      );
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
