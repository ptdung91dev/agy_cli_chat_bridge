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

describe("imeGuard", () => {
  it("blocks Enter submission during CJK IME composition and right after compositionend", async () => {
    const { isImeComposingEnter, shouldSubmitOnEnter } = await loadBundledModule(
      "webview/imeGuard.ts"
    );

    assert.equal(
      isImeComposingEnter(
        { key: "Enter", isComposing: false },
        { isComposing: false, lastCompositionEndAt: 970 },
        1000
      ),
      true
    );

    assert.equal(
      isImeComposingEnter(
        { key: "Enter", isComposing: false },
        { isComposing: false, lastCompositionEndAt: 900 },
        1000
      ),
      false
    );

    assert.equal(
      shouldSubmitOnEnter(
        { key: "Enter", isComposing: true },
        { isComposing: false, lastCompositionEndAt: 0 },
        1000
      ),
      false
    );

    assert.equal(
      shouldSubmitOnEnter(
        { key: "Enter", keyCode: 229 },
        { isComposing: false, lastCompositionEndAt: 0 },
        1000
      ),
      false
    );

    assert.equal(
      shouldSubmitOnEnter(
        { key: "Enter", isComposing: false },
        { isComposing: false, lastCompositionEndAt: 980 },
        1000
      ),
      false
    );

    assert.equal(
      shouldSubmitOnEnter(
        { key: "Enter", shiftKey: true },
        { isComposing: false, lastCompositionEndAt: 0 },
        1000
      ),
      false
    );

    assert.equal(
      shouldSubmitOnEnter(
        { key: "Enter", isComposing: false, shiftKey: false },
        { isComposing: false, lastCompositionEndAt: 500 },
        1000
      ),
      true
    );
  });
});

describe("markdown renderer", () => {
  it("escapes HTML tags to prevent XSS and renders code blocks properly", async () => {
    const { renderMarkdown } = await loadBundledModule("webview/markdown.ts");

    const html = renderMarkdown(
      `Hello <script>alert(1)</script>\n\n[bad](javascript:alert(1)) & [ok](https://example.com)\n\n\`\`\`ts\nconst a = "<b>";\n\`\`\``,
      "Sao chép"
    );

    assert.ok(!html.includes("<script>"));
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert.ok(!html.includes("javascript:alert"));
    assert.ok(html.includes('href="https://example.com"'));
    assert.ok(html.includes('class="code-block"'));
    assert.ok(html.includes("&lt;b&gt;"));
    assert.ok(html.includes("Sao chép"));
  });
});
