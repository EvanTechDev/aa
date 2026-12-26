import { createApplication } from "./app.ts";
import { MAX_REQUEST_BODY_BYTES } from "./constants.ts";
import { errorResponse, messageFromError } from "./errors.ts";
import { createLogger } from "./logger.ts";

function portFromEnvironment(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return 3000;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("PORT must be an integer between 0 and 65535");
  }
  return port;
}

const logger = createLogger();

try {
  const sessionLibrary = process.env.RADIO_SESSION_LIBRARY === "1";
  const app = await createApplication({
    dataDir: process.env.RADIO_DATA_DIR?.trim() || undefined,
    distDir: process.env.RADIO_DIST_DIR?.trim() || undefined,
    toolsDir: process.env.RADIO_TOOLS_DIR?.trim() || undefined,
    sessionLibrary,
    logger,
  });
  const server = Bun.serve({
    hostname: process.env.HOST?.trim() || "127.0.0.1",
    port: portFromEnvironment(process.env.PORT),
    maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
    fetch: app.fetch,
    error: (error) => {
      logger.error("server.error", { message: messageFromError(error) });
      return errorResponse(error);
    },
  });

  logger.info("server.started", {
    url: server.url.toString(),
    dataDir: app.store.dataDir,
    sessionLibrary,
    directFileAccess: sessionLibrary,
  });
} catch (error) {
  logger.error("server.error", {
    phase: "startup",
    message: messageFromError(error),
  });
  process.exitCode = 1;
}
