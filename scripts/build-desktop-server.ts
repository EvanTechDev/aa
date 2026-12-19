import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const output = resolve(
  import.meta.dir,
  "../src-tauri/binaries/radio-server-x86_64-pc-windows-msvc.exe",
);
await mkdir(dirname(output), { recursive: true });

const result = await Bun.build({
  entrypoints: [resolve(import.meta.dir, "../server/index.ts")],
  minify: true,
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  compile: {
    target: "bun-windows-x64",
    outfile: output,
    autoloadDotenv: false,
    autoloadBunfig: false,
    windows: {
      hideConsole: true,
      title: "播放器本地服务",
      description: "播放器的本地音频与曲库服务",
      publisher: "播放器",
      version: "0.1.0.0",
    },
  },
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  throw new Error("Windows Bun sidecar build failed");
}

console.log(`Windows desktop sidecar built at ${output}`);
