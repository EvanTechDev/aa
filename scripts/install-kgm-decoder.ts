import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";

interface Artifact {
  url: string;
  sha256: string;
  fileName: string;
}

const ARTIFACTS: Readonly<Record<string, Artifact>> = {
  "win32-x64": {
    url: "https://github.com/ghtz08/kugou-kgm-decoder/releases/download/v0.1.2/kgm-decoder-windows-amd64.exe",
    sha256: "8fd50c8f995d327c16755fd4d355143524cc9eacb6d52cd4e43f633e150da7aa",
    fileName: "kgm-decoder.exe",
  },
  "linux-x64": {
    url: "https://github.com/ghtz08/kugou-kgm-decoder/releases/download/v0.1.2/kgm-decoder-linux-amd64-musl",
    sha256: "8712b3196fc3f23f68f2cc38b762eb555a144c106b6e891a06a6b7684054c04e",
    fileName: "kgm-decoder",
  },
};

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function install(): Promise<void> {
  const platform = process.platform;
  const architecture = process.arch;
  const artifact = ARTIFACTS[`${platform}-${architecture}`];
  if (!artifact) {
    throw new Error(
      `Unsupported platform: ${platform}/${architecture}. The installer supports only Windows x64 and Linux x64. Set KGM_DECODER_PATH to use another compatible binary.`,
    );
  }

  const projectRoot = resolve(import.meta.dir, "..");
  const toolsDir = join(projectRoot, "tools");
  const destination = join(toolsDir, artifact.fileName);
  await mkdir(toolsDir, { recursive: true });

  try {
    const existing = await readFile(destination);
    if (sha256(existing) === artifact.sha256) {
      if (platform === "linux") await chmod(destination, 0o755);
      console.log(`KGM decoder v0.1.2 is already installed at ${destination}`);
      return;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  console.log(`Downloading KGM decoder v0.1.2 for ${platform}/${architecture}...`);
  const response = await fetch(artifact.url, { redirect: "follow" });
  if (!response.ok) {
    throw new Error(`Download failed: HTTP ${response.status} ${response.statusText}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actualHash = sha256(bytes);
  if (actualHash !== artifact.sha256) {
    throw new Error(
      `SHA256 mismatch: expected ${artifact.sha256}, received ${actualHash}. No decoder was installed.`,
    );
  }

  const temporaryPath = join(toolsDir, `.${artifact.fileName}.${randomUUID()}.download`);
  try {
    await writeFile(temporaryPath, bytes, { flag: "wx" });
    if (platform === "linux") await chmod(temporaryPath, 0o755);
    await rm(destination, { force: true });
    await rename(temporaryPath, destination);
  } finally {
    await rm(temporaryPath, { force: true });
  }

  console.log(`Installed and verified KGM decoder v0.1.2 at ${destination}`);
  console.log(`SHA256: ${actualHash}`);
}

try {
  await install();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
