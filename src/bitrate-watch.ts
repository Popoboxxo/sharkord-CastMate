/**
 * Bitrate ceiling without transcoding: samples the producers' stats on an
 * interval and stops the stream once it stays above the limit for several
 * consecutive checks (keyframes and scene changes spike for a moment).
 */
export const BITRATE_CHECK_MS = 5000;
export const BITRATE_CHECKS_OVER = 3;

export interface BitrateWatchOptions {
  /** Current limit in kbps; <= 0 means no limit. */
  maxKbps: () => number;
  /** Current bitrate in kbps, or undefined when it cannot be read. */
  sample: () => Promise<number | undefined>;
  onOverLimit: (kbps: number, maxKbps: number) => void;
  intervalMs?: number;
  checksOver?: number;
}

export function startBitrateWatch(options: BitrateWatchOptions): { stop: () => void } {
  const intervalMs = options.intervalMs ?? BITRATE_CHECK_MS;
  const checksOverLimit = options.checksOver ?? BITRATE_CHECKS_OVER;
  let over = 0;
  let stopped = false;
  const timer = setInterval(() => {
    void (async () => {
      if (stopped) return;
      const maxKbps = options.maxKbps();
      if (!Number.isFinite(maxKbps) || maxKbps <= 0) {
        over = 0;
        return;
      }
      let kbps: number | undefined;
      try {
        kbps = await options.sample();
      } catch {
        kbps = undefined;
      }
      if (kbps === undefined) {
        over = 0;
        return;
      }
      over = kbps > maxKbps ? over + 1 : 0;
      if (over < checksOverLimit) return;
      stopped = true;
      clearInterval(timer);
      options.onOverLimit(Math.round(kbps), Math.round(maxKbps));
    })();
  }, intervalMs);
  (timer as { unref?: () => void }).unref?.();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
