/**
 * Fullscreen viewer state (S3).
 *
 * Pure reducer, no DOM and no React: the overlay component only dispatches,
 * so open/close and the honest error transitions are unit-testable without a
 * browser. The rule encoded here: an overlay is either loading, playing, or
 * showing an explicit error line - never an unexplained black box.
 */

/** One stream in the viewer. */
export interface ViewerStream {
  /** MediaMTX path, e.g. "live/2-bob". */
  path: string;
  /** Name shown in the overlay header. */
  displayName: string;
  /** HLS playlist URL built by the server from the MediaMTX config. */
  hlsUrl: string;
}

export type Playback = "loading" | "ready" | "error";

export interface ViewerState {
  /** The stream shown in the overlay; null means the overlay is closed. */
  stream: ViewerStream | null;
  playback: Playback;
  /** Honest one-line error, shown instead of a black box. */
  error: string | null;
}

export type ViewerAction =
  | { type: "open"; stream: ViewerStream }
  | { type: "close" }
  | { type: "ready" }
  | { type: "error"; message: string };

export const initialViewerState: ViewerState = { stream: null, playback: "loading", error: null };

export function viewerReducer(state: ViewerState, action: ViewerAction): ViewerState {
  switch (action.type) {
    case "open":
      return { stream: action.stream, playback: "loading", error: null };
    case "close":
      return initialViewerState;
    case "ready":
      // A late video event after closing must not reopen anything.
      if (!state.stream) return state;
      return { ...state, playback: "ready", error: null };
    case "error":
      if (!state.stream) return state;
      return { ...state, playback: "error", error: action.message };
    default:
      return state;
  }
}

/** True while the overlay should be rendered. */
export function isViewerOpen(state: ViewerState): boolean {
  return state.stream !== null;
}

/** The error line for a video element that could not load the playlist. */
export function hlsErrorLine(url: string): string {
  return `HLS stream not reachable: ${url} - the stream may be offline or the HLS port blocked.`;
}

/** The error line when no HLS data arrives in time (e.g. browser without HLS). */
export function hlsTimeoutLine(url: string, seconds: number): string {
  return `No HLS data from ${url} after ${seconds}s - the stream may be offline, or this browser cannot play HLS.`;
}
