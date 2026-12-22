/**
 * Per-user stream log (last 50 entries). The streaming app only shows a
 * generic connection error, so the real reason lives here: shown in the
 * plugin UI and via /castmate-log. Consecutive identical messages are
 * counted instead of repeated (a reconnecting app retries the same failure).
 */
export interface StreamLogEntry {
  at: number;
  message: string;
  isError: boolean;
  count: number;
}

export const MAX_LOG_ENTRIES = 50;

const logs = new Map<number, StreamLogEntry[]>();

export function addStreamLog(
  userId: number,
  message: string,
  isError = false,
  now: number = Date.now(),
): void {
  const text = String(message ?? "").trim();
  if (!text) return;
  const log = logs.get(userId) ?? [];
  const newest = log[0];
  if (newest && newest.message === text && newest.isError === isError) {
    log[0] = { ...newest, at: now, count: newest.count + 1 };
  } else {
    log.unshift({ at: now, message: text, isError, count: 1 });
    if (log.length > MAX_LOG_ENTRIES) log.length = MAX_LOG_ENTRIES;
  }
  logs.set(userId, log);
}

/** Newest first; a copy so callers cannot mutate the buffer. */
export function getStreamLog(userId: number): StreamLogEntry[] {
  return (logs.get(userId) ?? []).map((entry) => ({ ...entry }));
}

export function clearStreamLog(userId: number): void {
  logs.delete(userId);
}

export function resetStreamLogs(): void {
  logs.clear();
}
