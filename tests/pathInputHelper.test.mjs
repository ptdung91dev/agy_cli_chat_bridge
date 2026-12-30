import assert from "node:assert/strict";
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

describe("pathInputHelper", () => {
  it("extracts URI list accurately from text/uri-list and resourceurls", async () => {
    const { parseUriListText, parseResourceUrlsJson } = await loadBundledModule(
      "src/shared/pathUtils.ts"
    );

    const uris = parseUriListText(
      "# comment line\r\nfile:///e:/Code%20projects/app/src/main.ts\n\nfile:///e:/Code%20projects/app/docs\n"
    );
    assert.deepEqual(uris, [
      "file:///e:/Code%20projects/app/src/main.ts",
      "file:///e:/Code%20projects/app/docs",
    ]);

    const resUrls = parseResourceUrlsJson(
      JSON.stringify([
        "file:///e%3A/repo/a.ts",
        { uri: "file:///e%3A/repo/folder" },
      ])
    );
    assert.deepEqual(resUrls, [
      "file:///e%3A/repo/a.ts",
      "file:///e%3A/repo/folder",
    ]);
    assert.deepEqual(parseResourceUrlsJson("invalid json"), []);
  });

  it("formats and deduplicates file:// URIs and raw paths for workspace and external files", async () => {
    const {
      uriOrPathToFsPath,
      resolvePromptPathTokens,
      isImageFilePath,
    } = await loadBundledModule("src/acp/pathInputHelper.ts");

    assert.equal(
      uriOrPathToFsPath("file:///e%3A/Code%20projects/app/test%20file.ts", "win32"),
      process.platform === "win32"
        ? "e:\\Code projects\\app\\test file.ts"
        : "/e:/Code projects/app/test file.ts"
    );
    assert.equal(uriOrPathToFsPath("https://example.com/a.png", "win32"), null);

    const workspaceRoot = path.resolve("e:\\Code projects\\gemini_code_assist_cli");
    const tokens = resolvePromptPathTokens(
      [
        "file:///e:/Code%20projects/gemini_code_assist_cli/src/acp/acpClient.ts",
        "file:///e:/Code%20projects/gemini_code_assist_cli/src/extension",
        "file:///C:/Users/demo/Desktop/my%20notes.txt",
      ],
      [
        path.join(workspaceRoot, "src", "acp", "acpClient.ts"), // 重複チェック
        "D:\\ExternalFolder",
      ],
      workspaceRoot,
      "win32"
    );

    assert.deepEqual(tokens, [
      "src/acp/acpClient.ts",
      "src/extension",
      '"C:/Users/demo/Desktop/my notes.txt"',
      "D:/ExternalFolder",
    ]);

    // workspaceRoot を渡さない場合（フォルダドロップ時）は相対短縮せずフルパスを保持すること
    const fullFolderTokens = resolvePromptPathTokens(
      [],
      ["e:\\Code projects\\app\\src", "D:\\Work\\assets"],
      undefined,
      "win32"
    );
    assert.deepEqual(fullFolderTokens, [
      '"e:/Code projects/app/src"',
      "D:/Work/assets",
    ]);

    assert.equal(isImageFilePath("C:/tmp/screen.PNG"), true);
    assert.equal(isImageFilePath("C:/tmp/notes.txt"), false);
  });

  it("insertPathsIntoPromptText inserts paths at the cursor with proper spacing", async () => {
    const { insertPathsIntoPromptText } = await loadBundledModule(
      "src/shared/pathUtils.ts"
    );

    const emptyRes = insertPathsIntoPromptText("", 0, 0, ["src/main.ts"]);
    assert.equal(emptyRes.nextValue, "src/main.ts ");
    assert.equal(emptyRes.nextCursor, "src/main.ts ".length);

    const midRes = insertPathsIntoPromptText(
      "見てくださいお願いします",
      6,
      6,
      ["src/a.ts", '"C:/my dir/b.txt"']
    );
    assert.equal(
      midRes.nextValue,
      '見てください src/a.ts "C:/my dir/b.txt" お願いします'
    );
  });
});
