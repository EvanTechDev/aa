import { createApplication } from "./app.ts";
import { MAX_REQUEST_BODY_BYTES } from "./constants.ts";
import { errorResponse } from "./errors.ts";

function portFromEnvironment(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return 3000;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("PORT must be an integer between 0 and 65535");
  }
  return port;
}

const app = await createApplication({
  dataDir: process.env.RADIO_DATA_DIR?.trim() || undefined,
  distDir: process.env.RADIO_DIST_DIR?.trim() || undefined,
  toolsDir: process.env.RADIO_TOOLS_DIR?.trim() || undefined,
  sessionLibrary: process.env.RADIO_SESSION_LIBRARY === "1",
});
const server = Bun.serve({
  hostname: process.env.HOST?.trim() || "127.0.0.1",
  port: portFromEnvironment(process.env.PORT),
  maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
  fetch: app.fetch,
  error: errorResponse,
});

console.log(`Radio player server listening on ${server.url}`);
