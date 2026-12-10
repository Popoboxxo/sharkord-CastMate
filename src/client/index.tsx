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

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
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
import {
  hlsErrorLine,
  hlsTimeoutLine,
  initialViewerState,
  isViewerOpen,
  viewerReducer,
  type ViewerStream,
} from "./viewer-state";

/** How long the viewer waits for HLS data before it shows an error line. */
const HLS_TIMEOUT_MS = 12_000;

/** What the server's `status` action answers (mirrors StatusSnapshot). */
export interface StatusSnapshot {
  channelId?: number;
  activeStreams: number;
  maxStreams: number;
  own: { path: string; startedAt: number; protocol: string } | null;
  streams: Array<{
    path: string;
    userId: number;
    displayName: string;
    protocol: string;
    startedAt: number;
    viewers: number;
    /** HLS playlist URL for the fullscreen viewer. */
    hlsUrl?: string;
  }>;
  mediaMtxReachable: boolean;
  hint?: string;
  /** See StatusSnapshot.voiceReady: channel joined but runtime idle. */
  voiceReady?: boolean;
  publish?: { rtmp: string; srt: string; path: string };
  /** Auto-stop after this many minutes without ingest (0 = disabled). */
  idleTimeoutMinutes?: number;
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
    void callAction<StatusSnapshot>("status", {}).then((next) => {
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
      await callAction(live ? "stop" : "start", {});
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
  const live = status.own !== null;

  const primary = async () => {
    await callAction(live ? "stop" : "start", {});
    refresh();
  };

  return (
    <Card title="CastMate" icon="🎥">
      <div style={{ display: "flex", alignItems: "center", gap: tokens.gap, marginBottom: "8px" }}>
        <StatusDot color={live ? tokens.live : tokens.textFaint} pulse={live} />
        <span style={{ fontSize: tokens.fontSm, color: tokens.textMuted }}>
          {live
            ? `Live: ${status.own?.path}`
            : status.mediaMtxReachable
              ? "Idle - ready to stream"
              : "Idle - MediaMTX unreachable"}
        </span>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: tokens.gap, marginBottom: "10px" }}>
        <Badge icon="👥" tone="muted">
          {status.activeStreams}/{status.maxStreams} in channel
        </Badge>
        <Badge icon="📡" tone={status.mediaMtxReachable ? "accent" : "muted"}>
          {status.mediaMtxReachable ? "Ingest up" : "Ingest down"}
        </Badge>
      </div>
      {status.hint && (
        <p style={{ margin: "0 0 8px 0", fontSize: tokens.fontSm, color: tokens.textMuted }}>
          {status.hint}
        </p>
      )}
      <Button
        variant={live ? "danger" : "primary"}
        disabled={!live && channelId === undefined}
        onClick={() => void primary()}
      >
        {live ? "Stop stream" : "Go live"}
      </Button>
    </Card>
  );
}

/**
 * Fullscreen HLS viewer overlay (S3).
 *
 * One <video> playing the HLS playlist of a stream, a close button and Esc.
 * It never shows an unexplained black box: loading, ready and error are
 * explicit states (viewer-state.ts), and a playlist that does not load - or
 * delivers no data within HLS_TIMEOUT_MS - is reported as a line with the URL.
 *
 * Note: the browser must support HLS (Safari and WebKit natively; Chrome does
 * not). In a browser without HLS support the timeout line says exactly that
 * instead of pretending the stream is broken.
 */
export function StreamViewer({ stream, onClose }: { stream: ViewerStream | null; onClose: () => void }) {
  const [state, dispatch] = useReducer(viewerReducer, initialViewerState);
  const video = useRef<HTMLVideoElement | null>(null);

  // Mirror the stream prop into the reducer: open on a new stream, close on null.
  useEffect(() => {
    if (stream) dispatch({ type: "open", stream });
    else dispatch({ type: "close" });
  }, [stream]);

  // Esc closes the overlay, like every fullscreen dialog.
  useEffect(() => {
    if (!stream) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stream, onClose]);

  // No data in time = error line, not a silent black rectangle.
  useEffect(() => {
    if (state.stream === null || state.playback !== "loading") return;
    const url = state.stream.hlsUrl;
    const id = setTimeout(() => dispatch({ type: "error", message: hlsTimeoutLine(url, HLS_TIMEOUT_MS / 1000) }), HLS_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [state.stream, state.playback]);

  if (!isViewerOpen(state) || state.stream === null) return null;
  const current = state.stream;

  const play = () => {
    const element = video.current;
    if (!element) return;
    void element.play().catch(() => {
      // Autoplay blocked is not a stream failure: the controls stay usable.
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Watching ${current.path}`}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        display: "flex",
        flexDirection: "column",
        backgroundColor: "rgba(0, 0, 0, 0.92)",
        color: tokens.text,
        padding: "12px",
        gap: tokens.gap,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: tokens.gap }}>
        <StatusDot color={state.playback === "ready" ? tokens.live : tokens.textFaint} pulse={state.playback === "ready"} />
        <strong>{current.displayName}</strong>
        <span style={{ color: tokens.textMuted, fontSize: tokens.fontSm }}>{current.path}</span>
        <Badge icon="📺" tone={state.playback === "ready" ? "live" : "muted"}>
          {state.playback === "ready" ? "HLS playing" : state.playback === "loading" ? "Connecting" : "Not reachable"}
        </Badge>
        <span style={{ flex: 1 }} />
        <Button variant="ghost" onClick={onClose}>
          Close (Esc)
        </Button>
      </div>
      <div style={{ flex: 1, minHeight: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
        {/* Kept mounted while playing: the <video> is the player, not the state. */}
        <video
          ref={video}
          controls
          autoPlay
          muted
          playsInline
          style={{ maxWidth: "100%", maxHeight: "100%", backgroundColor: "#000" }}
          onLoadedData={() => {
            dispatch({ type: "ready" });
            play();
          }}
          onError={() => dispatch({ type: "error", message: hlsErrorLine(current.hlsUrl) })}
        />
      </div>
      {state.error !== null && (
        <p style={{ margin: 0, color: tokens.danger, fontSize: tokens.fontSm }}>{state.error}</p>
      )}
    </div>
  );
}

/** pages: the Streams overview - who streams where, viewer count. */
export function StreamsPage() {
  const [status, refresh] = useStatus(4000);
  const [watching, setWatching] = useState<ViewerStream | null>(null);
  const close = useCallback(() => setWatching(null), []);

  /** Rows without a server-built HLS URL still open the viewer - with an honest error. */
  const watch = (stream: StatusSnapshot["streams"][number]) => {
    setWatching({
      path: stream.path,
      displayName: stream.displayName,
      hlsUrl: stream.hlsUrl ?? `(no HLS URL configured for ${stream.path})`,
    });
  };

  return (
    <div style={{ padding: "16px", color: tokens.text }}>
      <div style={{ display: "flex", alignItems: "center", gap: tokens.gap, marginBottom: "12px" }}>
        <h2 style={{ margin: 0, fontSize: "18px" }}>🎥 CastMate Streams</h2>
        <Badge icon="👥" tone={status.streams.length > 0 ? "live" : "muted"}>
          {status.streams.length}/{status.maxStreams}
        </Badge>
        <Button variant="ghost" onClick={refresh}>
          Refresh
        </Button>
      </div>
      {status.channelId === undefined ? (
        <p style={{ color: tokens.textMuted, fontSize: tokens.fontSm }}>
          Join a voice channel to see its streams.
        </p>
      ) : (
        <List
          empty="Nobody is streaming in this channel yet."
          items={status.streams.map((s) => (
            <span key={s.path} style={{ display: "flex", alignItems: "center", gap: tokens.gap }}>
              <StatusDot color={tokens.live} pulse />
              <strong>{s.displayName}</strong>
              <span style={{ color: tokens.textMuted, fontSize: tokens.fontSm }}>{s.path}</span>
              <Badge icon="📡" tone="muted">
                {s.protocol}
              </Badge>
              <Badge icon="👀" tone="muted">
                {s.viewers} viewer{s.viewers === 1 ? "" : "s"}
              </Badge>
              <Button variant="ghost" onClick={() => watch(s)}>
                Watch
              </Button>
            </span>
          ))}
        />
      )}
      {status.idleTimeoutMinutes !== undefined && status.idleTimeoutMinutes > 0 && (
        <p style={{ margin: "8px 0 0 0", color: tokens.textFaint, fontSize: tokens.fontSm }}>
          Streams stop automatically after {status.idleTimeoutMinutes} minute
          {status.idleTimeoutMinutes === 1 ? "" : "s"} without MediaMTX ingest.
        </p>
      )}
      <StreamViewer stream={watching} onClose={close} />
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

export const pages = [{ id: "streams", label: "Streams", component: StreamsPage }];
