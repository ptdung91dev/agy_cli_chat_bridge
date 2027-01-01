import path from "node:path";
import * as esbuild from "esbuild";

/**
 * Bundle a TypeScript or JavaScript entry file in memory with esbuild and import it as ESM.
 * @param {string} entryRelPath Path to the entry module, relative to the current working directory or absolute.
 * @param {Partial<import("esbuild").BuildOptions>} [overrides] Optional esbuild build options to override defaults.
 * @returns {Promise<any>}
 */
export async function loadBundledModule(entryRelPath, overrides = {}) {
  const result = await esbuild.build({
    entryPoints: [path.resolve(entryRelPath)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "node20",
    ...overrides,
  });
  const code = result.outputFiles[0].text;
  const encoded = Buffer.from(code, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${encoded}`);
}
