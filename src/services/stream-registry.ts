/**
 * Stream registry (S2).
 *
 * One entry per running stream, keyed by MediaMTX path and grouped by voice
 * channel. Pure in-memory state with no timers and no host access, so limits
 * and isolation are testable without a voice runtime:
 *
 * - a path can only stream once (per owner and overall),
 * - per channel there is a hard cap (`maxStreams`, default 6, CMATE-015),
 * - channels do not see each other's counts.
 *
 * The registry holds handles (ffmpeg pid, voice stream id) but never starts or
 * stops anything itself; that is the stream manager's job.
 *
 * Credits: Inspiration and base infrastructure by Florian Schumann
 * (florian.schumann@mailbox.org).
 */

import type { StreamEntry } from "../types";

/** Default per-channel cap (CMATE-015: 6). */
export const DEFAULT_MAX_STREAMS = 6;

export type AddResult =
  | { ok: true; entry: StreamEntry }
  | { ok: false; reason: "limit" | "duplicate" };

export class StreamRegistry {
  /** path -> entry */
  private streams = new Map<string, StreamEntry>();

  constructor(private readonly limit: () => number = () => DEFAULT_MAX_STREAMS) {}

  /** Effective cap, never below 1 (a typo in a setting must not block all). */
  maxStreams(): number {
    const value = Math.floor(this.limit());
    return Number.isFinite(value) && value >= 1 ? value : DEFAULT_MAX_STREAMS;
  }

  /** Number of streams bridged into one channel. */
  countForChannel(channelId: number): number {
    let n = 0;
    for (const entry of this.streams.values()) if (entry.channelId === channelId) n++;
    return n;
  }

  /** True when the channel is at the configured cap. */
  isFull(channelId: number): boolean {
    return this.countForChannel(channelId) >= this.maxStreams();
  }

  has(path: string): boolean {
    return this.streams.has(path);
  }

  get(path: string): StreamEntry | undefined {
    return this.streams.get(path);
  }

  /** The stream of one user, if they are streaming anywhere. */
  ownerStream(userId: number): StreamEntry | undefined {
    for (const entry of this.streams.values()) if (entry.userId === userId) return entry;
    return undefined;
  }

  /**
   * The caller's entry restricted to one channel.
   *
   * `ownerStream` alone is not enough for a status answer: an entry can survive
   * from a channel the user has left, and then the UI claims a stream in a
   * channel it never reaches. With `channelId` given, only an entry that
   * belongs to that channel counts; `undefined` means "no channel", so nothing
   * matches and the caller reads as offline instead of live somewhere else.
   */
  ownerStreamIn(userId: number, channelId?: number): StreamEntry | undefined {
    if (channelId === undefined) return undefined;
    for (const entry of this.streams.values())
      if (entry.userId === userId && entry.channelId === channelId) return entry;
    return undefined;
  }

  /** All streams in one channel, oldest first. */
  listChannel(channelId: number): StreamEntry[] {
    return [...this.streams.values()]
      .filter((entry) => entry.channelId === channelId)
      .sort((a, b) => a.startedAt - b.startedAt);
  }

  listAll(): StreamEntry[] {
    return [...this.streams.values()].sort((a, b) => a.startedAt - b.startedAt);
  }

  /**
   * Adds a stream. Refuses duplicates (same path, or the same user already
   * streaming) and channels at the cap; never throws.
   */
  add(entry: StreamEntry): AddResult {
    if (this.streams.has(entry.path) || this.ownerStream(entry.userId)) {
      return { ok: false, reason: "duplicate" };
    }
    if (this.isFull(entry.channelId)) {
      return { ok: false, reason: "limit" };
    }
    this.streams.set(entry.path, entry);
    return { ok: true, entry };
  }

  /** Patches a running entry (bridge handles arrive after the add). */
  update(path: string, patch: Partial<Omit<StreamEntry, "path">>): StreamEntry | undefined {
    const entry = this.streams.get(path);
    if (!entry) return undefined;
    const next = { ...entry, ...patch, path };
    this.streams.set(path, next);
    return next;
  }

  /** Removes one stream and returns it, or undefined when unknown. */
  remove(path: string): StreamEntry | undefined {
    const entry = this.streams.get(path);
    if (!entry) return undefined;
    this.streams.delete(path);
    return entry;
  }

  /** Removes every stream of a channel (runtime closed) and returns them. */
  removeChannel(channelId: number): StreamEntry[] {
    const removed = this.listChannel(channelId);
    for (const entry of removed) this.streams.delete(entry.path);
    return removed;
  }

  clear(): void {
    this.streams.clear();
  }
}
