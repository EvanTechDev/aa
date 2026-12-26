import { stat } from "node:fs/promises";
import { join, parse, resolve } from "node:path";
import type { DecoderStatus } from "../shared/types.ts";
import { DECODED_AUDIO_EXTENSIONS, DECODER_TIMEOUT_MS } from "./constants.ts";
import { messageFromError } from "./errors.ts";
import { displayFileName, type Logger } from "./logger.ts";

export interface DecodedFile {
  path: string;
  extension: string;
}

export interface KgmDecoder {
  status(): Promise<DecoderStatus>;
  decode(inputPath: string, sourceName?: string): Promise<DecodedFile>;
}

interface KgmDecoderOptions {
  toolsDir: string;
  envPath?: string | undefined;
  platform?: NodeJS.Platform;
  logger?: Logger;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function streamText(
  stream: ReadableStream<Uint8Array> | number | undefined,
): Promise<string> {
  return stream === undefined || typeof stream === "number"
    ? ""
    : new Response(stream).text();
}

export function decodedFileCandidates(inputPath: string): string[] {
  const parsed = parse(inputPath);
  return DECODED_AUDIO_EXTENSIONS.map((extension) =>
    join(parsed.dir, `${parsed.name}${extension}`)
  );
}

export function createKgmDecoder(options: KgmDecoderOptions): KgmDecoder {
  const platform = options.platform ?? process.platform;
  const defaultPath = join(
    options.toolsDir,
    platform === "win32" ? "kgm-decoder.exe" : "kgm-decoder",
  );

  async function locate(): Promise<DecoderStatus> {
    const candidates = options.envPath?.trim()
      ? [resolve(options.envPath.trim()), defaultPath]
      : [defaultPath];
    const uniqueCandidates = [...new Set(candidates)];

    for (const candidate of uniqueCandidates) {
      if (await isFile(candidate)) {
        return {
          available: true,
          path: candidate,
          platform,
          message: "KGM decoder is available",
        };
      }
    }

    return {
      available: false,
      path: null,
      platform,
      message: `KGM decoder not found. Install it with 'bun run setup:kgm' or set KGM_DECODER_PATH. Searched: ${uniqueCandidates.join(", ")}`,
    };
  }

  return {
    status: locate,

    async decode(inputPath: string, sourceName?: string): Promise<DecodedFile> {
      const fileName = displayFileName(sourceName ?? inputPath);
      options.logger?.info("kgm.decodeStarted", { fileName });
      try {
        const decoder = await locate();
        if (!decoder.available || decoder.path === null) {
          throw new Error(decoder.message);
        }

        let processHandle: ReturnType<typeof Bun.spawn>;
        try {
          processHandle = Bun.spawn({
            cmd: [decoder.path, inputPath, "--keep-file"],
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            windowsHide: true,
            timeout: DECODER_TIMEOUT_MS,
            maxBuffer: 4 * 1024 * 1024,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`Unable to start KGM decoder: ${message}`);
        }

        const [exitCode, stdout, stderr] = await Promise.all([
          processHandle.exited,
          streamText(processHandle.stdout),
          streamText(processHandle.stderr),
        ]);
        const diagnostic = (stderr.trim() || stdout.trim()).slice(-2_000);

        if (exitCode !== 0) {
          const reason = processHandle.killed
            ? "decoder timed out or was killed"
            : `decoder exited with code ${exitCode}`;
          throw new Error(`KGM decoding failed: ${reason}${diagnostic ? `: ${diagnostic}` : ""}`);
        }

        const outputs: DecodedFile[] = [];
        for (const candidate of decodedFileCandidates(inputPath)) {
          try {
            const info = await stat(candidate);
            if (info.isFile() && info.size > 0) {
              outputs.push({ path: candidate, extension: parse(candidate).ext });
            }
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        }

        if (outputs.length === 0) {
          throw new Error(
            `KGM decoding failed: no playable output was produced${diagnostic ? `: ${diagnostic}` : ""}`,
          );
        }
        if (outputs.length > 1) {
          throw new Error("KGM decoding failed: multiple output files were produced");
        }
        options.logger?.info("kgm.decodeFinished", {
          fileName,
          format: outputs[0].extension,
        });
        return outputs[0];
      } catch (error) {
        options.logger?.error("kgm.decodeFailed", {
          fileName,
          message: messageFromError(error),
        });
        throw error;
      }
    },
  };
}
