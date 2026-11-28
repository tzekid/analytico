import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("../", import.meta.url));
const result = await build({
  absWorkingDir: root,
  entryPoints: ["assets/web/bootstrap.js"],
  bundle: true,
  format: "iife",
  target: ["es2022"],
  minify: true,
  legalComments: "inline",
  define: { "process.env.NODE_ENV": '"production"' },
  write: false,
  banner: { js: "/* Workspace bundle. Regenerate with npm run build:web. UI SDK: Apache-2.0; see vendor/ui-sdk/LICENSE. */" },
});
const output = result.outputFiles[0].contents;
const destination = new URL("../assets/web/app.bundle.js", import.meta.url);
if (process.argv.includes("--check")) {
  if (!Buffer.from(output).equals(await readFile(destination))) {
    throw new Error("Workspace bundle is out of date. Run npm run build:web.");
  }
} else {
  await writeFile(destination, output);
}
console.log(`Workspace: ${output.length} bytes, ${gzipSync(output).length} bytes gzip`);
