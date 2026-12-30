import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

const GUARD_PATH = path.resolve(".agents/scripts/agy-harness-guard.js");

function runGuard(payload, envOverrides = {}) {
  const res = spawnSync(process.execPath, [GUARD_PATH], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
    env: {
      ...process.env,
      AGY_HARNESS_RUN: "",
      AGY_HARNESS_TASK: "",
      ...envOverrides,
    },
    timeout: 5000,
  });
  assert.equal(res.status, 0, `guard must always exit 0, stderr=${res.stderr}`);
  return JSON.parse(res.stdout || "{}");
}

function makeWorkspace() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-guard-test-"));
  fs.mkdirSync(path.join(ws, ".agy-run", "run-1"), { recursive: true });
  const leases = {
    runnerPid: process.pid,
    leases: [
      {
        runId: "run-1",
        taskId: "task-ui",
        conversationId: "conv-sub-ui",
        ownedPaths: ["src/ui/**", "tests/ui/**"],
        forbiddenPaths: ["src/backend/**", "package.json"],
        allowedCommandPrefixes: ["npm test", "npm run typecheck"],
      },
    ],
  };
  fs.writeFileSync(
    path.join(ws, ".agy-run", "active-leases.json"),
    JSON.stringify(leases, null, 2),
    "utf8"
  );
  return ws;
}

describe("agy-harness-guard (PreToolUse & PreInvocation)", () => {
  it("no-ops (allows) when outside a Harness run or when runner PID is no longer alive", () => {
    const ws = makeWorkspace();
    try {
      const out = runGuard({
        hookEventName: "PreToolUse",
        cwd: ws,
        conversationId: "normal-user-chat",
        toolCall: { name: "write_file", args: { Path: path.join(ws, "package.json") } },
      });
      assert.deepEqual(out, {});

      // Giả lập runner đã chết
      fs.writeFileSync(
        path.join(ws, ".agy-run", "active-leases.json"),
        JSON.stringify({ runnerPid: 999999, leases: [{ runId: "run-1", taskId: "task-ui", conversationId: "conv-sub-ui", ownedPaths: ["src/ui/**"] }] }),
        "utf8"
      );
      const outDead = runGuard({
        hookEventName: "PreToolUse",
        cwd: ws,
        conversationId: "conv-sub-ui",
        toolCall: { name: "write_file", args: { Path: path.join(ws, "package.json") } },
      });
      assert.deepEqual(outDead, {});
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("allows writes inside ownedPaths and blocks writes outside ownedPaths via env", () => {
    const ws = makeWorkspace();
    try {
      const ok = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "write_file", args: { Path: path.join(ws, "src", "ui", "editor.ts") } },
        },
        { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "task-ui" }
      );
      assert.deepEqual(ok, {});

      const blocked = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "edit_file", args: { Path: path.join(ws, "src", "backend", "api.ts") } },
        },
        { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "task-ui" }
      );
      assert.equal(blocked.decision, "deny");
      assert.match(blocked.reason, /reserved|assigned scope/i);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("blocks writes outside ownedPaths for subagents looked up by conversationId/rootConversationId", () => {
    const ws = makeWorkspace();
    try {
      const blocked = runGuard({
        hookEventName: "PreToolUse",
        cwd: ws,
        conversationId: "child-conv",
        rootConversationId: "conv-sub-ui",
        toolCall: { name: "write_file", args: { Path: path.join(ws, "package.json") } },
      });
      assert.equal(blocked.decision, "deny");
      assert.match(blocked.reason, /reserved/i);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("blocks mutating Prisma/SQL, shell writes, and disallowed commands while allowing safe commands", () => {
    const ws = makeWorkspace();
    const env = { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "task-ui" };
    try {
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "npx prisma db push" } } }, env).decision,
        "deny"
      );
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "npx prisma generate" } } }, env),
        {}
      );
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "psql -c 'DELETE FROM users'" } } }, env).decision,
        "deny"
      );
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "echo hi > package.json" } } }, env).decision,
        "deny"
      );
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "npm test -- ui" } } }, env),
        {}
      );
      // Chặn .env
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "write_file", args: { Path: path.join(ws, ".env") } } }, env).decision,
        "deny"
      );
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("stops immediately when STOP flag exists and fail-safe denies invalid stdin JSON in active run", () => {
    const ws = makeWorkspace();
    const env = { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "task-ui" };
    try {
      fs.writeFileSync(path.join(ws, ".agy-run", "run-1", "STOP"), "stop", "utf8");
      const preInv = runGuard({ hookEventName: "PreInvocation", cwd: ws }, env);
      assert.equal(preInv.terminationBehavior, "terminate");

      const preTool = runGuard(
        { hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "write_file", args: { Path: path.join(ws, "src", "ui", "a.ts") } } },
        env
      );
      assert.equal(preTool.decision, "deny");
      assert.match(preTool.reason, /stopped by user/i);

      const broken = runGuard("{ not valid json", env);
      assert.equal(broken.decision, "deny");
      assert.match(broken.reason, /fail-safe/);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("allows safe read commands, arrow functions in node -e, and ';' chains while blocking inline writes", () => {
    const ws = makeWorkspace();
    const env = { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "task-ui" };
    try {
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: 'Select-String -Path "src/a.ts" -Pattern "foo"' } } }, env),
        {}
      );
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: 'node -e "const x=[1,2].map(v => v+1); console.log(x);"' } } }, env),
        {}
      );
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: 'node -e "const s=require(\'fs\').readFileSync(\'a.ts\',\'utf8\'); if (s.length > 0 && /<div>/.test(s)) console.log(\'ok\');"' } } }, env),
        {}
      );
      assert.deepEqual(
        runGuard({
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: {
            name: "run_command",
            args: {
              CommandLine:
                "@'\nconst fs=require('fs');\nconst s=fs.readFileSync('demo/index.html','utf8');\nif(/(src|href)=['\"]https?:\\/\\//i.test(s)) process.exit(1);\nconst scripts=s.match(/<script[^>]*>([\\s\\S]*?)<\\/script>/gi)||[];\nconsole.log(scripts.map(t=>t.length));\n'@ | node - ; git status --short demo/",
            },
          },
        }, env),
        {}
      );
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "npm test 2>&1; git status --short 2>$null" } } }, env),
        {}
      );
      assert.equal(
        runGuard({
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "run_command", args: { CommandLine: "@'\nhello\n'@ | Set-Content package.json" } },
        }, env).decision,
        "deny"
      );
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "npm run typecheck; npm test" } } }, env),
        {}
      );
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "echo hi > package.json" } } }, env).decision,
        "deny"
      );
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: 'node -e "require(\'fs\').writeFileSync(\'x.txt\', \'hi\')"' } } }, env).decision,
        "deny"
      );
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("blocks Chat tab from editing files locked by Team AI (CHAT_TEAM_CONFLICT) while allowing others", () => {
    const ws = makeWorkspace();
    try {
      const blocked = runGuard({
        hookEventName: "PreToolUse",
        cwd: ws,
        conversationId: "normal-chat-tab",
        toolCall: { name: "write_file", args: { Path: path.join(ws, "src", "ui", "button.ts") } },
      });
      assert.equal(blocked.decision, "deny");
      assert.match(blocked.reason, /CHAT_TEAM_CONFLICT/);

      const allowed = runGuard({
        hookEventName: "PreToolUse",
        cwd: ws,
        conversationId: "normal-chat-tab",
        toolCall: { name: "edit_file", args: { Path: path.join(ws, "README.md") } },
      });
      assert.deepEqual(allowed, {});
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("allows shell/node asset writes and new workspace files for solo workspace-wide leases while keeping secret/outside/DB guards", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-guard-solo-"));
    const env = { AGY_HARNESS_RUN: "run-solo", AGY_HARNESS_TASK: "fix-r1" };
    try {
      fs.mkdirSync(path.join(ws, ".agy-run", "run-solo"), { recursive: true });
      fs.writeFileSync(
        path.join(ws, ".agy-run", "active-policy.json"),
        JSON.stringify({
          allowWorkspaceFiles: true,
          allowOutsideWorkspaceFiles: false,
          dbAccessMode: "readonly",
        }),
        "utf8"
      );
      fs.writeFileSync(
        path.join(ws, ".agy-run", "active-leases.json"),
        JSON.stringify({
          runnerPid: process.pid,
          leases: [
            {
              runId: "run-solo",
              taskId: "fix-r1",
              ownedPaths: ["**"],
              forbiddenPaths: [],
            },
          ],
        }),
        "utf8"
      );

      assert.deepEqual(
        runGuard({
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "run_command", args: { CommandLine: "New-Item -ItemType Directory -Force public/fonts; Invoke-WebRequest -Uri https://example.com/font.ttf -OutFile public/fonts/font.ttf" } },
        }, env),
        {}
      );
      assert.deepEqual(
        runGuard({
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "run_command", args: { CommandLine: 'node -e "require(\'fs\').writeFileSync(\'public/fonts/a.ttf\', Buffer.from([1,2,3]))"' } },
        }, env),
        {}
      );
      assert.deepEqual(
        runGuard({
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "write_file", args: { Path: path.join(ws, "public", "fonts", "README.txt") } },
        }, env),
        {}
      );
      assert.equal(
        runGuard({
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "write_file", args: { Path: path.join(ws, ".env") } },
        }, env).decision,
        "deny"
      );
      assert.equal(
        runGuard({
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "write_file", args: { Path: path.resolve(ws, "..", "outside.txt") } },
        }, env).decision,
        "deny"
      );
      assert.equal(
        runGuard({
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "run_command", args: { CommandLine: "npx prisma db push" } },
        }, env).decision,
        "deny"
      );
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
