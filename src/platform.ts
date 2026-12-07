/**
 * MediaMTX integration (S1, read-only).
 *
 * CastMate never writes the MediaMTX configuration: the ingest server is
 * operated outside the plugin (compose sidecar). The plugin only
 *   - probes the REST API for reachability and active paths,
 *   - inspects the auth configuration it can see and warns when per-path auth
 *     is missing (authMethod internal + user any = everyone may publish).
 */

import type { MediaMtxConfig, MediaMtxPath, MediaMtxPathsResponse, MediaMtxProbe } from "./types";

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
  };
}

function authHeaders(config: MediaMtxConfig): Record<string, string> {
  if (!config.apiUser || !config.apiPass) return {};
  return { Authorization: `Basic ${btoa(`${config.apiUser}:${config.apiPass}`)}` };
}

async function apiGet(config: MediaMtxConfig, apiPath: string): Promise<unknown> {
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
      warnings = [`auth configuration not readable: ${err instanceof Error ? err.message : String(err)}`];
    }

    return { reachable: true, authPerPath: warnings.length === 0, warnings, activePaths };
  } catch (err) {
    return { reachable: false, error: err instanceof Error ? err.message : String(err) };
  }
}
