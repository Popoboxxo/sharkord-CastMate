/**
 * Qualitätswahl (Publisher-Seite): jeder Streamer wählt ein Preset, das
 * Streams-Liste/Karte und `/castmate-quality` als OBS-Empfehlung anzeigen.
 * Kein serverseitiges Transcoding - MediaMTX reicht durch, was OBS schickt.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export type QualityPreset = "hoch" | "mittel" | "niedrig";
export const DEFAULT_QUALITY: QualityPreset = "mittel";

export interface QualityValues {
  width: number;
  height: number;
  fps: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  note: string;
}

export const QUALITY_PRESETS: Record<QualityPreset, QualityValues> = {
  hoch: { width: 1920, height: 1080, fps: 60, videoBitrateKbps: 6000, audioBitrateKbps: 160, note: "scharf, braucht stabile Upload-Leitung" },
  mittel: { width: 1280, height: 720, fps: 60, videoBitrateKbps: 3500, audioBitrateKbps: 160, note: "guter Kompromiss" },
  niedrig: { width: 960, height: 540, fps: 30, videoBitrateKbps: 1800, audioBitrateKbps: 128, note: "für schwache Leitungen / Mobil" },
};

const ALIASES: Record<string, QualityPreset> = {
  hoch: "hoch", high: "hoch", "1": "hoch",
  mittel: "mittel", medium: "mittel", "2": "mittel", normal: "mittel",
  niedrig: "niedrig", low: "niedrig", "3": "niedrig",
};

export function normalizeQuality(input: unknown): QualityPreset | undefined {
  const key = String(input ?? "").trim().toLowerCase();
  return ALIASES[key];
}

function qualityFile(dataPath: string): string {
  return path.join(dataPath, "quality.json");
}

async function loadAll(dataPath: string): Promise<Record<string, QualityPreset>> {
  try {
    const raw = JSON.parse(await readFile(qualityFile(dataPath), "utf8")) as Record<string, unknown>;
    const out: Record<string, QualityPreset> = {};
    for (const [userId, value] of Object.entries(raw ?? {})) {
      const preset = normalizeQuality(value);
      if (preset) out[userId] = preset;
    }
    return out;
  } catch {
    return {};
  }
}

/** Preset eines Users (ohne Eintrag = undefined, Default gilt beim Anzeigen). */
export async function getQuality(dataPath: string, userId: number): Promise<QualityPreset | undefined> {
  return (await loadAll(dataPath))[String(userId)];
}

export async function setQuality(dataPath: string, userId: number, preset: QualityPreset): Promise<void> {
  const all = await loadAll(dataPath);
  all[String(userId)] = preset;
  await mkdir(dataPath, { recursive: true });
  await writeFile(qualityFile(dataPath), `${JSON.stringify(all, null, 2)}\n`, "utf8");
}

export function describeQuality(preset: QualityPreset): string {
  const q = QUALITY_PRESETS[preset];
  return `${q.width}x${q.height}@${q.fps}, ${q.videoBitrateKbps} kbit/s Video, ${q.audioBitrateKbps} kbit/s Audio`;
}

export function qualityAdvice(preset: QualityPreset): string {
  const q = QUALITY_PRESETS[preset];
  return [
    `Quality preset: ${preset} (${q.note})`,
    `OBS: base/resolution ${q.width}x${q.height}, fps ${q.fps}, video bitrate ${q.videoBitrateKbps} kbit/s, audio ${q.audioBitrateKbps} kbit/s`,
  ].join("\n");
}

/** castmate-quality [preset]: show all presets or set the caller's preset. */
export async function handleQuality(dataPath: string, userId: number, arg?: unknown): Promise<string> {
  const wanted = normalizeQuality(arg);
  if (arg !== undefined && String(arg).trim() !== "" && !wanted) {
    return `Unknown quality preset "${String(arg)}". Choose: ${Object.keys(QUALITY_PRESETS).join(", ")}.`;
  }
  if (wanted) {
    await setQuality(dataPath, userId, wanted);
    return `CastMate quality set to "${wanted}".\n${qualityAdvice(wanted)}`;
  }
  const current = (await getQuality(dataPath, userId)) ?? DEFAULT_QUALITY;
  const lines = [`Your CastMate quality preset: ${current}${(await getQuality(dataPath, userId)) ? "" : " (default)"}`, ""];
  for (const preset of Object.keys(QUALITY_PRESETS) as QualityPreset[]) {
    lines.push(`${preset === current ? "→" : " "} ${preset}: ${describeQuality(preset)} - ${QUALITY_PRESETS[preset].note}`);
  }
  lines.push("", "Set it with /castmate-quality <hoch|mittel|niedrig>.");
  return lines.join("\n");
}
