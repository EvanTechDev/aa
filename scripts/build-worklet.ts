import { resolve } from "node:path";

const outputDirectory = resolve(import.meta.dir, "../public/worklets");
const result = await Bun.build({
  entrypoints: [resolve(import.meta.dir, "../src/worklets/broadcast-dsp.ts")],
  outdir: outputDirectory,
  target: "browser",
  format: "esm",
  minify: true,
  sourcemap: "none",
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  throw new Error("Broadcast AudioWorklet build failed");
}

const output = result.outputs.find((artifact) => artifact.kind === "entry-point");
if (!output) throw new Error("Broadcast AudioWorklet entry point was not emitted");
console.log(`Broadcast AudioWorklet built at ${output.path}`);
