/**
 * Secret generation and verification (S1).
 *
 * A secret is 32 random bytes, base64url encoded (43 chars, no padding), from
 * the platform CSPRNG. Only its SHA-256 hash is ever persisted.
 */

/** Bytes of entropy per secret. 32 > the required 24. */
export const SECRET_BYTES = 32;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Fresh cryptographically random secret (base64url, 43 chars). */
export function generateSecret(): string {
  const bytes = new Uint8Array(SECRET_BYTES);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

/** SHA-256 hex digest of a secret. */
export async function hashSecret(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Constant-time comparison of two hex digests.
 * Lengths always match for SHA-256 hex, but the guard keeps it total.
 */
export function digestEquals(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Checks a presented secret against the stored hash. */
export async function verifySecret(secret: string, storedHash: string | null): Promise<boolean> {
  if (!storedHash) return false;
  return digestEquals(await hashSecret(secret), storedHash);
}
