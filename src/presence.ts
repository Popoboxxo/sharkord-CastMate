/**
 * Zuschauer-Zählung über Anwesenheit im Sprachkanal.
 *
 * Übernommen aus stream-with-friends (0.4.2), weil das die einzige verlässliche
 * Quelle ist: der Host verteilt die Tracks eines externen Streams selbst, ein
 * Plugin-Hook im Consume-Pfad existiert nicht. Was das Plugin sicher weiß, ist,
 * wer im Kanal des Streams anwesend ist - genau das zählt.
 *
 * Regeln (aus stream übernommen und hier festgehalten):
 * - der Streamer selbst ist nie Zuschauer seines eigenen Streams
 * - ein `Set` verhindert Doppelzählung bei Rejoin oder doppeltem Host-Event
 * - der Peak bleibt erhalten, wenn Zuschauer den Kanal verlassen
 * - die Zählung ist pro MediaMTX-Pfad, nicht pro Kanal
 */

export interface PresenceStats {
  /** Aktuell anwesende Zuschauer (ohne den Streamer). */
  viewers: number;
  /** Höchststand seit dem Start des Streams. */
  peakViewers: number;
  /** Unix ms, wann die Zählung begann (= Bridge-Start). */
  startedAt: number;
  /** IDs der aktuell gezählten Zuschauer, aufsteigend. */
  viewerIds: number[];
}

interface Entry {
  viewers: Set<number>;
  peak: number;
  startedAt: number;
}

export class PresenceBook {
  private byPath = new Map<string, Entry>();

  /** Beginnt die Zählung für einen Pfad; vorhandene Anwesende werden gesetzt. */
  track(path: string, streamerId: number, present: readonly number[], startedAt: number): void {
    const existing = this.byPath.get(path);
    const viewers = new Set<number>();
    for (const id of present) {
      if (id !== streamerId) viewers.add(id);
    }
    this.byPath.set(path, {
      viewers,
      peak: Math.max(existing?.peak ?? 0, viewers.size),
      startedAt: existing?.startedAt ?? startedAt,
    });
  }

  has(path: string): boolean {
    return this.byPath.has(path);
  }

  /** Ein Nutzer betritt den Kanal: zählt für jeden Stream dort. */
  addViewer(path: string, userId: number, streamerId: number): void {
    const entry = this.byPath.get(path);
    if (!entry || userId === streamerId) return;
    entry.viewers.add(userId);
    if (entry.viewers.size > entry.peak) entry.peak = entry.viewers.size;
  }

  /** Ein Nutzer verlässt den Kanal: austragen, Peak bleibt. */
  removeViewer(path: string, userId: number): void {
    this.byPath.get(path)?.viewers.delete(userId);
  }

  stats(path: string): PresenceStats | undefined {
    const entry = this.byPath.get(path);
    if (!entry) return undefined;
    return {
      viewers: entry.viewers.size,
      peakViewers: entry.peak,
      startedAt: entry.startedAt,
      viewerIds: Array.from(entry.viewers).sort((a, b) => a - b),
    };
  }

  /** Alle Pfade, für die gerade gezählt wird. */
  paths(): string[] {
    return Array.from(this.byPath.keys());
  }

  drop(path: string): void {
    this.byPath.delete(path);
  }
}
