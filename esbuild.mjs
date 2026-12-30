import * as esbuild from "esbuild";

const isWatch = process.argv.includes("--watch");

/** Extension host (Node.js) build configuration */
const extensionConfig = {
  entryPoints: ["src/extension/extension.ts"],
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node20",
  outfile: "dist/extension.js",
  external: ["vscode"],
  sourcemap: true,
  logLevel: "info",
};

/** Webview UI (browser) build configuration */
const webviewConfig = {
  entryPoints: {
    webview: "webview/main.ts",
    styles: "webview/styles.css",
  },
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  outdir: "dist",
  sourcemap: true,
  logLevel: "info",
};

async function run() {
  if (isWatch) {
    const extCtx = await esbuild.context(extensionConfig);
    const webCtx = await esbuild.context(webviewConfig);
    await Promise.all([extCtx.watch(), webCtx.watch()]);
    console.log("Watching extension and webview builds...");
  } else {
    await Promise.all([
      esbuild.build(extensionConfig),
      esbuild.build(webviewConfig),
    ]);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
