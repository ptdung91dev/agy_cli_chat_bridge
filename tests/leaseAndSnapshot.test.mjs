import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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

describe("LeaseManager & SnapshotManager (Single Working Tree)", () => {
  it("supports exclusive lease acquire, conflict rejection, release, and GlobalBuildMutex serialization", async () => {
    const { LeaseManager, GlobalBuildMutex } = await loadBundledModule(
      "src/orchestrator/leaseManager.ts"
    );
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-lease-"));
    try {
      const lm = new LeaseManager(ws, process.pid);
      assert.equal(lm.acquire({ runId: "r1", taskId: "ui", ownedPaths: ["src/ui/**"] }), true);
      assert.equal(lm.acquire({ runId: "r1", taskId: "ui2", ownedPaths: ["src/ui/page.ts"] }), false);
      assert.equal(lm.acquire({ runId: "r1", taskId: "api", ownedPaths: ["src/api/**"] }), true);

      const persisted = JSON.parse(
        fs.readFileSync(path.join(ws, ".agy-run", "active-leases.json"), "utf8")
      );
      assert.equal(persisted.leases.length, 2);

      lm.release("r1", "ui");
      assert.equal(lm.acquire({ runId: "r1", taskId: "ui2", ownedPaths: ["src/ui/page.ts"] }), true);

      const mutex = new GlobalBuildMutex();
      const order = [];
      await Promise.all([
        mutex.runExclusive(async () => {
          order.push("start1");
          await new Promise((r) => setTimeout(r, 40));
          order.push("end1");
        }),
        mutex.runExclusive(async () => {
          order.push("start2");
          order.push("end2");
        }),
      ]);
      assert.deepEqual(order, ["start1", "end1", "start2", "end2"]);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("pre-image rollback and two-tier audit (unleasedPaths) avoid false positives on parallel workers", async () => {
    const {
      captureWorkspaceManifest,
      auditUnleasedPaths,
      auditWaveDelta,
      capturePreImage,
      rollbackTask,
    } = await loadBundledModule("src/orchestrator/snapshotManager.ts");

    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-snap-"));
    try {
      fs.mkdirSync(path.join(ws, "src", "ui"), { recursive: true });
      fs.mkdirSync(path.join(ws, "src", "api"), { recursive: true });
      fs.writeFileSync(path.join(ws, "src", "ui", "a.ts"), "orig-ui", "utf8");
      fs.writeFileSync(path.join(ws, "src", "api", "b.ts"), "orig-api", "utf8");
      fs.writeFileSync(path.join(ws, "package.json"), "{}", "utf8");

      const before = captureWorkspaceManifest(ws);
      capturePreImage(ws, "r1", "t-ui", ["src/ui/**"]);

      // t-ui と t-api が並列で各自の領域を変更
      fs.writeFileSync(path.join(ws, "src", "ui", "a.ts"), "edited-ui", "utf8");
      fs.writeFileSync(path.join(ws, "src", "ui", "new.ts"), "new-ui", "utf8");
      fs.writeFileSync(path.join(ws, "src", "api", "b.ts"), "edited-api", "utf8");

      const afterParallel = captureWorkspaceManifest(ws);
      const t1Audit = auditUnleasedPaths(before, afterParallel, ["src/ui/**", "src/api/**"]);
      assert.deepEqual(t1Audit.violations, [], "sibling worker edit must NOT trigger false positive");

      // t-ui のみロールバック -> api の変更は保持されること
      const rb = rollbackTask(ws, "r1", "t-ui");
      assert.deepEqual(rb.restored, ["src/ui/a.ts"]);
      assert.deepEqual(rb.deleted, ["src/ui/new.ts"]);
      assert.equal(fs.readFileSync(path.join(ws, "src", "ui", "a.ts"), "utf8"), "orig-ui");
      assert.equal(fs.existsSync(path.join(ws, "src", "ui", "new.ts")), false);
      assert.equal(fs.readFileSync(path.join(ws, "src", "api", "b.ts"), "utf8"), "edited-api");

      // 範囲外ファイル変更は Wave 監査で確実に検出
      fs.writeFileSync(path.join(ws, "package.json"), '{"bad":true}', "utf8");
      const afterLeak = captureWorkspaceManifest(ws);
      const waveAudit = auditWaveDelta(before, afterLeak, ["src/ui/**", "src/api/**"]);
      assert.deepEqual(waveAudit.violations, ["package.json"]);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("solo workspace-wide pre-image rollback restores modified files and deletes new files anywhere", async () => {
    const { capturePreImage, rollbackTask } = await loadBundledModule(
      "src/orchestrator/snapshotManager.ts"
    );
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-snap-solo-"));
    try {
      fs.mkdirSync(path.join(ws, "src", "other"), { recursive: true });
      fs.writeFileSync(path.join(ws, "README.md"), "orig-readme", "utf8");
      fs.writeFileSync(path.join(ws, "src", "other", "mod.ts"), "orig-mod", "utf8");
      const bigAssetPath = path.join(ws, "src", "other", "large.bin");
      fs.writeFileSync(bigAssetPath, Buffer.alloc(5 * 1024 * 1024 + 1024, 1));

      capturePreImage(ws, "r-solo", "solo-task", ["**"]);

      fs.writeFileSync(path.join(ws, "README.md"), "dirty-readme", "utf8");
      fs.writeFileSync(path.join(ws, "src", "other", "mod.ts"), "dirty-mod", "utf8");
      fs.writeFileSync(path.join(ws, "src", "other", "created.ts"), "new-file", "utf8");

      const rb = rollbackTask(ws, "r-solo", "solo-task");
      assert.ok(rb.restored.includes("README.md"));
      assert.ok(rb.restored.includes("src/other/mod.ts"));
      assert.deepEqual(rb.deleted, ["src/other/created.ts"]);
      assert.equal(fs.readFileSync(path.join(ws, "README.md"), "utf8"), "orig-readme");
      assert.equal(fs.readFileSync(path.join(ws, "src", "other", "mod.ts"), "utf8"), "orig-mod");
      assert.equal(fs.existsSync(path.join(ws, "src", "other", "created.ts")), false);
      assert.equal(fs.existsSync(bigAssetPath), true, "pre-existing file > 5 MB must never be deleted on rollback");
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("capturePreImage reuses provided existingManifest accurately", async () => {
    const { captureWorkspaceManifest, capturePreImage, rollbackTask } = await loadBundledModule(
      "src/orchestrator/snapshotManager.ts"
    );
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-snap-reuse-"));
    try {
      fs.mkdirSync(path.join(ws, "src"), { recursive: true });
      fs.writeFileSync(path.join(ws, "src", "a.ts"), "v0", "utf8");

      const manifest = captureWorkspaceManifest(ws);
      // Create a file AFTER manifest capture to prove the passed manifest is actually reused
      fs.writeFileSync(path.join(ws, "src", "late.ts"), "late", "utf8");

      const idx = capturePreImage(ws, "r-reuse", "t1", ["src/**"], manifest);
      assert.deepEqual(idx.existingFiles, ["src/a.ts"]);

      fs.writeFileSync(path.join(ws, "src", "a.ts"), "v1", "utf8");
      const rb = rollbackTask(ws, "r-reuse", "t1");
      assert.deepEqual(rb.restored, ["src/a.ts"]);
      assert.deepEqual(rb.deleted, ["src/late.ts"]);
      assert.equal(fs.readFileSync(path.join(ws, "src", "a.ts"), "utf8"), "v0");
      assert.equal(fs.existsSync(path.join(ws, "src", "late.ts")), false);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("prevents overlapping acquires across two live runner PIDs and preserves foreign leases on flush", async () => {
    const { LeaseManager } = await loadBundledModule("src/orchestrator/leaseManager.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-lease-multipid-"));
    const peer = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { stdio: "ignore" });
    try {
      assert.ok(peer.pid && peer.pid !== process.pid, "peer process must have a distinct live PID");
      const lmA = new LeaseManager(ws, process.pid);
      const lmB = new LeaseManager(ws, peer.pid);

      assert.equal(
        lmA.acquire({ runId: "run-a", taskId: "T1", ownedPaths: ["src/shared/**"] }),
        true
      );
      // Distinct live PID must NOT be allowed to acquire an overlapping path
      assert.equal(
        lmB.acquire({ runId: "run-b", taskId: "T2", ownedPaths: ["src/shared/file.ts"] }),
        false
      );
      // Distinct live PID CAN acquire a disjoint path and must keep run-a's lease on disk
      assert.equal(
        lmB.acquire({ runId: "run-b", taskId: "T2", ownedPaths: ["src/other/**"] }),
        true
      );

      const persisted = JSON.parse(
        fs.readFileSync(path.join(ws, ".agy-run", "active-leases.json"), "utf8")
      );
      const taskIds = persisted.leases.map((l) => `${l.runId}::${l.taskId}`).sort();
      assert.deepEqual(taskIds, ["run-a::T1", "run-b::T2"]);
    } finally {
      try {
        peer.kill();
      } catch {
        // ignore
      }
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("handles case differences in auditUnleasedPaths and sanitizes taskId for snapshot dirs", async () => {
    const { auditUnleasedPaths, capturePreImage, rollbackTask } = await loadBundledModule(
      "src/orchestrator/snapshotManager.ts"
    );
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-snap-case-"));
    try {
      const f = path.join(ws, "src", "App.ts");
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, "v0", "utf8");
      const before = { "src/App.ts": { size: 2, sha256: "aaa" } };
      const after = { "src/App.ts": { size: 2, sha256: "bbb" } };
      const audit = auditUnleasedPaths(before, after, [], new Set(["src/app.ts"]));
      if (process.platform === "win32") {
        assert.deepEqual(audit.violations, []);
      }

      capturePreImage(ws, "r-san", "task/with:bad*id", ["src/**"]);
      fs.writeFileSync(f, "v1", "utf8");
      const rb = rollbackTask(ws, "r-san", "task/with:bad*id");
      assert.deepEqual(rb.restored, ["src/App.ts"]);
      assert.equal(fs.readFileSync(f, "utf8"), "v0");
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("releaseAllForRun cleans stale leases from disk even when in-memory map is empty", async () => {
    const { LeaseManager } = await loadBundledModule("src/orchestrator/leaseManager.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-lease-stale-"));
    try {
      const leasesPath = path.join(ws, ".agy-run", "active-leases.json");
      fs.mkdirSync(path.dirname(leasesPath), { recursive: true });
      fs.writeFileSync(
        leasesPath,
        JSON.stringify({
          runnerPid: process.pid,
          leases: [
            {
              runId: "run-stale",
              taskId: "t1",
              runnerPid: process.pid,
              ownedPaths: ["src/**"],
              forbiddenPaths: [],
              acquiredAt: Date.now() - 1000,
              heartbeatAt: Date.now() - 1000,
              expiresAt: Date.now() + 60_000,
            },
          ],
        }),
        "utf8"
      );

      const lm = new LeaseManager(ws, process.pid);
      lm.releaseAllForRun("run-stale");
      const after = JSON.parse(fs.readFileSync(leasesPath, "utf8"));
      assert.deepEqual(after.leases, []);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("capturePreImage with preserveExisting extends snapshot for newly approved paths without overwriting v0", async () => {
    const { capturePreImage, rollbackTask } = await loadBundledModule(
      "src/orchestrator/snapshotManager.ts"
    );
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-snap-extend-"));
    try {
      const f1 = path.join(ws, "src", "a.ts");
      const f2 = path.join(ws, "src", "extra.ts");
      fs.mkdirSync(path.dirname(f1), { recursive: true });
      fs.writeFileSync(f1, "a-v0", "utf8");
      fs.writeFileSync(f2, "extra-v0", "utf8");

      capturePreImage(ws, "r-ext", "t1", ["src/a.ts"]);
      fs.writeFileSync(f1, "a-v1-dirty", "utf8");

      // Expand ownedPaths after escalation approval with preserveExisting
      const idx = capturePreImage(ws, "r-ext", "t1", ["src/a.ts", "src/extra.ts"], undefined, {
        preserveExisting: true,
      });
      assert.deepEqual(idx.existingFiles, ["src/a.ts", "src/extra.ts"]);
      fs.writeFileSync(f2, "extra-v1-dirty", "utf8");

      const rb = rollbackTask(ws, "r-ext", "t1");
      assert.deepEqual(rb.restored, ["src/a.ts", "src/extra.ts"]);
      assert.equal(fs.readFileSync(f1, "utf8"), "a-v0");
      assert.equal(fs.readFileSync(f2, "utf8"), "extra-v0");

      // Narrower pattern already covered by an existing glob (src/**) must NOT snapshot a newly created file
      const fCreated = path.join(ws, "src", "created-on-try1.ts");
      capturePreImage(ws, "r-ext-glob", "t2", ["src/**"]);
      fs.writeFileSync(fCreated, "created-dirty", "utf8");
      capturePreImage(ws, "r-ext-glob", "t2", ["src/created-on-try1.ts"], undefined, {
        preserveExisting: true,
      });
      const rbGlob = rollbackTask(ws, "r-ext-glob", "t2");
      assert.deepEqual(rbGlob.deleted, ["src/created-on-try1.ts"]);
      assert.equal(fs.existsSync(fCreated), false);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("rollbackTask respects excludePaths so user-dirty files are preserved", async () => {
    const { capturePreImage, rollbackTask } = await loadBundledModule(
      "src/orchestrator/snapshotManager.ts"
    );
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-snap-excl-"));
    try {
      const f1 = path.join(ws, "src", "task.ts");
      const fUser = path.join(ws, "src", "user.ts");
      const fUserNew = path.join(ws, "src", "user-new.ts");
      fs.mkdirSync(path.dirname(f1), { recursive: true });
      fs.writeFileSync(f1, "task-v0", "utf8");
      fs.writeFileSync(fUser, "user-v0", "utf8");

      capturePreImage(ws, "r-excl", "solo", ["**"]);
      fs.writeFileSync(f1, "task-v1", "utf8");
      fs.writeFileSync(fUser, "user-v1", "utf8");
      fs.writeFileSync(fUserNew, "user-created", "utf8");

      const rb = rollbackTask(ws, "r-excl", "solo", new Set(["src/user.ts", "src/user-new.ts"]));
      assert.deepEqual(rb.restored, ["src/task.ts"]);
      assert.deepEqual(rb.deleted, []);
      assert.equal(fs.readFileSync(f1, "utf8"), "task-v0");
      assert.equal(fs.readFileSync(fUser, "utf8"), "user-v1");
      assert.equal(fs.existsSync(fUserNew), true);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("rollbackTask skips copying unchanged files and leaves their mtime intact", async () => {
    const { capturePreImage, rollbackTask } = await loadBundledModule(
      "src/orchestrator/snapshotManager.ts"
    );
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-snap-skip-"));
    try {
      const fChanged = path.join(ws, "src", "changed.ts");
      const fUnchanged = path.join(ws, "src", "unchanged.ts");
      fs.mkdirSync(path.dirname(fChanged), { recursive: true });
      fs.writeFileSync(fChanged, "v0", "utf8");
      fs.writeFileSync(fUnchanged, "same", "utf8");
      const oldTime = new Date(Date.now() - 60_000);
      fs.utimesSync(fUnchanged, oldTime, oldTime);
      const beforeMtime = fs.statSync(fUnchanged).mtimeMs;

      capturePreImage(ws, "r-skip", "t1", ["src/**"]);
      fs.writeFileSync(fChanged, "v1-modified", "utf8");

      const rb = rollbackTask(ws, "r-skip", "t1");
      assert.deepEqual(rb.restored, ["src/changed.ts"]);
      assert.equal(fs.readFileSync(fChanged, "utf8"), "v0");
      assert.equal(fs.statSync(fUnchanged).mtimeMs, beforeMtime, "unchanged file must not be rewritten");
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
