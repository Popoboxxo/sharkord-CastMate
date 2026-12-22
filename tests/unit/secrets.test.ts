import { describe, expect, it } from "bun:test";
import { SECRET_BYTES, digestEquals, generateSecret, hashSecret, verifySecret } from "../../src/services/secrets";

describe("generateSecret", () => {
  it("meets the minimum entropy (>= 24 bytes)", () => {
    expect(SECRET_BYTES).toBeGreaterThanOrEqual(24);
  });

  it("is url-safe and long enough", () => {
    const secret = generateSecret();
    expect(secret).toMatch(/^[A-Za-z0-9_-]+$/);
    // 32 bytes base64url = 43 chars
    expect(secret.length).toBe(43);
  });

  it("does not repeat", () => {
    const seen = new Set(Array.from({ length: 50 }, () => generateSecret()));
    expect(seen.size).toBe(50);
  });
});

describe("hashSecret / verifySecret", () => {
  it("hashes deterministically to a sha256 hex digest", async () => {
    const a = await hashSecret("abc");
    const b = await hashSecret("abc");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("accepts the right secret and rejects a wrong one", async () => {
    const secret = generateSecret();
    const hash = await hashSecret(secret);
    expect(await verifySecret(secret, hash)).toBe(true);
    expect(await verifySecret(secret + "x", hash)).toBe(false);
  });

  it("rejects everything when the stored hash is null (revoked)", async () => {
    expect(await verifySecret(generateSecret(), null)).toBe(false);
  });
});

describe("digestEquals", () => {
  it("is false for null on either side", () => {
    expect(digestEquals(null, "a")).toBe(false);
    expect(digestEquals("a", null)).toBe(false);
    expect(digestEquals(null, null)).toBe(false);
  });

  it("compares content, not identity", () => {
    expect(digestEquals("ab", "ab")).toBe(true);
    expect(digestEquals("ab", "ac")).toBe(false);
    expect(digestEquals("ab", "abc")).toBe(false);
  });
});
