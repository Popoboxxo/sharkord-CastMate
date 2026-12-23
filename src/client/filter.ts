/** Case-insensitive substring filter over stream displayName, path and protocol (UI P1). */
export function filterStreams<T extends { displayName?: string; path?: string; protocol?: string }>(
  streams: T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return streams;
  return streams.filter((s) =>
    [s.displayName, s.path, s.protocol].some((v) => v?.toLowerCase().includes(q)),
  );
}
