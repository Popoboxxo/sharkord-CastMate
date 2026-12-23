/**
 * CastMate client entry (S2).
 *
 * The host requires a client bundle for every plugin, reads components as
 * `mod.components[slotId]` and the pages as `mod.pages` (parsePluginPages).
 *
 * Slots used, each per R7 ("one slot, several plugins: the host chains them"):
 * - VOICE_CONTROLS: ONE IconButton, no text label, no own row
 * - USER_SETTINGS: ONE section
 * - HOME_SCREEN: ONE card with one primary action
 * - pages: one "Streams" page
 * - CHAT_ACTIONS: NOT registered (stream-with-friends already has "Go live")
 * - No CONNECT_SCREEN (R1), no FULL_SCREEN (R8).
 *
 * No secret ever reaches this bundle (R6): status answers carry paths, counts
 * and publish URLs only; the secret exists only in the ephemeral command.
 */

import { useCallback, useEffect, useState } from "react";
import type { TPluginComponentsMapBySlotId } from "@sharkord/plugin-sdk";
import {
  Badge,
  Button,
  Card,
  IconButton,
  List,
  StatusDot,
  callAction,
  tokens,
  useSharkordState,
} from "../ui/kit";
import { filterStreams } from "./filter";

/** What the server's `status` action answers (mirrors StatusSnapshot). */
export interface StatusSnapshot {
  channelId?: number;
  activeStreams: number;
  maxStreams: number;
  own: { path: string; startedAt: number; protocol: string } | null;
  /** "live" = bridged into the caller's channel, "ingest" = publisher only. */
  ownState?: "offline" | "ingest" | "live";
  streams: Array<{
    path: string;
    userId: number;
    displayName: string;
    protocol: string;
    startedAt: number;
    viewers: number;
    peakViewers?: number;
    hlsUrl?: string;
  }>;
  mediaMtxReachable: boolean;
  hint?: string;
  /** See StatusSnapshot.voiceReady: channel joined but runtime idle. */
  voiceReady?: boolean;
  publish?: { rtmp: string; srt: string; whip?: string; path: string; hlsUrl?: string };
  log?: Array<{ at: number; message: string; isError: boolean; count: number }>;
  blocked?: string;
  maxBitrateKbps?: number;
  quality?: {
    preset: string;
    width: number;
    height: number;
    fps: number;
    videoBitrateKbps: number;
    audioBitrateKbps: number;
  };
}

const EMPTY_STATUS: StatusSnapshot = {
  activeStreams: 0,
  maxStreams: 6,
  own: null,
  streams: [],
  mediaMtxReachable: false,
};

/** Polls the server action; the only data source for every slot. */
function useStatus(pollMs = 5000): [StatusSnapshot, () => void] {
  const [status, setStatus] = useState<StatusSnapshot>(EMPTY_STATUS);
  const refresh = useCallback(() => {
    void callAction<StatusSnapshot>("castmate:status", {}).then((next) => {
      if (next) setStatus({ ...EMPTY_STATUS, ...next });
    });
  }, []);
  useEffect(() => {
    refresh();
    const id = setInterval(refresh, pollMs);
    return () => clearInterval(id);
  }, [refresh, pollMs]);
  return [status, refresh];
}

/** Current voice channel from the host store (VOICE_CONTROLS gets it as prop). */
function useVoiceChannelId(): number | undefined {
  return useSharkordState((s) => s.currentVoiceChannelId, undefined);
}

/**
 * VOICE_CONTROLS: exactly one IconButton. No label, no margin-left:auto, no
 * own row - it sits beside camera/mic and the other plugins' buttons.
 */
export function CastMateButton() {
  const channelId = useVoiceChannelId();
  const [status, refresh] = useStatus(10000);
  const [busy, setBusy] = useState(false);
  const live = status.own !== null;

  const onClick = async () => {
    setBusy(true);
    try {
      await callAction(live ? "castmate:stop" : "castmate:start", {});
      refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <IconButton
      icon={live ? "⏹" : "🎥"}
      title={live ? "CastMate: stop your stream" : "CastMate: go live"}
      disabled={busy || (!live && channelId === undefined)}
      onClick={() => void onClick()}
    />
  );
}

/** USER_SETTINGS: one section - path, protocol choice, publish URLs. */
export function CastMateSettings() {
  const [status, refresh] = useStatus(15000);
  const [copied, setCopied] = useState<string | null>(null);

  /**
   * Copies without assuming navigator.clipboard: over plain http it does not
   * exist, so a hidden textarea + execCommand is the fallback.
   */
  const copy = async (text: string, which: string) => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(text);
      } else {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        document.body.removeChild(area);
      }
      setCopied(which);
    } catch {
      setCopied(null);
    }
  };

  const rows: Array<[string, string]> = status.publish
    ? [
        ["Path", status.publish.path],
        ["RTMP", status.publish.rtmp],
        ["SRT", status.publish.srt],
        ["WHIP", status.publish.whip ?? "-"],
      ]
    : [];

  return (
    <div style={{ color: tokens.text, fontSize: tokens.fontMd }}>
      <h3 style={{ margin: "0 0 8px 0", fontSize: tokens.fontLg, fontWeight: 600 }}>CastMate</h3>
      {rows.length === 0 ? (
        <p style={{ margin: 0, color: tokens.textMuted }}>
          Not registered yet. Run <code>/castmate-regenerate</code> in chat - it answers privately
          with your path and secret (shown once).
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: tokens.gap }}>
          {rows.map(([label, value]) => (
            <label key={label} style={{ display: "flex", alignItems: "center", gap: tokens.gap }}>
              <span style={{ width: "40px", color: tokens.textMuted }}>{label}</span>
              <input
                readOnly
                value={value}
                onFocus={(e) => e.currentTarget.select()}
                style={{
                  flex: "1 1 200px",
                  padding: "4px 8px",
                  background: tokens.surface,
                  border: `1px solid ${tokens.border}`,
                  borderRadius: tokens.radiusButton,
                  color: tokens.text,
                  fontFamily: "monospace",
                  fontSize: tokens.fontSm,
                }}
              />
              <Button variant="ghost" onClick={() => void copy(value, label)}>
                {copied === label ? "Copied" : "Copy"}
              </Button>
            </label>
          ))}
          <div style={{ display: "flex", alignItems: "center", gap: tokens.gap }}>
            <span style={{ color: tokens.textMuted }}>Protocol:</span>
            <Badge icon="📡" tone="accent">
              {status.publish?.srt ? "RTMP or SRT" : "RTMP"}
            </Badge>
          </div>
          <p style={{ margin: 0, fontSize: tokens.fontSm, color: tokens.textFaint }}>
            The secret is never shown here. Lost it? <code>/castmate-regenerate</code> issues a new
            one (the old one stops working).
          </p>
        </div>
      )}
    </div>
  );
}

/** HOME_SCREEN: ONE card, status text plus exactly one primary action. */
export function CastMateCard() {
  const channelId = useVoiceChannelId();
  const [status, refresh] = useStatus(5000);
  // Three states, because "ingest running" is not "live in the channel": the
  // old single flag lit the dot for any registry row, which is how a dead
  // bridge kept the card green while nobody could see anything.
  const state = status.ownState ?? (status.own !== null ? "live" : "offline");
  const live = state === "live";
  const ingest = state === "ingest";

  const primary = async () => {
    await callAction(live ? "castmate:stop" : "castmate:start", {});
    refresh();
  };

  const dotColor = live ? tokens.live : ingest ? tokens.accent : tokens.textFaint;
  const label = live
    ? `Live: ${status.own?.path}`
    : ingest
      ? "Ingest only - not in the channel"
      : status.mediaMtxReachable
        ? "Idle - ready to stream"
        : "Idle - MediaMTX unreachable";
  const actionLabel = live ? "Stop stream" : ingest ? "Show in channel" : "Go live";

  return (
    <Card title="CastMate" icon="🎥">
      <div style={{ display: "flex", alignItems: "center", gap: tokens.gap, marginBottom: "8px" }}>
        <StatusDot color={dotColor} pulse={live} />
        <span style={{ fontSize: tokens.fontSm, color: tokens.textMuted }}>{label}</span>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: tokens.gap, marginBottom: "10px" }}>
        <Badge icon="👥" tone="muted">
          {status.activeStreams}/{status.maxStreams} in channel
        </Badge>
        <Badge icon="📡" tone={status.mediaMtxReachable ? "accent" : "muted"}>
          {status.mediaMtxReachable ? "Ingest up" : "Ingest down"}
        </Badge>
        {status.quality && (
          <Badge icon="⚙" tone="muted">
            {status.quality.preset} · {status.quality.width}x{status.quality.height}@{status.quality.fps}
          </Badge>
        )}
      </div>
      {status.hint && (
        <p style={{ margin: "0 0 8px 0", fontSize: tokens.fontSm, color: tokens.textMuted }}>
          {status.hint}
        </p>
      )}
      {status.blocked && (
        <p style={{ margin: "0 0 8px 0", fontSize: tokens.fontSm, color: tokens.accent }}>
          {status.blocked}
        </p>
      )}
      {status.log && status.log.length > 0 && (
        <div style={{ marginBottom: "8px", fontSize: tokens.fontSm, color: tokens.textMuted }}>
          {status.log.slice(0, 3).map((entry, index) => (
            <div key={index} style={{ opacity: entry.isError ? 1 : 0.8, color: entry.isError ? tokens.accent : tokens.textMuted }}>
              {entry.message}
              {entry.count > 1 ? ` (x${entry.count})` : ""}
            </div>
          ))}
        </div>
      )}
      <Button
        variant={live ? "danger" : "primary"}
        disabled={!live && channelId === undefined}
        title={!live && channelId === undefined ? "Join a voice channel first" : actionLabel}
        ariaLabel={!live && channelId === undefined ? `${actionLabel} (join a voice channel first)` : actionLabel}
        onClick={() => void primary()}
      >
        {actionLabel}
      </Button>
    </Card>
  );
}

/** pages: the Streams overview - who streams where, viewer count. */
export function StreamsPage() {
  const [status, refresh] = useStatus(4000);
  const [filter, setFilter] = useState("");
  const visibleStreams = filterStreams(status.streams, filter);
  return (
    <div style={{ padding: "16px", color: tokens.text }}>
      <div style={{ display: "flex", alignItems: "center", gap: tokens.gap, marginBottom: "12px" }}>
        <h2 style={{ margin: 0, fontSize: "18px" }}>🎥 CastMate Streams</h2>
        <Badge icon="👥" tone={status.streams.length > 0 ? "live" : "muted"}>
          {status.streams.length}/{status.maxStreams}
        </Badge>
        <Button variant="ghost" onClick={refresh} title="Reload the stream list" ariaLabel="Reload the stream list">
          Refresh
        </Button>
      </div>
      {status.channelId === undefined ? (
        <p style={{ color: tokens.textMuted, fontSize: tokens.fontSm }}>
          Join a voice channel to see its streams. The list stays empty until a voice channel is joined.
        </p>
      ) : (
        <>
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter streams by name, path or protocol…"
            aria-label="Filter streams"
            style={{ marginBottom: "12px", padding: "6px 10px", borderRadius: tokens.radiusButton, border: `1px solid ${tokens.border}`, background: "none", color: tokens.text, width: "100%", boxSizing: "border-box" }}
          />
          <List
            empty={filter ? "No streams match the filter." : "Nobody is streaming in this channel yet."}
            items={visibleStreams.map((s) => (
            <span key={s.path} style={{ display: "flex", alignItems: "center", gap: tokens.gap }}>
              <StatusDot color={tokens.live} pulse />
              <strong>{s.displayName}</strong>
              <span style={{ color: tokens.textMuted, fontSize: tokens.fontSm }}>{s.path}</span>
              <Badge icon="📡" tone="muted">
                {s.protocol}
              </Badge>
              <Badge icon="👀" tone="muted">
                {s.viewers} viewer{s.viewers === 1 ? "" : "s"}
                {typeof s.peakViewers === "number" && s.peakViewers > s.viewers
                  ? ` · peak ${s.peakViewers}`
                  : ""}
              </Badge>
              {s.hlsUrl ? (
                <a
                  href={s.hlsUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: tokens.accent, fontSize: tokens.fontSm }}
                >
                  ▶ HLS öffnen
                </a>
              ) : null}
            </span>
          ))}
        />
        </>
      )}
    </div>
  );
}

/**
 * Slot ids as string literals: importing the PluginSlot enum would pull
 * @sharkord/shared into the client bundle, and the host does not provide it
 * to plugin bundles. The values are the enum's own strings.
 */
const SLOT = {
  VOICE_CONTROLS: "voice_controls",
  USER_SETTINGS: "user_settings",
  HOME_SCREEN: "home_screen",
} as const;

export const components: TPluginComponentsMapBySlotId = {
  [SLOT.VOICE_CONTROLS]: [CastMateButton],
  [SLOT.USER_SETTINGS]: [CastMateSettings],
  [SLOT.HOME_SCREEN]: [CastMateCard],
};

export const pages = [{ id: "streams", label: "CastMate", component: StreamsPage }];
