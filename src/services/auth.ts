/**
 * Publish authentication for the ingest sidecar (HTTP auth hook).
 *
 * Registers stay hash-only: the secret is verified with the timing-safe digest
 * comparison in secrets.ts. Publishing needs a valid secret; read/playback and
 * the API stay open, because the viewer HLS URL and the plugin's own API calls
 * carry no credentials.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { errorMessage } from "../utils/error";
import { getStreamLog } from "./stream-log";
import { listUsers, loadStore } from "./store";
import { verifySecret } from "./secrets";

export interface MediamtxAuthBody {
  user?: string;
  password?: string;
  action?: string;
  path?: string;
  protocol?: string;
  query?: string;
  ip?: string;
}

export type MediamtxAuthDecision = { allow: boolean; reason?: string };

/** `?user=<path>&pass=<secret>` appended to a stream key / publish URL. */
export function authQuery(path: string, secret: string): string {
  const params = new URLSearchParams({ user: path, pass: secret });
  return `?${params.toString()}`;
}

export function streamKeyWithAuth(slug: string, path: string, secret: string): string {
  return `${slug}${authQuery(path, secret)}`;
}

function queryParam(query: string | undefined, name: string): string | undefined {
  if (!query) return undefined;
  const raw = query.startsWith("?") ? query.slice(1) : query;
  try {
    return new URLSearchParams(raw).get(name) ?? undefined;
  } catch {
    return undefined;
  }
}

export async function authorizeMediamtx(
  dataPath: string,
  body: MediamtxAuthBody,
): Promise<MediamtxAuthDecision> {
  const action = String(body.action ?? "").toLowerCase();
  // Only publish is gated: viewers open the HLS URL without credentials and
  // the plugin talks to the API without credentials.
  if (action !== "publish") return { allow: true };

  const path = String(body.path ?? "").replace(/^\/+/, "");
  if (!path) return { allow: false, reason: "missing path" };

  let store;
  try {
    store = await loadStore(dataPath);
  } catch (err) {
    return { allow: false, reason: `store unreadable: ${errorMessage(err)}` };
  }
  const registration = listUsers(store).find((entry) => entry.path === path);
  if (!registration) return { allow: false, reason: "unknown path" };
  if (!registration.secretHash) return { allow: false, reason: "no secret" };

  // WebRTC/WHIP hooks send `password: ""` explicitly; fall back to the query
  // string in that case too (RTMP leaves the field undefined).
  const trimmedPassword = String(body.password ?? "").trim();
  const password = trimmedPassword.length > 0 ? trimmedPassword : queryParam(body.query, "pass") ?? "";
  if (!password) return { allow: false, reason: "missing secret" };
  const ok = await verifySecret(password, registration.secretHash);
  return ok ? { allow: true } : { allow: false, reason: "invalid secret" };
}

const MAX_AUTH_BODY_BYTES = 16 * 1024;

/**
 * HTTP handler for the sidecar's auth hook: POST JSON in, 200 allow / 401 deny.
 * Failures are logged with the path so a rejected publisher is diagnosable.
 */
export function createMediamtxAuthHandler(dataPath: string, log?: (message: string) => void) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    let raw = "";
    try {
      for await (const chunk of req) {
        raw += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        if (raw.length > MAX_AUTH_BODY_BYTES) {
          res.statusCode = 413;
          res.end("payload too large");
          return;
        }
      }
    } catch {
      res.statusCode = 400;
      res.end("bad request");
      return;
    }
    let body: MediamtxAuthBody;
    try {
      body = JSON.parse(raw || "{}") as MediamtxAuthBody;
    } catch {
      res.statusCode = 400;
      res.end("invalid json");
      return;
    }
    const decision = await authorizeMediamtx(dataPath, body);
    if (decision.allow) {
      // The auth hook response body is parsed as a JSON object (claims map).
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end("{}");
      return;
    }
    const message = `publish rejected (${decision.reason ?? "denied"}): path=${String(body.path ?? "")} ip=${String(body.ip ?? "")}`;
    log?.(message);
    // Give the streamer a plain-text reason via the stream log of the owner.
    const store = await loadStore(dataPath).catch(() => undefined);
    const owner = store
      ? listUsers(store).find((entry) => entry.path === String(body.path ?? "").replace(/^\/+/, ""))
      : undefined;
    if (owner) {
      const { addStreamLog } = await import("./stream-log");
      addStreamLog(owner.userId, `Publish rejected: ${decision.reason ?? "denied"}. Use the stream key from /castmate-regenerate (it includes the auth parameters).`, true);
    }
    res.statusCode = 401;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: decision.reason ?? "unauthorized" }));
  };
}

/** Used by tests to assert the log is untouched by reads. */
export function _logCount(userId: number): number {
  return getStreamLog(userId).length;
}
