/**
 * HLS viewer URLs (S3: fullscreen viewer).
 *
 * MediaMTX serves HLS on its own HTTP port (8888 by default) next to the API:
 *
 *   http://<public host>:8888/<path>/index.m3u8
 *
 * The host/port come from the MediaMTX configuration (`publishHost`, plus
 * `MEDIAMTX_HLS_PORT` / `MEDIAMTX_HLS_HOST`) - nothing here is a secret, and
 * the URL of a stream is already public information (it is the stream path).
 *
 * Credits: Inspiration and base infrastructure by Florian Schumann
 * (florian.schumann@mailbox.org).
 */

/** MediaMTX HLS port when neither config nor env says otherwise. */
export const DEFAULT_HLS_PORT = 8888;

export interface HlsUrlOptions {
  /**
   * Public host, optionally with scheme and port:
   * "stream.example.com", "http://stream.example.com:8888".
   */
  host: string;
  /** MediaMTX path, e.g. "live/1-alice" (leading slash allowed). */
  path: string;
  /** HLS port; default 8888. An explicit port in `host` wins. */
  port?: number;
  /** Force https instead of the host scheme (or http). */
  secure?: boolean;
}

/**
 * Escapes one MediaMTX path for use as URL path segments.
 *
 * Each segment is encoded on its own so a slash inside the path stays a
 * separator ("live/1-alice" -> "live/1-alice") while everything that would
 * change the URL structure (#, ?, spaces, non-ASCII) is percent-encoded.
 */
export function hlsPath(path: string): string {
  return path
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/**
 * Builds the HLS playlist URL for one path.
 *
 * Throws on a missing host or path: an empty URL would only produce a silent
 * black video, which is exactly what the viewer must never show.
 */
export function buildHlsUrl({ host, path, port = DEFAULT_HLS_PORT, secure }: HlsUrlOptions): string {
  const encoded = hlsPath(path);
  if (!encoded) throw new Error("cannot build an HLS URL without a stream path");

  const rawHost = host.trim().replace(/\/+$/, "");
  if (!rawHost) throw new Error("cannot build an HLS URL without a MediaMTX host");

  let scheme = secure ? "https" : "http";
  let authority = rawHost;
  const withScheme = /^(https?):\/\/(.+)$/i.exec(rawHost);
  if (withScheme) {
    scheme = secure ? "https" : withScheme[1]!.toLowerCase();
    authority = withScheme[2]!;
  }
  // A path after the host is not part of the HLS base.
  authority = authority.split("/")[0]!;
  // An explicit port in the host is a deliberate override.
  const withPort = /:\d+$/.test(authority) ? authority : `${authority}:${port}`;

  return `${scheme}://${withPort}/${encoded}/index.m3u8`;
}
