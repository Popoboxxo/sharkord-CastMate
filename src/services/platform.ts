/**
 * MediaMTX integration (S1, read-only).
 *
 * CastMate never writes the MediaMTX configuration: the ingest server is
 * operated outside the plugin (compose sidecar). The plugin only
 *   - probes the REST API for reachability and active paths,
 *   - inspects the auth configuration it can see and warns when per-path auth
 *     is missing (authMethod internal + user any = everyone may publish).
 */

import type { MediaMtxConfig, MediaMtxPath, MediaMtxPathsResponse, MediaMtxProbe } from "../types";
import { errorMessage } from "../utils/error";

const PROBE_TIMEOUT_MS = 3000;

export function resolveMediaMtxConfig(overrides: Partial<MediaMtxConfig> = {}): MediaMtxConfig {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    ?.env;
  return {
    apiUrl: overrides.apiUrl ?? env?.MEDIAMTX_API_URL ?? "http://127.0.0.1:9997",
    apiUser: overrides.apiUser ?? env?.MEDIAMTX_API_USER,
    apiPass: overrides.apiPass ?? env?.MEDIAMTX_API_PASS,
    publishHost: overrides.publishHost ?? env?.MEDIAMTX_PUBLISH_HOST ?? "127.0.0.1",
    rtmpPort: overrides.rtmpPort ?? Number(env?.MEDIAMTX_RTMP_PORT ?? 1935),
    srtPort: overrides.srtPort ?? Number(env?.MEDIAMTX_SRT_PORT ?? 8890),
    whipPort: overrides.whipPort ?? Number(env?.MEDIAMTX_WHIP_PORT ?? 8889),
    hlsHost: overrides.hlsHost ?? env?.MEDIAMTX_HLS_HOST,
    hlsPort: overrides.hlsPort ?? (env?.MEDIAMTX_HLS_PORT ? Number(env.MEDIAMTX_HLS_PORT) : undefined),
  };
}

function authHeaders(config: MediaMtxConfig): Record<string, string> {
  if (!config.apiUser || !config.apiPass) return {};
  return { Authorization: `Basic ${btoa(`${config.apiUser}:${config.apiPass}`)}` };
}

export async function apiGet(config: MediaMtxConfig, apiPath: string): Promise<unknown> {
  const url = `${config.apiUrl.replace(/\/+$/, "")}${apiPath}`;
  const res = await fetch(url, {
    headers: authHeaders(config),
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`GET ${apiPath} -> HTTP ${res.status}`);
  return res.json();
}

/**
 * Known MediaMTX auth settings returned by GET /v3/config/global/get.
 * Only the fields we read are typed.
 */
export interface MediaMtxGlobalConfig {
  authMethod?: string;
  authHTTPAddress?: string;
  authInternalUsers?: Array<{
    user?: string;
    pass?: string;
    ips?: string[];
    permissions?: Array<{ action?: string; path?: string }>;
  }>;
}

/**
 * Derives warnings from the global config:
 * - `authMethod: internal` + an entry `user: any` (publish) means anyone who
 *   reaches the ingest may publish on ANY path, including other users'.
 * - `authMethod` other than internal means the plugin cannot judge per-path
 *   auth from here; say so instead of pretending it is fine.
 */
export function analyzeAuthConfig(config: MediaMtxGlobalConfig): string[] {
  const warnings: string[] = [];
  const method = config.authMethod ?? "internal";
  if (method === "http") {
    // The plugin's own hook is the auth authority: per-path secrets verified
    // against stored hashes, other actions excluded.
    const address = String(config.authHTTPAddress ?? "");
    if (!address.includes("/mediamtx-auth")) {
      warnings.push(
        `authMethod is "http" but the auth address does not point at the plugin hook (${address || "unset"})`,
      );
    }
    return warnings;
  }
  if (method !== "internal") {
    warnings.push(
      `authMethod is "${method}" - per-path auth cannot be verified from the plugin`,
    );
    return warnings;
  }
  const users = config.authInternalUsers ?? [];
  const anyone = users.filter((u) => (u.user ?? "") === "any" || (u.user ?? "") === "");
  const publishAnywhere = anyone.some((u) =>
    (u.permissions ?? []).some((p) => (p.action ?? "publish") === "publish" && (p.path ?? "") === ""),
  );
  if (publishAnywhere || anyone.length > 0) {
    warnings.push(
      "MediaMTX: authMethod internal + user any - everyone may publish on every path (no per-path auth)",
    );
  }
  return warnings;
}

/**
 * Probes MediaMTX. Never throws: an unreachable server is a normal result.
 */
export async function probeMediaMtx(
  config: MediaMtxConfig,
  registeredPaths: string[] = [],
): Promise<MediaMtxProbe> {
  try {
    const paths = (await apiGet(config, "/v3/paths/list")) as MediaMtxPathsResponse;
    const activePaths = (paths.items ?? [])
      .filter((p: MediaMtxPath) => p.ready !== false)
      .map((p) => p.name)
      .filter((name) => registeredPaths.length === 0 || registeredPaths.includes(name));

    let warnings: string[] = [];
    try {
      const global = (await apiGet(config, "/v3/config/global/get")) as MediaMtxGlobalConfig;
      warnings = analyzeAuthConfig(global);
    } catch (err) {
      warnings = [`auth configuration not readable: ${errorMessage(err)}`];
    }

    return { reachable: true, authPerPath: warnings.length === 0, warnings, activePaths };
  } catch (err) {
    return { reachable: false, error: errorMessage(err) };
  }
}

/**
 * Reads every active publisher path from MediaMTX (S2).
 *
 * Only paths that are ready count as live; a path configured in the file but
 * idle is not a stream. Never throws: an unreachable MediaMTX is an empty list
 * plus an error string, so the polling loop can log it and keep running
 * (CMATE-026).
 */
export async function listActivePaths(
  config: MediaMtxConfig,
): Promise<{ paths: MediaMtxPath[]; error?: string }> {
  try {
    const response = (await apiGet(config, "/v3/paths/list")) as MediaMtxPathsResponse;
    const paths = (response.items ?? []).filter(
      (p) => p.ready === true && hasSource(p.source),
    );
    return { paths };
  } catch (err) {
    return { paths: [], error: errorMessage(err) };
  }
}

/**
 * True when the path reports a source at all.
 *
 * `ready === true` already means "a source is available" (MediaMTX docs), so
 * this only guards against a half-filled answer. It deliberately does **not**
 * compare against the literal "publisher": 1.x sends `{type:"rtmpConn",…}`,
 * and the old string comparison turned a running ingest into "nothing here".
 */
function hasSource(source: MediaMtxPath["source"]): boolean {
  if (source === null || source === undefined) return false;
  if (typeof source === "string") return source.length > 0;
  return typeof source.type === "string" && source.type.length > 0;
}

/**
 * Flips `runOnDemand` off for one path through the API so a publisher's
 * connection is not dropped on reconfiguration.
 *
 * MediaMTX applies runtime patches per path (PATCH /v3/config/paths/patch/
 * <name>). Never throws: returns the error message instead, and the caller
 * only logs it (CMATE-026).
 */
export async function patchPathConfig(
  config: MediaMtxConfig,
  pathName: string,
  values: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const url = `${config.apiUrl.replace(/\/+$/, "")}/v3/config/paths/patch/${encodeURIComponent(pathName)}`;
  try {
    const res = await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...authHeaders(config) },
      body: JSON.stringify(values),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, error: `PATCH ${pathName} -> HTTP ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/**
 * Drops active publisher connections on a path (RTMP/SRT/RTSP/WebRTC).
 * Used when a secret is rotated: the old URL has to stop working immediately,
 * not only for new connections. Best-effort: unavailable endpoints are skipped.
 */
export async function kickActiveConnections(
  config: MediaMtxConfig,
  path: string,
): Promise<{ kicked: number; error?: string }> {
  const base = config.apiUrl.replace(/\/$/, "");
  const wanted = path.replace(/^\/+/, "");
  let kicked = 0;
  for (const kind of ["rtmpconns", "srtconns", "rtspconns", "webrtcsessions"]) {
    try {
      const res = await fetch(`${base}/v3/${kind}/list`, { headers: authHeaders(config) });
      if (!res.ok) continue;
      const data = (await res.json()) as { items?: Array<{ id?: string; path?: string }> };
      for (const item of data.items ?? []) {
        const itemPath = String(item.path ?? "").replace(/^\/+/, "");
        if (itemPath !== wanted || !item.id) continue;
        const kick = await fetch(`${base}/v3/${kind}/kick/${encodeURIComponent(item.id)}`, {
          method: "POST",
          headers: authHeaders(config),
        });
        if (kick.ok) kicked++;
      }
    } catch {
      // endpoint missing on this MediaMTX version: nothing to kick here
    }
  }
  return { kicked };
}
