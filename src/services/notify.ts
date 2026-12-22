/**
 * Texte, die CastMate in den Kanal schreibt: Live-Ping und Abschlussbilanz.
 *
 * Übernommen aus stream-with-friends (0.4.2). Rein und ohne Host-Abhängigkeit,
 * damit sie ohne Mock testbar sind. Der Host sanitized den Inhalt als HTML -
 * bewusst schlichte Zeilen ohne Markdown-Sternchen, die als HTML nichts
 * darstellen würden.
 */

/** Dauer als "4m 12s" / "58s" / "1h 3m" - kurz, ohne Millisekunden. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;

  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

/** Live-Ping: wer, welcher Kanal, wie man zuschaut. */
export function buildStartPing(streamerName: string, channelLabel: string): string {
  return (
    `🔴 ${streamerName} started a stream in ${channelLabel} ` +
    `— join the voice channel to watch.`
  );
}

/**
 * Bilanz beim Stop. Wird nur gebaut, wenn wirklich etwas lief - der Aufrufer
 * übergibt die beim Stop ermittelten Zahlen.
 */
export function buildStopSummary(input: {
  streamerName: string;
  durationMs: number;
  peakViewers: number;
  viewerNames?: readonly string[];
}): string {
  const duration = formatDuration(input.durationMs);
  const names = (input.viewerNames ?? []).filter((name) => name.trim().length > 0);
  const who =
    names.length === 0
      ? ""
      : ` Watched by: ${names.slice(0, 8).join(", ")}${names.length > 8 ? ` and ${names.length - 8} more` : ""}.`;
  return `⏹️ ${input.streamerName}'s stream ended after ${duration} — peak ${input.peakViewers} viewer(s).${who}`;
}
