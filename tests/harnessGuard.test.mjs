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
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: 'cd sub; node -e "require(\'fs\').writeFileSync(\'a.txt\', \'1\')"' } } }, env).decision,
        "deny"
      );
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: 'node --eval "require(\'fs\').writeFileSync(\'a.txt\', \'1\')"' } } }, env).decision,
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
      assert.equal(
        runGuard({
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "run_command", args: { CommandLine: "echo X > .env" } },
        }, env).decision,
        "deny"
      );
      assert.equal(
        runGuard({
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "run_command", args: { CommandLine: 'node -e "require(\'fs\').writeFileSync(\'.env\', \'x\')"' } },
        }, env).decision,
        "deny"
      );
      assert.equal(
        runGuard({
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "run_command", args: { CommandLine: "echo X > ../outside.txt" } },
        }, env).decision,
        "deny"
      );
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("ignores expired leases so stale locks never block Chat tab edits", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-guard-expired-"));
    try {
      fs.mkdirSync(path.join(ws, ".agy-run"), { recursive: true });
      fs.writeFileSync(
        path.join(ws, ".agy-run", "active-leases.json"),
        JSON.stringify({
          runnerPid: process.pid,
          leases: [
            {
              runId: "run-expired",
              taskId: "T1",
              ownedPaths: ["src/**"],
              expiresAt: Date.now() - 10_000,
            },
          ],
        }),
        "utf8"
      );
      const out = runGuard({
        hookEventName: "PreToolUse",
        cwd: ws,
        toolCall: { name: "edit_file", args: { Path: path.join(ws, "src", "index.ts") } },
      });
      assert.deepEqual(out, {});
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("enforces lease.allowedCommandPrefixes while keeping hard safety guards active", () => {
    const ws = makeWorkspace();
    const env = { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "task-ui" };
    try {
      const leasesPath = path.join(ws, ".agy-run", "active-leases.json");
      const doc = JSON.parse(fs.readFileSync(leasesPath, "utf8"));
      doc.leases[0].allowedCommandPrefixes = [
        "sc a.txt hi",
        "echo hi > .env",
        "echo hi > ../outside.txt",
        "npx prisma db push",
      ];
      fs.writeFileSync(leasesPath, JSON.stringify(doc, null, 2), "utf8");

      // Approved command passes HARNESS_GUARD
      assert.deepEqual(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "sc a.txt hi" } } }, env),
        {}
      );
      // Chained or redirected commands MUST NOT bypass HARNESS_GUARD via allowedCommandPrefixes
      doc.leases[0].allowedCommandPrefixes.push("npm test");
      fs.writeFileSync(leasesPath, JSON.stringify(doc, null, 2), "utf8");
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "npm test; rm -rf src" } } }, env).decision,
        "deny"
      );
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "npm test > package.json" } } }, env).decision,
        "deny"
      );
      // Hard safety rules MUST still deny even if prefix is listed
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "echo hi > .env" } } }, env).decision,
        "deny"
      );
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "echo hi > ../outside.txt" } } }, env).decision,
        "deny"
      );
      assert.equal(
        runGuard({ hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "npx prisma db push" } } }, env).decision,
        "deny"
      );
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("blocks expanded shell write aliases, .NET IO writes, destructive git commands, and python -c writes", () => {
    const ws = makeWorkspace();
    const env = { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "task-ui" };
    const cmds = [
      "sc a.txt hi",
      "[IO.File]::WriteAllText('a.txt','x')",
      "git reset --hard",
      `python -c "open('a.txt','w').write('x')"`,
    ];
    try {
      for (const cmd of cmds) {
        const res = runGuard(
          { hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: cmd } } },
          env
        );
        assert.equal(res.decision, "deny", `Expected deny for: ${cmd}`);
      }
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("uses a read-only stage message for synthetic leases", () => {
    const ws = makeWorkspace();
    const env = { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "spec-r1" };
    try {
      const res = runGuard(
        { hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: "sc a.txt hi" } } },
        env
      );
      assert.equal(res.decision, "deny");
      assert.match(res.reason, /read-only stage 'spec-r1'/i);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("checks runnerPid per lease so live runner leases stay enforced when another lease PID is dead", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-guard-per-pid-"));
    try {
      fs.mkdirSync(path.join(ws, ".agy-run"), { recursive: true });
      fs.writeFileSync(
        path.join(ws, ".agy-run", "active-leases.json"),
        JSON.stringify({
          runnerPid: 999999,
          leases: [
            {
              runId: "run-dead",
              taskId: "T-dead",
              runnerPid: 999999,
              ownedPaths: ["dead/**"],
            },
            {
              runId: "run-live",
              taskId: "T-live",
              runnerPid: process.pid,
              ownedPaths: ["live/**"],
            },
          ],
        }),
        "utf8"
      );

      // Dead lease does not block Chat edits
      assert.deepEqual(
        runGuard({
          hookEventName: "PreToolUse",
          cwd: ws,
          conversationId: "normal-chat",
          toolCall: { name: "edit_file", args: { Path: path.join(ws, "dead", "a.ts") } },
        }),
        {}
      );
      // Live lease still blocks Chat edits
      const blocked = runGuard({
        hookEventName: "PreToolUse",
        cwd: ws,
        conversationId: "normal-chat",
        toolCall: { name: "edit_file", args: { Path: path.join(ws, "live", "a.ts") } },
      });
      assert.equal(blocked.decision, "deny");
      assert.match(blocked.reason, /CHAT_TEAM_CONFLICT/);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("enforces synthetic read-only lease and STOP flag even when active-leases.json does not exist", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-guard-noleases-"));
    const env = { AGY_HARNESS_RUN: "run-init", AGY_HARNESS_TASK: "spec-r1" };
    try {
      fs.mkdirSync(path.join(ws, ".agy-run", "run-init"), { recursive: true });
      // Intentionally do NOT create active-leases.json

      const writeRes = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "write_file", args: { Path: path.join(ws, "src", "index.ts") } },
        },
        env
      );
      assert.equal(writeRes.decision, "deny");

      const cmdRes = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "run_command", args: { CommandLine: "Set-Content a.txt 'hi'" } },
        },
        env
      );
      assert.equal(cmdRes.decision, "deny");
      assert.match(cmdRes.reason, /read-only stage 'spec-r1'/i);

      // Safe read-only command is still allowed
      const readRes = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "run_command", args: { CommandLine: "git status --short" } },
        },
        env
      );
      assert.deepEqual(readRes, {});

      // STOP flag must immediately terminate PreInvocation and deny PreToolUse
      fs.writeFileSync(path.join(ws, ".agy-run", "run-init", "STOP"), "stop", "utf8");
      const preInv = runGuard({ hookEventName: "PreInvocation", cwd: ws }, env);
      assert.equal(preInv.terminationBehavior, "terminate");

      const preToolStop = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "run_command", args: { CommandLine: "git status --short" } },
        },
        env
      );
      assert.equal(preToolStop.decision, "deny");
      assert.match(preToolStop.reason, /stopped by user/i);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("blocks nested shell wrappers, createWriteStream/cpSync, and newline/subexpression command injection", () => {
    const ws = makeWorkspace();
    const env = { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "task-ui" };
    try {
      const blockedCmds = [
        `powershell -Command "Set-Content .env x"`,
        `pwsh -c "Remove-Item src/a.ts"`,
        `cmd /c "del foo.txt"`,
        `bash -c "rm -rf src"`,
        `node -e "require('fs').createWriteStream('a.txt')"`,
        `node -e "require('fs').cpSync('a.ts','b.ts')"`,
      ];
      for (const cmd of blockedCmds) {
        const res = runGuard(
          { hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: cmd } } },
          env
        );
        assert.equal(res.decision, "deny", `Expected deny for: ${cmd}`);
      }

      // allowedCommandPrefixes must reject newline / backtick / subexpression injection
      const leasesPath = path.join(ws, ".agy-run", "active-leases.json");
      const doc = JSON.parse(fs.readFileSync(leasesPath, "utf8"));
      doc.leases[0].allowedCommandPrefixes = ["npm test"];
      fs.writeFileSync(leasesPath, JSON.stringify(doc, null, 2), "utf8");
      for (const cmd of [
        "npm test\nrm -rf src",
        "npm test $(Remove-Item foo.txt)",
        "npm test `rm foo`",
      ]) {
        const res = runGuard(
          { hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: cmd } } },
          env
        );
        assert.equal(res.decision, "deny", `Expected deny for prefix injection: ${cmd}`);
      }
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("blocks outside-workspace writes for synthetic and scoped leases even when allowOutsideWorkspaceFiles is true, and blocks flagged inline writes and encoded PowerShell", () => {
    const ws = makeWorkspace();
    const outsideFile = path.resolve(ws, "..", "outside-harness-test.txt");
    try {
      fs.writeFileSync(
        path.join(ws, ".agy-run", "active-policy.json"),
        JSON.stringify({
          allowWorkspaceFiles: true,
          allowOutsideWorkspaceFiles: true,
          dbAccessMode: "readonly",
        }),
        "utf8"
      );

      // Synthetic read-only lease must deny outside write even when allowOutsideWorkspaceFiles is true
      const synthOutside = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "write_file", args: { Path: outsideFile } },
        },
        { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "spec-r1" }
      );
      assert.equal(synthOutside.decision, "deny");
      assert.match(synthOutside.reason, /read-only stage 'spec-r1'/i);

      // Scoped lease must deny outside write even when allowOutsideWorkspaceFiles is true
      const scopedOutside = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "edit_file", args: { Path: outsideFile } },
        },
        { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "task-ui" }
      );
      assert.equal(scopedOutside.decision, "deny");
      assert.match(scopedOutside.reason, /outside the assigned workspace scope/i);

      // Flagged inline node/python writes and encoded PowerShell must be denied
      const env = { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "task-ui" };
      for (const cmd of [
        `node --input-type=module -e "import fs from 'node:fs'; fs.writeFileSync('a.txt','x')"`,
        `python -u -c "open('a.txt','w').write('x')"`,
        `powershell -EncodedCommand ZQBjAGgAbwAgAGgAaQA=`,
        `pwsh -NoProfile -enc ZQBjAGgAbwAgAGgAaQA=`,
        `iwr -Uri https://example.com/x -OutFile .env`,
        `iwr -Uri https://example.com/x -OutF a.txt`,
        `curl -o../outside.txt https://example.com/x`,
        `wget -Oa.txt https://example.com/x`,
        `Set-Content ~/evil.txt "hi"`,
        `Set-Content "$env:APPDATA/evil.txt" "hi"`,
        `node -e "require('fs').writeFileSync(require('os').homedir()+'/evil.txt','x')"`,
      ]) {
        const res = runGuard(
          { hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: cmd } } },
          env
        );
        assert.equal(res.decision, "deny", `Expected deny for: ${cmd}`);
      }

      // Control-plane files (.agy-run/, .git/) and id_ed25519 / .p12 must be denied inside leases
      for (const protectedPath of [
        path.join(ws, ".agy-run", "active-leases.json"),
        path.join(ws, ".git", "config"),
        path.join(ws, "id_ed25519"),
        path.join(ws, "certs", "client.p12"),
      ]) {
        const res = runGuard(
          {
            hookEventName: "PreToolUse",
            cwd: ws,
            toolCall: { name: "write_file", args: { Path: protectedPath } },
          },
          env
        );
        assert.equal(res.decision, "deny", `Expected deny for protected path: ${protectedPath}`);
      }

      // Solo workspace-wide lease must still allow downloading non-secret asset inside workspace,
      // while blocking download to .env, home dir, or .agy-run/
      const soloLeaseFile = path.join(ws, ".agy-run", "active-leases.json");
      fs.writeFileSync(
        soloLeaseFile,
        JSON.stringify({
          runnerPid: process.pid,
          updatedAt: new Date().toISOString(),
          leases: [
            {
              runId: "run-solo",
              taskId: "t-solo",
              runnerPid: process.pid,
              ownedPaths: ["**"],
              forbiddenPaths: [],
              acquiredAt: Date.now(),
              heartbeatAt: Date.now(),
              expiresAt: Date.now() + 60_000,
            },
          ],
        }),
        "utf8"
      );
      const soloEnv = { AGY_HARNESS_RUN: "run-solo", AGY_HARNESS_TASK: "t-solo" };
      fs.writeFileSync(
        path.join(ws, ".agy-run", "active-policy.json"),
        JSON.stringify({
          allowWorkspaceFiles: true,
          allowOutsideWorkspaceFiles: false,
          dbAccessMode: "readonly",
        }),
        "utf8"
      );
      assert.deepEqual(
        runGuard(
          {
            hookEventName: "PreToolUse",
            cwd: ws,
            toolCall: {
              name: "run_command",
              args: { CommandLine: "iwr -Uri https://example.com/font.ttf -OutFile public/fonts/font.ttf" },
            },
          },
          soloEnv
        ),
        {}
      );
      for (const blockedSoloCmd of [
        `iwr -Uri https://example.com/x -OutFile .env`,
        `curl -o ~/evil.txt https://example.com/x`,
        `Set-Content .agy-run/active-leases.json "{}"`,
        `Set-Content .git/config "[core]"`,
      ]) {
        const res = runGuard(
          { hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: blockedSoloCmd } } },
          soloEnv
        );
        assert.equal(res.decision, "deny", `Expected solo deny for: ${blockedSoloCmd}`);
      }
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("enforces guards for alternate tool argument names (command, file_path, TargetFile)", () => {
    const ws = makeWorkspace();
    const env = { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "task-ui" };
    try {
      const cmdBlocked = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "run_command", args: { command: "npx prisma db push" } },
        },
        env
      );
      assert.equal(cmdBlocked.decision, "deny");

      const snakeBlocked = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "write_file", args: { file_path: path.join(ws, "package.json") } },
        },
        env
      );
      assert.equal(snakeBlocked.decision, "deny");

      const targetBlocked = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "edit_file", args: { TargetFile: path.join(ws, ".env") } },
        },
        env
      );
      assert.equal(targetBlocked.decision, "deny");
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("blocks symlink/junction escapes outside workspace and into forbiddenPaths", () => {
    const ws = makeWorkspace();
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-guard-ext-"));
    const env = { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "task-ui" };
    try {
      const linkType = process.platform === "win32" ? "junction" : "dir";
      fs.mkdirSync(path.join(ws, "src", "ui"), { recursive: true });
      fs.mkdirSync(path.join(ws, "src", "backend"), { recursive: true });

      const outsideLink = path.join(ws, "src", "ui", "ext-link");
      fs.symlinkSync(outsideDir, outsideLink, linkType);
      const extRes = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "write_file", args: { Path: path.join(outsideLink, "evil.txt") } },
        },
        env
      );
      assert.equal(extRes.decision, "deny", "symlink/junction escaping workspace must be denied");

      const internalLink = path.join(ws, "src", "ui", "backend-link");
      fs.symlinkSync(path.join(ws, "src", "backend"), internalLink, linkType);
      const intRes = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "write_file", args: { Path: path.join(internalLink, "api.ts") } },
        },
        env
      );
      assert.equal(intRes.decision, "deny", "symlink/junction pointing into forbiddenPaths must be denied");

      const chatUiLink = path.join(ws, "src", "backend", "ui-link");
      fs.symlinkSync(path.join(ws, "src", "ui"), chatUiLink, linkType);
      const chatRes = runGuard({
        hookEventName: "PreToolUse",
        cwd: ws,
        conversationId: "normal-chat-tab",
        toolCall: { name: "write_file", args: { Path: path.join(chatUiLink, "page.ts") } },
      });
      assert.equal(chatRes.decision, "deny", "Chat tab editing locked UI file via backend junction must be denied");
      assert.match(chatRes.reason, /CHAT_TEAM_CONFLICT/);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("resolves workspace root from subdirectory cwd and tightens git/fs inline write checks while allowing /dev/null", () => {
    const ws = makeWorkspace();
    const env = { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "task-ui" };
    try {
      const subDir = path.join(ws, "src", "ui");
      fs.mkdirSync(subDir, { recursive: true });

      // Relative path from subdir inside ownedPaths is allowed
      assert.deepEqual(
        runGuard(
          {
            hookEventName: "PreToolUse",
            cwd: subDir,
            toolCall: { name: "write_file", args: { Path: "component.ts" } },
          },
          env
        ),
        {}
      );
      // Relative path escaping ownedPaths from subdir is denied
      const escaped = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: subDir,
          toolCall: { name: "write_file", args: { Path: "../../package.json" } },
        },
        env
      );
      assert.equal(escaped.decision, "deny", "subdir cwd must resolve workspace root to find active-leases.json");

      // Mutating git commands and inline fs.rm/fs.openSync are blocked inside Harness lease
      for (const cmd of [
        "git apply patch.diff",
        "git rm src/ui/old.ts",
        "git mv src/ui/a.ts src/ui/b.ts",
        "git stash pop",
        "git stash apply",
        "echo hi > nul.txt",
        "echo hi > $null.bak",
        "echo hi > /dev/null.log",
        `powershell -Command "echo hi > nul.txt"`,
        `node -e "require('fs').rm('x.txt', () => {})"`,
        `node -e "require('fs').openSync('x.txt', 'w')"`,
        `node -e "require('fs').promises.cp('a', 'b')"`,
      ]) {
        const res = runGuard(
          {
            hookEventName: "PreToolUse",
            cwd: ws,
            toolCall: { name: "run_command", args: { CommandLine: cmd } },
          },
          env
        );
        assert.equal(res.decision, "deny", `expected deny for: ${cmd}`);
      }

      // Redirection to /dev/null or NUL and process.stdout.write are allowed
      assert.deepEqual(
        runGuard(
          {
            hookEventName: "PreToolUse",
            cwd: ws,
            toolCall: { name: "run_command", args: { CommandLine: "npm test 2>/dev/null" } },
          },
          env
        ),
        {}
      );
      assert.deepEqual(
        runGuard(
          {
            hookEventName: "PreToolUse",
            cwd: ws,
            toolCall: { name: "run_command", args: { CommandLine: "npm test 2>nul" } },
          },
          env
        ),
        {}
      );
      assert.deepEqual(
        runGuard(
          {
            hookEventName: "PreToolUse",
            cwd: ws,
            toolCall: { name: "run_command", args: { CommandLine: `node -e "process.stdout.write('ok')"` } },
          },
          env
        ),
        {}
      );
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("blocks encoded PowerShell even in readwrite DB mode and blocks outside-workspace writes in solo lease even when allowOutsideWorkspaceFiles is true", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-guard-encoded-solo-"));
    const outsideFile = path.resolve(ws, "..", "outside-solo-test.txt");
    const soloEnv = { AGY_HARNESS_RUN: "run-solo", AGY_HARNESS_TASK: "t-solo" };
    try {
      fs.mkdirSync(path.join(ws, ".agy-run", "run-solo"), { recursive: true });
      fs.writeFileSync(
        path.join(ws, ".agy-run", "active-policy.json"),
        JSON.stringify({
          allowWorkspaceFiles: true,
          allowOutsideWorkspaceFiles: true,
          dbAccessMode: "readwrite",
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
              taskId: "t-solo",
              runnerPid: process.pid,
              ownedPaths: ["**"],
              forbiddenPaths: [],
              expiresAt: Date.now() + 60_000,
            },
          ],
        }),
        "utf8"
      );

      // Encoded PowerShell must be blocked even when dbAccessMode is readwrite and lease is solo workspace-wide
      const encRes = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: {
            name: "run_command",
            args: { CommandLine: "powershell -EncodedCommand ZQBjAGgAbwAgAGgAaQA=" },
          },
        },
        soloEnv
      );
      assert.equal(encRes.decision, "deny");
      assert.match(encRes.reason, /encoded powershell/i);

      // Non-lease encoded PowerShell with readwrite DB mode must also be blocked
      const encNormal = runGuard({
        hookEventName: "PreToolUse",
        cwd: ws,
        conversationId: "normal-chat",
        toolCall: {
          name: "run_command",
          args: { CommandLine: "pwsh -NoProfile -enc ZQBjAGgAbwAgAGgAaQA=" },
        },
      });
      assert.equal(encNormal.decision, "deny");
      assert.match(encNormal.reason, /encoded powershell/i);

      // Solo workspace-wide lease must deny outside-workspace write_file even when allowOutsideWorkspaceFiles is true
      const writeOutside = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "write_file", args: { Path: outsideFile } },
        },
        soloEnv
      );
      assert.equal(writeOutside.decision, "deny");
      assert.match(writeOutside.reason, /outside the assigned workspace scope/i);

      // Solo workspace-wide lease must deny mutating shell command targeting outside workspace even when allowOutsideWorkspaceFiles is true
      const cmdOutside = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "run_command", args: { CommandLine: "Set-Content ../outside-solo-test.txt hi" } },
        },
        soloEnv
      );
      assert.equal(cmdOutside.decision, "deny");
      assert.match(cmdOutside.reason, /outside the workspace/i);

      // Invoke-Expression / iex must be denied unconditionally in both solo lease (readwrite) and normal chat
      for (const dynCmd of [
        `Invoke-Expression "Set-Content .env x"`,
        `iex "echo hi"`,
        `powershell -Command "iex $payload"`,
      ]) {
        const dynSolo = runGuard(
          {
            hookEventName: "PreToolUse",
            cwd: ws,
            toolCall: { name: "run_command", args: { CommandLine: dynCmd } },
          },
          soloEnv
        );
        assert.equal(dynSolo.decision, "deny", `Expected solo deny for: ${dynCmd}`);
        assert.match(dynSolo.reason, /dynamic powershell/i);

        const dynChat = runGuard({
          hookEventName: "PreToolUse",
          cwd: ws,
          conversationId: "normal-chat",
          toolCall: { name: "run_command", args: { CommandLine: dynCmd } },
        });
        assert.equal(dynChat.decision, "deny", `Expected chat deny for: ${dynCmd}`);
        assert.match(dynChat.reason, /dynamic powershell/i);
      }

      // Subdirectory cwd resolution for relative ../ paths in mutating shell commands
      const subDir = path.join(ws, "src", "ui");
      fs.mkdirSync(subDir, { recursive: true });
      const insideRel = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: subDir,
          toolCall: { name: "run_command", args: { CommandLine: "Set-Content ../shared.ts hi" } },
        },
        soloEnv
      );
      assert.deepEqual(insideRel, {}, "relative ../ path staying inside workspace from subdir must be allowed in solo lease");

      const outsideRel = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: subDir,
          toolCall: { name: "run_command", args: { CommandLine: "Set-Content ../../../outside.txt hi" } },
        },
        soloEnv
      );
      assert.equal(outsideRel.decision, "deny", "relative ../../../ path escaping workspace from subdir must be denied");
      assert.match(outsideRel.reason, /outside the workspace/i);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("allows literal delete commands inside Harness lease ownedPaths only when allowFileDelete is enabled, while rejecting variables/wildcards/out-of-scope deletes", () => {
    const ws = makeWorkspace();
    const scopedEnv = { AGY_HARNESS_RUN: "run-1", AGY_HARNESS_TASK: "t-del" };
    try {
      fs.mkdirSync(path.join(ws, "src", "legacy"), { recursive: true });
      fs.writeFileSync(
        path.join(ws, ".agy-run", "active-leases.json"),
        JSON.stringify({
          runnerPid: process.pid,
          leases: [
            {
              runId: "run-1",
              taskId: "t-del",
              runnerPid: process.pid,
              ownedPaths: ["src/legacy/old1.ts", "src/legacy/old2.ts"],
              forbiddenPaths: ["src/legacy/keep.ts"],
              expiresAt: Date.now() + 60_000,
            },
          ],
        }),
        "utf8"
      );

      // Default allowFileDelete=false must deny Remove-Item even on ownedPaths
      fs.writeFileSync(
        path.join(ws, ".agy-run", "active-policy.json"),
        JSON.stringify({
          allowWorkspaceFiles: true,
          allowOutsideWorkspaceFiles: false,
          allowFileEdit: true,
          allowFileDelete: false,
          dbAccessMode: "readonly",
          turboNoQuestion: true,
        }),
        "utf8"
      );
      const deniedByDefault = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "run_command", args: { CommandLine: "Remove-Item -LiteralPath 'src/legacy/old1.ts','src/legacy/old2.ts' -Force" } },
        },
        scopedEnv
      );
      assert.equal(deniedByDefault.decision, "deny");
      assert.match(deniedByDefault.reason, /DELETE/i);

      // When allowFileDelete=true, explicit literal paths inside ownedPaths succeed
      fs.writeFileSync(
        path.join(ws, ".agy-run", "active-policy.json"),
        JSON.stringify({
          allowWorkspaceFiles: true,
          allowOutsideWorkspaceFiles: false,
          allowFileEdit: true,
          allowFileDelete: true,
          dbAccessMode: "readonly",
          turboNoQuestion: true,
        }),
        "utf8"
      );
      const allowedLiteral = runGuard(
        {
          hookEventName: "PreToolUse",
          cwd: ws,
          toolCall: { name: "run_command", args: { CommandLine: "Remove-Item -LiteralPath 'src/legacy/old1.ts','src/legacy/old2.ts' -ErrorAction:SilentlyContinue -Force" } },
        },
        scopedEnv
      );
      assert.deepEqual(allowedLiteral, {});

      // Variables ($d, $l), wildcards, -Recurse, out-of-scope, forbidden, and control-plane deletes stay denied
      for (const badCmd of [
        `$d='src/legacy'; Remove-Item -LiteralPath "$d/old1.ts"`,
        `Remove-Item src/legacy/*.ts`,
        `Remove-Item -LiteralPath 'src/legacy/old1.ts' -Recurse`,
        `Remove-Item -LiteralPath 'src/legacy/keep.ts'`,
        `Remove-Item -LiteralPath 'src/other.ts'`,
        `Remove-Item -LiteralPath '.git/config'`,
      ]) {
        const res = runGuard(
          { hookEventName: "PreToolUse", cwd: ws, toolCall: { name: "run_command", args: { CommandLine: badCmd } } },
          scopedEnv
        );
        assert.equal(res.decision, "deny", `Expected deny for Harness delete: ${badCmd}`);
      }
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
