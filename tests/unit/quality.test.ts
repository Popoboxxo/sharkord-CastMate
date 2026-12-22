import { describe, expect, it } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_QUALITY, QUALITY_PRESETS, describeQuality, getQuality, handleQuality, normalizeQuality, qualityAdvice, setQuality } from "../../src/services/quality";

describe("Qualitätswahl", () => {
  it("normalisiert Aliase und lehnt Unbekanntes ab", () => {
    expect(normalizeQuality("hoch")).toBe("hoch");
    expect(normalizeQuality("HIGH")).toBe("hoch");
    expect(normalizeQuality(" mittel ")).toBe("mittel");
    expect(normalizeQuality("low")).toBe("niedrig");
    expect(normalizeQuality("ultra")).toBeUndefined();
    expect(normalizeQuality(undefined)).toBeUndefined();
    expect(DEFAULT_QUALITY).toBe("mittel");
  });

  it("Presets sind absteigend (hoch > mittel > niedrig)", () => {
    const [h, m, l] = [QUALITY_PRESETS.hoch, QUALITY_PRESETS.mittel, QUALITY_PRESETS.niedrig];
    expect(h.videoBitrateKbps).toBeGreaterThan(m.videoBitrateKbps);
    expect(m.videoBitrateKbps).toBeGreaterThan(l.videoBitrateKbps);
    expect(describeQuality("mittel")).toContain("1280x720@60");
    expect(qualityAdvice("hoch")).toContain("1920x1080");
    expect(qualityAdvice("hoch")).toContain("6000");
  });

  it("setzt und liest das Preset pro User", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "cmate-q-"));
    expect(await getQuality(dir, 7)).toBeUndefined();
    await setQuality(dir, 7, "hoch");
    await setQuality(dir, 8, "niedrig");
    expect(await getQuality(dir, 7)).toBe("hoch");
    expect(await getQuality(dir, 8)).toBe("niedrig");
    const reply = await handleQuality(dir, 7, "mittel");
    expect(reply).toContain("Quality preset: mittel");
    expect(await getQuality(dir, 7)).toBe("mittel");
  });

  it("ohne Argument: Übersicht mit aktuellem Preset markiert", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "cmate-q-"));
    const out = await handleQuality(dir, 7);
    expect(out).toContain("default");
    expect(out).toMatch(/→ mittel:/);
    expect(out).toContain("hoch:");
    expect(out).toContain("niedrig:");
    expect(await handleQuality(dir, 7, "ultra")).toContain("Unknown quality preset");
  });
});
