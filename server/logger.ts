export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";
export type LogEventLevel = Exclude<LogLevel, "silent">;
export type LogFields = Record<string, unknown>;
export type LogSink = (line: string) => void;

export interface Logger {
  readonly level: LogLevel;
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

interface LoggerOptions {
  level?: string;
  sink?: LogSink;
  now?: () => Date;
}

const priorities: Record<LogEventLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export function normalizeLogLevel(value: string | undefined): LogLevel {
  const level = value?.trim().toLowerCase();
  return level === "debug" || level === "info" || level === "warn" ||
      level === "error" || level === "silent"
    ? level
    : "info";
}

export function displayFileName(path: string): string {
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? "";
  return name || "(root)";
}

export function redactLogPaths(message: string): string {
  return message.replace(/(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s'"]+/g, (match) => {
    const trailing = /[),.;:]+$/.exec(match)?.[0] ?? "";
    const path = match.slice(0, match.length - trailing.length);
    return `${displayFileName(path)}${trailing}`;
  });
}

function sensitiveKey(key: string): boolean {
  const normalized = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
  return normalized === "body" || normalized.endsWith("requestbody") ||
    normalized.includes("authorization") || normalized.includes("token") ||
    normalized.includes("password") || normalized.includes("secret") ||
    normalized.includes("cookie") || normalized.includes("header") ||
    normalized === "pcm" || normalized === "samples" || normalized === "sampledata";
}

function safeString(value: string): string {
  return value.length > 500 ? `${value.slice(0, 497)}...` : value;
}

function safeValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return safeString(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return safeString(value.message);
  if (Array.isArray(value)) return `[${value.length} items]`;
  if (typeof value !== "object") return undefined;
  if (seen.has(value)) return "[circular]";
  if (depth >= 3) return "[object]";

  seen.add(value);
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value).slice(0, 16)) {
    if (sensitiveKey(key)) continue;
    const nested = safeValue((value as Record<string, unknown>)[key], depth + 1, seen);
    if (nested !== undefined) result[key] = nested;
  }
  seen.delete(value);
  return result;
}

function formatField(value: unknown): string | undefined {
  const safe = safeValue(value, 0, new WeakSet());
  return safe === undefined ? undefined : JSON.stringify(safe);
}

export function formatLogLine(
  timestamp: Date,
  level: LogEventLevel,
  event: string,
  fields: LogFields = {},
): string {
  const parts = [
    `[${timestamp.toISOString()}][${level.toUpperCase()}][${event.replace(/[\r\n]+/g, " ")}]`,
  ];
  for (const [key, value] of Object.entries(fields)) {
    if (sensitiveKey(key)) continue;
    const fieldValue = key === "message" && typeof value === "string"
      ? redactLogPaths(value)
      : value;
    const formatted = formatField(fieldValue);
    if (formatted !== undefined) parts.push(`${key}=${formatted}`);
  }
  return parts.join(" ");
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const level = normalizeLogLevel(options.level ?? process.env.RADIO_LOG_LEVEL);
  const sink = options.sink ?? ((line: string) => console.log(line));
  const now = options.now ?? (() => new Date());
  const threshold = level === "silent" ? Number.POSITIVE_INFINITY : priorities[level];

  function write(eventLevel: LogEventLevel, event: string, fields?: LogFields): void {
    if (priorities[eventLevel] < threshold) return;
    sink(formatLogLine(now(), eventLevel, event, fields));
  }

  return {
    level,
    debug: (event, fields) => write("debug", event, fields),
    info: (event, fields) => write("info", event, fields),
    warn: (event, fields) => write("warn", event, fields),
    error: (event, fields) => write("error", event, fields),
  };
}
