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

describe("Team AI run attachments", () => {
  it("materializeRunAttachments writes images and embedded files safely and preserves workspace refs", async () => {
    const { materializeRunAttachments } = await loadBundledModule(
      "src/orchestrator/dagScheduler.ts"
    );
    const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-team-att-"));
    try {
      const pngBytes = Buffer.from("fake-png-content", "utf8");
      const pdfBytes = Buffer.from("%PDF-1.4 fake", "utf8");

      const refs = materializeRunAttachments(
        runDir,
        [
          {
            id: "img-1",
            name: "../../evil\\screen shot?.png",
            mimeType: "image/png",
            data: pngBytes.toString("base64"),
          },
          {
            id: "img-2",
            name: "",
            mimeType: "image/jpeg",
            data: `data:image/jpeg;base64,${pngBytes.toString("base64")}`,
          },
        ],
        [
          {
            id: "tag-pdf",
            kind: "embedded",
            label: "../spec doc.pdf",
            relativePath: "spec doc.pdf",
            absolutePath: "",
            mimeType: "application/pdf",
            blob: pdfBytes.toString("base64"),
          },
          {
            id: "tag-txt",
            kind: "embedded",
            label: "notes.md",
            relativePath: "notes.md",
            absolutePath: "",
            mimeType: "text/markdown",
            content: "hello team",
          },
          {
            id: "tag-sel",
            kind: "selection",
            label: "app.ts",
            relativePath: "src/app.ts",
            absolutePath: "C:/repo/src/app.ts",
            startLine: 10,
            endLine: 25,
          },
          {
            id: "tag-sel-inline",
            kind: "selection",
            label: "snippet.ts",
            relativePath: "snippet.ts",
            absolutePath: "",
            content: "const x = 1;",
          },
          {
            id: "tag-file",
            kind: "file",
            label: "README.md",
            relativePath: "README.md",
            absolutePath: "C:/repo/README.md",
          },
        ]
      );

      assert.equal(refs.length, 7);
      const attachDir = path.resolve(runDir, "attachments");

      // Image 1: path traversal stripped & content matches
      assert.equal(refs[0].kind, "image");
      assert.ok(refs[0].path.startsWith(attachDir + path.sep));
      assert.ok(refs[0].path.endsWith(".png"));
      assert.equal(fs.readFileSync(refs[0].path, "utf8"), "fake-png-content");

      // Image 2: mime fallback extension .jpg & data URL prefix stripped
      assert.equal(refs[1].kind, "image");
      assert.ok(refs[1].path.startsWith(attachDir + path.sep));
      assert.ok(refs[1].path.endsWith(".jpg"));
      assert.equal(fs.readFileSync(refs[1].path, "utf8"), "fake-png-content");

      // Embedded PDF
      assert.equal(refs[2].kind, "embedded");
      assert.ok(refs[2].path.startsWith(attachDir + path.sep));
      assert.ok(refs[2].path.endsWith(".pdf"));
      assert.equal(fs.readFileSync(refs[2].path, "utf8"), "%PDF-1.4 fake");

      // Embedded text
      assert.equal(refs[3].kind, "embedded");
      assert.equal(fs.readFileSync(refs[3].path, "utf8"), "hello team");

      // Workspace selection keeps absolutePath and line range note
      assert.equal(refs[4].kind, "selection");
      assert.equal(refs[4].path, "C:/repo/src/app.ts");
      assert.equal(refs[4].note, "lines 10-25");

      // Inline selection without absolutePath materialized
      assert.equal(refs[5].kind, "selection");
      assert.ok(refs[5].path.startsWith(attachDir + path.sep));
      assert.equal(fs.readFileSync(refs[5].path, "utf8"), "const x = 1;");

      // Workspace file reference preserved
      assert.equal(refs[6].kind, "file");
      assert.equal(refs[6].path, "C:/repo/README.md");

      // Empty inputs return [] and do not create attachments dir
      const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-team-att-empty-"));
      try {
        assert.deepEqual(materializeRunAttachments(emptyDir, [], []), []);
        assert.equal(fs.existsSync(path.join(emptyDir, "attachments")), false);
      } finally {
        fs.rmSync(emptyDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  });

  it("formatRunAttachmentsBlock formats paths and returns empty string when empty", async () => {
    const { formatRunAttachmentsBlock } = await loadBundledModule(
      "src/orchestrator/dagScheduler.ts"
    );
    assert.equal(formatRunAttachmentsBlock([]), "");
    assert.equal(formatRunAttachmentsBlock(undefined), "");

    const block = formatRunAttachmentsBlock([
      {
        kind: "image",
        name: "bug.png",
        path: "C:/ws/.agy-run/run-1/attachments/01-bug.png",
        mimeType: "image/png",
      },
      {
        kind: "selection",
        name: "app.ts",
        path: "C:/ws/src/app.ts",
        note: "lines 1-10",
      },
    ]);
    assert.match(block, /read_file/);
    assert.match(block, /\[image\] bug\.png -> C:\/ws\/\.agy-run\/run-1\/attachments\/01-bug\.png/);
    assert.match(block, /\[selection\] app\.ts \(lines 1-10\) -> C:\/ws\/src\/app\.ts/);
  });

  it("Team AI tab keeps attachment tray and attach menu visible and forwards attachments on submit", () => {
    const css = fs.readFileSync(path.resolve("webview/styles.css"), "utf8");
    const mainTs = fs.readFileSync(path.resolve("webview/main.ts"), "utf8");

    assert.doesNotMatch(css, /\.app-shell\.is-team-tab\s+#attachmentTray/);
    assert.doesNotMatch(css, /\.app-shell\.is-team-tab\s+\.attach-menu-wrap/);
    assert.doesNotMatch(mainTs, /querySelector<HTMLElement>\("\.attach-menu-wrap"\)\?\.classList\.toggle\("hidden",\s*isHarness\)/);
    assert.match(
      mainTs,
      /type:\s*"orchestratorStartRun",\s*prompt:\s*trimmed,\s*images:\s*pendingImages,\s*tags:\s*pendingTags/
    );
    // Attachment validation errors must route through showActiveTabNotice so they remain visible in Team AI
    assert.match(mainTs, /function showActiveTabNotice\(/);
    assert.match(mainTs, /showActiveTabNotice\(\s*t\(getUiLocale\(\),\s*"folderEmbedError"\)/);
  });

  it("materializeRunAttachments aligns saved extension with MIME type for re-encoded images", async () => {
    const { materializeRunAttachments } = await loadBundledModule(
      "src/orchestrator/dagScheduler.ts"
    );
    const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-team-att-mime-"));
    try {
      const refs = materializeRunAttachments(runDir, [
        {
          id: "img-reenc",
          name: "large-capture.png",
          mimeType: "image/jpeg",
          data: Buffer.from("fake-jpeg", "utf8").toString("base64"),
        },
        {
          id: "img-jpeg",
          name: "photo.jpeg",
          mimeType: "image/jpeg",
          data: Buffer.from("fake-jpeg-2", "utf8").toString("base64"),
        },
      ]);
      assert.equal(refs.length, 2);
      assert.ok(refs[0].path.endsWith(".jpg"), `expected .jpg, got ${refs[0].path}`);
      assert.ok(refs[1].path.endsWith(".jpeg"), `expected .jpeg, got ${refs[1].path}`);
    } finally {
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  });

  it("DagScheduler.startNewRun rejects empty request when all attachments are invalid/empty and cleans up runDir", async () => {
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-team-att-reject-"));
    try {
      const sched = new DagScheduler({ workspaceRoot: ws });
      await assert.rejects(
        () =>
          sched.startNewRun("   ", [
            { id: "bad", name: "empty.png", mimeType: "image/png", data: "   " },
          ]),
        /valid image\/file/i
      );
      const runBase = path.join(ws, ".agy-run");
      const entries = fs.existsSync(runBase) ? fs.readdirSync(runBase) : [];
      assert.deepEqual(entries, [], "empty run directory should be cleaned up");
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
