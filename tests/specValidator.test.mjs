import assert from "node:assert/strict";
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

describe("specValidator & DAG scheduling", () => {
  it("validates required spec fields, path existence, and testable acceptance criteria strictly", async () => {
    const { validateSpec, computeSpecHash } = await loadBundledModule(
      "src/orchestrator/specValidator.ts"
    );
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-spec-"));
    try {
      fs.mkdirSync(path.join(ws, "src"), { recursive: true });
      fs.writeFileSync(path.join(ws, "src", "index.ts"), "export {};\n", "utf8");

      const validSpec = {
        runId: "r1",
        version: 1,
        originalRequest: "Add helper",
        interpretation: "Add a utility function",
        goals: ["Add helper"],
        nonGoals: [],
        assumptions: [],
        requirements: [
          {
            id: "R1",
            text: "Create helper",
            priority: "must",
            changeLocations: [
              { path: "src/index.ts", kind: "modify" },
              { path: "src/helper.ts", kind: "create" },
            ],
            acceptance: [{ id: "R1-AC1", how: "command", check: "npm test", expect: "exit 0" }],
          },
        ],
        constraints: ["No prisma"],
        sharedFiles: [],
        openQuestions: [],
      };
      assert.deepEqual(validateSpec(validSpec, ws), []);
      const h1 = computeSpecHash(validSpec);
      assert.match(h1, /^sha256:[0-9a-f]{64}$/);
      assert.equal(computeSpecHash({ ...validSpec, specHash: h1 }), h1);

      const broken = {
        ...validSpec,
        requirements: [
          {
            id: "R1",
            text: "Modify missing file",
            priority: "must",
            changeLocations: [{ path: "src/does-not-exist.ts", kind: "modify" }],
            acceptance: [],
          },
        ],
      };
      const issues = validateSpec(broken, ws);
      assert.ok(issues.some((i) => i.code === "MISSING_MODIFY_TARGET"));
      assert.ok(issues.some((i) => i.code === "MISSING_ACCEPTANCE"));
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("serializes tasks with overlapping ownedPaths into separate waves and detects cycles or unlinked tasks", async () => {
    const { validateAndScheduleDag, filterFindingsWithEvidence } = await loadBundledModule(
      "src/orchestrator/specValidator.ts"
    );
    const spec = {
      runId: "r1",
      version: 1,
      originalRequest: "x",
      interpretation: "x",
      goals: [],
      nonGoals: [],
      assumptions: [],
      requirements: [
        { id: "R1", text: "UI", priority: "must", changeLocations: [], acceptance: [{ id: "A1", how: "command", check: "npm test", expect: "0" }] },
        { id: "R2", text: "API", priority: "must", changeLocations: [], acceptance: [{ id: "A2", how: "command", check: "npm test", expect: "0" }] },
      ],
      constraints: [],
      sharedFiles: [],
      openQuestions: [],
    };

    // t1 と t2 は disjoint -> 同一 wave、t3 は src/ui/** と重複 -> 次 wave へ自動分離
    const dag = {
      runId: "r1",
      tasks: [
        { id: "t1", title: "UI", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: ["src/ui/**"], forbiddenPaths: [], brief: "" },
        { id: "t2", title: "API", role: "worker", requirementIds: ["R2"], dependsOn: [], ownedPaths: ["src/api/**"], forbiddenPaths: [], brief: "" },
        { id: "t3", title: "UI polish", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: ["src/ui/button.ts"], forbiddenPaths: [], brief: "" },
      ],
    };
    const res = validateAndScheduleDag(spec, dag);
    assert.equal(res.valid, true);
    assert.equal(res.waves.length, 2);
    assert.deepEqual(res.waves[0].map((t) => t.id), ["t1", "t2"]);
    assert.deepEqual(res.waves[1].map((t) => t.id), ["t3"]);

    // 循環依存検出
    const cyclic = {
      runId: "r1",
      tasks: [
        { id: "a", title: "A", role: "worker", requirementIds: ["R1"], dependsOn: ["b"], ownedPaths: ["a/**"], forbiddenPaths: [], brief: "" },
        { id: "b", title: "B", role: "worker", requirementIds: ["R2"], dependsOn: ["a"], ownedPaths: ["b/**"], forbiddenPaths: [], brief: "" },
      ],
    };
    const cycRes = validateAndScheduleDag(spec, cyclic);
    assert.equal(cycRes.valid, false);
    assert.ok(cycRes.issues.some((i) => i.code === "CYCLE_DETECTED"));

    // evidence フィルタリング
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ev-"));
    try {
      fs.writeFileSync(path.join(ws, "real.ts"), "const x = 1;\n", "utf8");
      const { kept, dropped } = filterFindingsWithEvidence(
        [
          { id: "1", lens: "logic", severity: "major", file: "real.ts", evidence: "line 1", message: "m", fix: "f" },
          { id: "2", lens: "logic", severity: "major", file: "ghost.ts", evidence: "line 1", message: "m", fix: "f" },
          { id: "3", lens: "logic", severity: "major", file: "real.ts", evidence: "", message: "m", fix: "f" },
        ],
        ws
      );
      assert.equal(kept.length, 1);
      assert.equal(dropped.length, 2);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
