/**
 * Stream path + slug rules (S1).
 *
 * Every user gets one persistent ingest path of the form
 *
 *   /live/<userId>-<slug>
 *
 * `<userId>` is the stable Sharkord id; `<slug>` is derived from the display
 * name once, at registration, and stored. Renaming the user afterwards does
 * NOT move the path: OBS presets and bookmarks would break otherwise.
 */

/** Ingest mount prefix (MediaMTX path is relative, without the leading slash). */
export const LIVE_PREFIX = "live";

const MAX_SLUG_LENGTH = 32;

/**
 * Turns a display name into a URL/path safe slug.
 *
 * - NFKD, diacritics stripped: "Jürgen" -> "jurgen", "Müller" -> "muller"
 * - Everything that is not [a-z0-9] becomes "-"
 * - Collapsed dashes, trimmed, lowercased, capped at 32 chars
 * - Empty result (e.g. name was only emoji) -> "user"
 */
export function slugify(displayName: string): string {
  const ascii = displayName
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-$/, "");

  return ascii.length > 0 ? ascii : "user";
}

/** The MediaMTX path (no leading slash), as used in the REST API. */
export function buildStreamPath(userId: number, slug: string): string {
  if (!Number.isInteger(userId) || userId < 0) {
    throw new Error(`invalid userId for stream path: ${String(userId)}`);
  }
  const safeSlug = slugify(slug);
  return `${LIVE_PREFIX}/${userId}-${safeSlug}`;
}

/** The path as shown to the user (with the leading slash). */
export function displayPath(path: string): string {
  return path.startsWith("/") ? path : `/${path}`;
}

/** RTMP publish URL for OBS: rtmp://<host>:<port>/<path> */
export function rtmpUrl(host: string, port: number, path: string): string {
  return `rtmp://${host}:${port}/${path.replace(/^\/+/, "")}`;
}

/** SRT publish URL for OBS: srt://<host>:<port>?streamid=publish:<path> */
export function srtUrl(host: string, port: number, path: string): string {
  return `srt://${host}:${port}?streamid=publish:${path.replace(/^\/+/, "")}`;
}

export const DEFAULT_WHIP_PORT = 8889;

/** WHIP ingest URL (MediaMTX WebRTC): http://<host>:<port>/<path>/whip (append user/pass query for auth). */
export function whipUrl(host: string, port: number | undefined, path: string): string {
  return `http://${host}:${port ?? DEFAULT_WHIP_PORT}/${path.replace(/^\/+/, "")}/whip`;
}
