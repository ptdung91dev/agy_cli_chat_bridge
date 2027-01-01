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

describe("agy-harness-guard: leases, scope & lifecycle", () => {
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
});
