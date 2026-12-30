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

describe("uriHelper", () => {
  it("generates Windows-compatible file:// URIs without extra leading slashes", async () => {
    const { toGeminiResourceUri } = await loadBundledModule("src/acp/uriHelper.ts");

    assert.equal(
      toGeminiResourceUri("src\\acp\\acpClient.ts", "E:\\proj\\src\\acp\\acpClient.ts", "E:\\proj"),
      "file://src/acp/acpClient.ts"
    );

    assert.equal(
      toGeminiResourceUri("", "E:\\external\\notes.md", "E:\\proj"),
      "file://E:/external/notes.md"
    );
  });

  it("builds resource_link, resource (selection), image, and text prompt blocks", async () => {
    const { buildPromptBlocks } = await loadBundledModule("src/acp/uriHelper.ts");

    const blocks = buildPromptBlocks(
      "日本語で説明してください",
      [{ id: "1", name: "shot.png", mimeType: "image/png", data: "AAAA" }],
      [
        {
          id: "f1",
          kind: "file",
          label: "README.md",
          relativePath: "README.md",
          absolutePath: "E:\\proj\\README.md",
        },
        {
          id: "d1",
          kind: "folder",
          label: "src",
          relativePath: "src",
          absolutePath: "E:\\proj\\src",
        },
        {
          id: "s1",
          kind: "selection",
          label: "app.ts:10-12",
          relativePath: "src/app.ts",
          absolutePath: "E:\\proj\\src\\app.ts",
          startLine: 10,
          endLine: 12,
          content: "const x = 1;",
        },
      ],
      "E:\\proj"
    );

    assert.equal(blocks.length, 5);
    assert.deepEqual(blocks[0], {
      type: "resource_link",
      uri: "file://README.md",
      name: "README.md",
      mimeType: "text/markdown",
    });
    assert.deepEqual(blocks[1], {
      type: "resource_link",
      uri: "file://src",
      name: "src",
      mimeType: "inode/directory",
    });
    assert.equal(blocks[2].type, "resource");
    assert.equal(blocks[2].resource.uri, "file://src/app.ts#L10-L12");
    assert.equal(blocks[3].type, "image");
    assert.deepEqual(blocks[4], { type: "text", text: "日本語で説明してください" });
  });

  it("converts embedded PDF (blob) and text file attachments into resource blocks", async () => {
    const { buildPromptBlocks } = await loadBundledModule("src/acp/uriHelper.ts");

    const blocks = buildPromptBlocks(
      "添付ファイルを要約してください",
      [],
      [
        {
          id: "pdf1",
          kind: "embedded",
          label: "report.pdf",
          relativePath: "C:\\temp\\report.pdf",
          absolutePath: "C:\\temp\\report.pdf",
          mimeType: "application/pdf",
          blob: "JVBERi0xLjQK",
        },
        {
          id: "txt1",
          kind: "embedded",
          label: "notes.txt",
          relativePath: "C:\\temp\\notes.txt",
          absolutePath: "C:\\temp\\notes.txt",
          mimeType: "text/plain",
          content: "テストメモ",
        },
      ],
      "E:\\proj"
    );

    assert.equal(blocks.length, 3);
    assert.deepEqual(blocks[0], {
      type: "resource",
      resource: {
        uri: "report.pdf",
        mimeType: "application/pdf",
        blob: "JVBERi0xLjQK",
      },
    });
    assert.deepEqual(blocks[1], {
      type: "resource",
      resource: {
        uri: "notes.txt",
        mimeType: "text/plain",
        text: "テストメモ",
      },
    });
    assert.deepEqual(blocks[2], { type: "text", text: "添付ファイルを要約してください" });
  });

  it("falls back safely on empty/undefined paths or malformed tags without crashing", async () => {
    const { toGeminiResourceUri, buildPromptBlocks } = await loadBundledModule("src/acp/uriHelper.ts");

    assert.equal(toGeminiResourceUri("", "", "E:\\proj"), "file://");
    assert.equal(toGeminiResourceUri("", undefined, "E:\\proj"), "file://");
    assert.equal(toGeminiResourceUri(undefined, undefined, undefined), "file://");

    const blocks = buildPromptBlocks(
      "test",
      [],
      [
        {
          id: "empty1",
          kind: "file",
          label: "",
          relativePath: "",
          absolutePath: "",
        },
        {
          id: "emb-empty",
          kind: "embedded",
          label: "",
          relativePath: "",
          absolutePath: "",
          content: "foo",
        },
      ],
      "E:\\proj"
    );

    assert.equal(blocks.length, 3);
    assert.equal(blocks[0].type, "resource_link");
    assert.equal(blocks[0].uri, "file://");
    assert.equal(blocks[1].type, "resource");
    assert.equal(blocks[1].resource.uri, "file");
    assert.equal(blocks[1].resource.text, "foo");
    assert.deepEqual(blocks[2], { type: "text", text: "test" });
  });
});
