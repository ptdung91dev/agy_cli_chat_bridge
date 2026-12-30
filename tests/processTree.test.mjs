import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { describe, it } from "node:test";
import * as esbuild from "esbuild";

async function loadProcessTreeModule() {
  const result = await esbuild.build({
    entryPoints: [path.resolve("src/acp/processTree.ts")],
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

describe("processTree", () => {
  it("parses Windows JSON and POSIX ps outputs to build descendant process trees", async () => {
    const {
      parseWindowsProcessListJson,
      parsePosixPsOutput,
      buildDescendantTree,
      classifyChildProcessRole,
    } = await loadProcessTreeModule();

    const winSingle = parseWindowsProcessListJson(
      JSON.stringify({
        ProcessId: 200,
        ParentProcessId: 100,
        Name: "node.exe",
        CommandLine: "node mcp-server.js",
      })
    );
    assert.equal(winSingle.length, 1);
    assert.equal(winSingle[0].pid, 200);

    const winList = parseWindowsProcessListJson(
      JSON.stringify([
        { ProcessId: 100, ParentProcessId: 1, Name: "node.exe", CommandLine: "gemini.js --acp" },
        { ProcessId: 200, ParentProcessId: 100, Name: "node.exe", CommandLine: "mcp-server.js" },
        { ProcessId: 201, ParentProcessId: 100, Name: "powershell.exe", CommandLine: "Get-Date" },
        { ProcessId: 301, ParentProcessId: 201, Name: "ping.exe", CommandLine: "ping 127.0.0.1" },
        { ProcessId: 999, ParentProcessId: 888, Name: "other.exe", CommandLine: "unrelated" },
      ])
    );

    const tree = buildDescendantTree(100, winList);
    assert.deepEqual(
      tree.map((n) => [n.pid, n.depth]),
      [
        [200, 1],
        [201, 1],
        [301, 2],
      ]
    );

    const baseline = new Set([200]);
    assert.equal(classifyChildProcessRole("node.exe", "mcp-server.js", 200, baseline), "mcp");
    assert.equal(classifyChildProcessRole("powershell.exe", "Get-Date", 201, baseline), "tool");

    const posixList = parsePosixPsOutput(
      "  200 100 node node mcp.js\n  201 200 sh sh -c sleep\n"
    );
    const posixTree = buildDescendantTree(100, posixList);
    assert.deepEqual(
      posixTree.map((n) => [n.pid, n.depth]),
      [
        [200, 1],
        [201, 2],
      ]
    );
  });

  it("validateChildProcessKillTarget allows only tool processes and rejects parent ACP, MCP, and unrelated PIDs", async () => {
    const { validateChildProcessKillTarget } = await loadProcessTreeModule();
    const descendants = [
      { pid: 200, parentPid: 100, name: "node.exe", commandLine: "mcp-server.js", depth: 1 },
      { pid: 201, parentPid: 100, name: "powershell.exe", commandLine: "npm test", depth: 1 },
      { pid: 301, parentPid: 201, name: "node.exe", commandLine: "worker.js", depth: 2 },
    ];
    const baseline = new Set([200]);

    const okTool = validateChildProcessKillTarget(201, 100, descendants, baseline);
    assert.equal(okTool.allowed, true);

    const okChild = validateChildProcessKillTarget(301, 100, descendants, baseline);
    assert.equal(okChild.allowed, true);

    const denyMcp = validateChildProcessKillTarget(200, 100, descendants, baseline);
    assert.equal(denyMcp.allowed, false);
    assert.equal(denyMcp.reasonCode, "mcp_protected");

    const denyParent = validateChildProcessKillTarget(100, 100, descendants, baseline);
    assert.equal(denyParent.allowed, false);
    assert.equal(denyParent.reasonCode, "parent_protected");

    const denyUnknown = validateChildProcessKillTarget(9999, 100, descendants, baseline);
    assert.equal(denyUnknown.allowed, false);
    assert.equal(denyUnknown.reasonCode, "not_found");

    const denyInvalid = validateChildProcessKillTarget(-1, 100, descendants, baseline);
    assert.equal(denyInvalid.allowed, false);
    assert.equal(denyInvalid.reasonCode, "invalid_pid");
  });

  it("killing one of two child processes keeps the parent and the other child alive", async () => {
    const { listDescendantProcesses, killProcessTree } = await loadProcessTreeModule();

    const parentScript = `
      const { spawn } = require("child_process");
      const c1 = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      const c2 = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      console.log("PIDS=" + c1.pid + "," + c2.pid);
      setInterval(() => {}, 1000);
    `;
    const parent = spawn(process.execPath, ["-e", parentScript], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    try {
      const [pid1, pid2] = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("子プロセス起動待機タイムアウト")), 5000);
        let buf = "";
        parent.stdout.on("data", (chunk) => {
          buf += chunk.toString("utf8");
          const m = buf.match(/PIDS=(\d+),(\d+)/);
          if (m) {
            clearTimeout(timer);
            resolve([Number(m[1]), Number(m[2])]);
          }
        });
      });

      const before = await listDescendantProcesses(parent.pid);
      assert.ok(before.some((d) => d.pid === pid1));
      assert.ok(before.some((d) => d.pid === pid2));

      // 子1 のみ独立して終了する
      await killProcessTree(pid1);
      await new Promise((r) => setTimeout(r, 200));

      assert.throws(() => process.kill(pid1, 0));
      // 親と 子2 は生存していること
      assert.doesNotThrow(() => process.kill(parent.pid, 0));
      assert.doesNotThrow(() => process.kill(pid2, 0));
    } finally {
      await killProcessTree(parent.pid);
    }
  });

  it("detects and terminates a spawned parent process tree including children and grandchildren", async () => {
    const { listDescendantProcesses, killProcessTree } = await loadProcessTreeModule();

    // 子プロセスがさらに孫プロセスを起動したまま待機するスクリプト
    const parentScript = `
      const { spawn } = require("child_process");
      const grand = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      console.log("GRAND_PID=" + grand.pid);
      setInterval(() => {}, 1000);
    `;

    const child = spawn(process.execPath, ["-e", parentScript], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    const grandPid = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("孫プロセス起動待機タイムアウト")), 5000);
      let buf = "";
      child.stdout.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        const m = buf.match(/GRAND_PID=(\d+)/);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
    });

    const descendants = await listDescendantProcesses(child.pid);
    assert.ok(
      descendants.some((d) => d.pid === grandPid),
      `孫 PID ${grandPid} が検出されるべき`
    );

    await killProcessTree(child.pid);
    await new Promise((r) => setTimeout(r, 250));

    // 親と孫の双方が OS 上から終了していることを確認する
    assert.throws(() => process.kill(child.pid, 0));
    assert.throws(() => process.kill(grandPid, 0));
  });
});
