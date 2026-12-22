/**
 * Short cooldowns after a stream was ended for a reason the server enforces
 * (bitrate ceiling). The publishing app reconnects by itself, so without a
 * block the same stream would immediately come back and hit the same limit.
 */
export const BLOCK_MS = 60_000;

const blocks = new Map<number, { until: number; message: string }>();

export function blockStream(
  userId: number,
  message: string,
  ms: number = BLOCK_MS,
  now: number = Date.now(),
): void {
  blocks.set(userId, { until: now + ms, message });
}

/** The reason the user cannot stream right now, or undefined. */
export function getStreamBlock(userId: number, now: number = Date.now()): string | undefined {
  const block = blocks.get(userId);
  if (!block) return undefined;
  if (now >= block.until) {
    blocks.delete(userId);
    return undefined;
  }
  return block.message;
}

export function resetStreamBlocks(): void {
  blocks.clear();
}
