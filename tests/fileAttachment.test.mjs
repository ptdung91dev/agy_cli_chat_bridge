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

describe("fileAttachment", () => {
  it("detects file extensions, MIME types, and binary NUL bytes accurately", async () => {
    const {
      classifyAttachmentKind,
      guessMimeByPathOrType,
      hasBinaryNullBytes,
    } = await loadBundledModule("src/shared/fileAttachment.ts");

    assert.equal(classifyAttachmentKind("shot.png", "image/png"), "image");
    assert.equal(classifyAttachmentKind("spec.PDF", ""), "pdf");
    assert.equal(classifyAttachmentKind("doc", "application/pdf"), "pdf");
    assert.equal(classifyAttachmentKind("notes.md", ""), "text");
    assert.equal(classifyAttachmentKind("archive.zip", ""), "binary_unsupported");

    assert.equal(guessMimeByPathOrType("spec.pdf"), "application/pdf");
    assert.equal(guessMimeByPathOrType("data.json"), "application/json");
    assert.equal(hasBinaryNullBytes(new Uint8Array([0x41, 0x42, 0x43])), false);
    assert.equal(hasBinaryNullBytes(new Uint8Array([0x41, 0x00, 0x43])), true);
  });

  it("readLocalFileAttachment reads PDF, text, folder, and binary attachments properly", async () => {
    const { readLocalFileAttachment } = await loadBundledModule(
      "src/acp/pathInputHelper.ts"
    );

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-attach-test-"));
    try {
      const pdfPath = path.join(tmpDir, "sample.pdf");
      fs.writeFileSync(pdfPath, Buffer.from("%PDF-1.4\nhello", "utf8"));

      const txtPath = path.join(tmpDir, "memo.txt");
      fs.writeFileSync(txtPath, "日本語テスト内容", "utf8");

      const binPath = path.join(tmpDir, "data.txt");
      fs.writeFileSync(binPath, Buffer.from([0x41, 0x00, 0x42]));

      const pdfRes = await readLocalFileAttachment(pdfPath, 5 * 1024 * 1024);
      assert.equal(pdfRes.kind, "tag");
      assert.equal(pdfRes.tag.kind, "embedded");
      assert.equal(pdfRes.tag.mimeType, "application/pdf");
      assert.equal(
        Buffer.from(pdfRes.tag.blob, "base64").toString("utf8"),
        "%PDF-1.4\nhello"
      );

      const txtRes = await readLocalFileAttachment(txtPath, 5 * 1024 * 1024);
      assert.equal(txtRes.kind, "tag");
      assert.equal(txtRes.tag.kind, "embedded");
      assert.equal(txtRes.tag.content, "日本語テスト内容");

      const dirRes = await readLocalFileAttachment(tmpDir, 5 * 1024 * 1024);
      assert.equal(dirRes.kind, "directory");

      const binRes = await readLocalFileAttachment(binPath, 5 * 1024 * 1024);
      assert.equal(binRes.kind, "error");

      // skipFileIfBasenameIn はファイルのみスキップし、同名ディレクトリはスキップしないこと
      const skipNames = new Set(["memo.txt", path.basename(tmpDir).toLowerCase()]);
      const skippedRes = await readLocalFileAttachment(txtPath, 5 * 1024 * 1024, skipNames);
      assert.equal(skippedRes.kind, "skipped");

      const dirNotSkipped = await readLocalFileAttachment(tmpDir, 5 * 1024 * 1024, skipNames);
      assert.equal(dirNotSkipped.kind, "directory");

      const missingRes = await readLocalFileAttachment(
        path.join(tmpDir, "missing.pdf"),
        5 * 1024 * 1024
      );
      assert.equal(missingRes.kind, "error");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
