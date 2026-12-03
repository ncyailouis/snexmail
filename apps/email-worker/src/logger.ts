/**
 * Structured, single-line JSON logging.
 *
 * Cloudflare's log explorer indexes JSON fields, which makes a delivery
 * problem traceable by `mailboxId` or `messageId`. Values are never
 * interpolated into the message itself, and the field set is flat so the logs
 * stay queryable.
 */

export type LogLevel = "info" | "warn" | "error";

export type LogValue = string | number | boolean | null | undefined;

export interface Logger {
  info(event: string, fields?: Record<string, LogValue>): void;
  warn(event: string, fields?: Record<string, LogValue>): void;
  error(event: string, fields?: Record<string, LogValue>): void;
}

function write(level: LogLevel, event: string, fields: Record<string, LogValue>): void {
  const record: Record<string, LogValue> = {
    level,
    event,
    ts: new Date().toISOString(),
  };

  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    record[key] = value;
  }

  const line = JSON.stringify(record);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const consoleLogger: Logger = {
  info: (event, fields = {}) => write("info", event, fields),
  warn: (event, fields = {}) => write("warn", event, fields),
  error: (event, fields = {}) => write("error", event, fields),
};

/** Logger that discards everything; keeps unit tests quiet. */
export const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
