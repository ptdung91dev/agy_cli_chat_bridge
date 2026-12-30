import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as esbuild from "esbuild";
import path from "node:path";

/** TypeScript ソースをインメモリで ESM バンドルして読み込むヘルパー */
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

describe("GeminiAcpClient", () => {
  it("handles initialize, prompt response, sessionUpdate, cancel notification, and permissionRequest", async () => {
    const { GeminiAcpClient } = await loadBundledModule("src/acp/acpClient.ts");

    // Node 子プロセスによるインラインモック ACP エージェント
    const mockAgentScript = `
      const readline = require("readline");
      const rl = readline.createInterface({ input: process.stdin });
      console.log("Non-JSON startup noise line");
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          console.log(JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } }
          }));
        } else if (msg.method === "session/new") {
          console.log(JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              sessionId: "sess-1",
              models: { availableModels: [{ modelId: "auto", name: "Auto" }], currentModelId: "auto" },
              modes: { availableModes: [{ id: "default", name: "Default" }], currentModeId: "default" }
            }
          }));
        } else if (msg.method === "session/prompt") {
          console.log(JSON.stringify({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "sess-1",
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "こんにちは" } }
            }
          }));
          console.log(JSON.stringify({
            jsonrpc: "2.0",
            id: 999,
            method: "session/request_permission",
            params: {
              sessionId: "sess-1",
              toolCall: { toolCallId: "tc-1", title: "echo 実行", status: "pending" },
              options: [{ optionId: "proceed_once", name: "1回許可", kind: "allow_once" }]
            }
          }));
          global.__pendingPromptId = msg.id;
        } else if (msg.id === 999 && msg.result) {
          console.log(JSON.stringify({
            jsonrpc: "2.0",
            id: global.__pendingPromptId,
            result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }
          }));
        } else if (msg.method === "session/cancel") {
          if (msg.id !== undefined) process.exit(2);
          console.log(JSON.stringify({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "sess-1",
              update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "cancel-ack" } }
            }
          }));
        }
      });
    `;

    const client = new GeminiAcpClient({
      command: process.execPath,
      args: ["-e", mockAgentScript],
      cwd: process.cwd(),
    });

    const logs = [];
    const chunks = [];
    client.on("log", (l) => logs.push(l));
    client.on("sessionUpdate", ({ update }) => {
      if (update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_thought_chunk") {
        chunks.push(update.content.text);
      }
    });
    client.on("permissionRequest", (ev) => {
      client.respondPermission(ev.requestId, {
        outcome: "selected",
        optionId: ev.options[0].optionId,
      });
    });

    await client.start();
    const init = await client.initialize();
    assert.equal(init.protocolVersion, 1);

    const session = await client.newSession(process.cwd());
    assert.equal(session.sessionId, "sess-1");

    const res = await client.prompt("sess-1", [{ type: "text", text: "日本語テスト" }]);
    assert.equal(res.stopReason, "end_turn");
    assert.equal(res.usage.totalTokens, 15);

    client.cancel("sess-1");
    await new Promise((r) => setTimeout(r, 100));

    assert.ok(logs.includes("Non-JSON startup noise line"));
    assert.deepEqual(chunks, ["こんにちは", "cancel-ack"]);

    client.dispose();
  });

  it("rejects all pending requests when the child process exits unexpectedly", async () => {
    const { GeminiAcpClient } = await loadBundledModule("src/acp/acpClient.ts");
    const client = new GeminiAcpClient({
      command: process.execPath,
      args: ["-e", "setTimeout(() => process.exit(1), 40)"],
      cwd: process.cwd(),
    });

    await client.start();
    await assert.rejects(client.initialize(), /exited/);
    client.dispose();
  });

  it("distinguishes [MODE_UPDATE] chunks from normal response text", async () => {
    const { parseModeUpdateChunk } = await loadBundledModule("src/acp/acpClient.ts");
    assert.equal(parseModeUpdateChunk("[MODE_UPDATE] yolo"), "yolo");
    assert.equal(parseModeUpdateChunk("[MODE_UPDATE] autoEdit"), "autoEdit");
    assert.equal(parseModeUpdateChunk("[MODE_UPDATE] default\n"), "default");
    assert.equal(parseModeUpdateChunk("説明: [MODE_UPDATE] yolo について"), null);
    assert.equal(parseModeUpdateChunk("通常の回答テキスト"), null);
  });

  it("forceKillTree terminates the child process tree and rejects pending prompts", async () => {
    const { GeminiAcpClient } = await loadBundledModule("src/acp/acpClient.ts");
    const agentScript = `
      const { spawn } = require("child_process");
      const readline = require("readline");
      const sub = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      console.error("SUB_PID=" + sub.pid);
      const rl = readline.createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }));
        }
      });
    `;

    const client = new GeminiAcpClient({
      command: process.execPath,
      args: ["-e", agentScript],
      cwd: process.cwd(),
    });

    const subPid = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("SUB_PID wait timeout")), 5000);
      client.on("stderr", (txt) => {
        const m = String(txt).match(/SUB_PID=(\d+)/);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      void client.start();
    });

    await client.initialize();
    const pendingPrompt = client.prompt("sess-x", [{ type: "text", text: "hang" }], 10000);
    const assertion = assert.rejects(pendingPrompt, /強制終了/);
    await client.forceKillTree();
    await assertion;
    await new Promise((r) => setTimeout(r, 200));
    assert.throws(() => process.kill(subPid, 0));
  });

  it("loadSession falls back to the argument ID when sessionId is missing and rejects invalid IDs", async () => {
    const { GeminiAcpClient } = await loadBundledModule("src/acp/acpClient.ts");

    const mockAgentScript = `
      const readline = require("readline");
      const rl = readline.createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }));
        } else if (msg.method === "session/load") {
          // 実機 Gemini CLI と同様に sessionId を含まない応答を返す
          console.log(JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              models: { availableModels: [{ modelId: "auto", name: "Auto" }], currentModelId: "auto" },
              modes: { availableModes: [{ id: "default", name: "Default" }], currentModeId: "default" }
            }
          }));
        }
      });
    `;

    const client = new GeminiAcpClient({
      command: process.execPath,
      args: ["-e", mockAgentScript],
      cwd: process.cwd(),
    });

    await client.start();
    await client.initialize();

    await assert.rejects(client.loadSession(undefined, process.cwd()), /セッション ID/);
    const loaded = await client.loadSession("sess-history-42", process.cwd());
    assert.equal(loaded.sessionId, "sess-history-42");
    assert.equal(loaded.models?.currentModelId, "auto");

    await client.forceKillTree();
  });
});
