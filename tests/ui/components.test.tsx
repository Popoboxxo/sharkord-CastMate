/**
 * Slot render tests (R1/R7/R8 + CMATE-048):
 * - exactly the allowed slots are exported, one component each
 * - VOICE_CONTROLS renders ONE IconButton with an aria-label, no text label
 * - HOME_SCREEN is ONE card with exactly ONE primary action
 * - USER_SETTINGS is one section, the secret is never shown
 * - `pages` exports the Streams page
 * - no connect_screen / full_screen anywhere in components
 * - every action call carries the plugin id as first argument
 */

import { afterEach, describe, expect, it } from "bun:test";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import type { StatusSnapshot } from "../../src/client/index";
import { CastMateButton, CastMateCard, CastMateSettings, StreamsPage, components, pages } from "../../src/client/index";
import { installMockStore, type MockStore } from "./mock-store";

const STATUS: StatusSnapshot = {
  channelId: 10,
  activeStreams: 1,
  maxStreams: 6,
  own: null,
  streams: [
    { path: "live/2-bob", userId: 2, displayName: "Bob", protocol: "rtmp", startedAt: 1, viewers: 3 },
  ],
  mediaMtxReachable: true,
  voiceReady: true,
  publish: {
    path: "/live/1-alice",
    rtmp: "rtmp://stream.local:1935/live/1-alice",
    srt: "srt://stream.local:8890?streamid=publish:live/1-alice",
  },
};

let mock: MockStore | undefined;

function setup(status: Partial<StatusSnapshot> = {}) {
  mock = installMockStore({ currentVoiceChannelId: 10, ownUserId: 1 });
  mock.onAction("status", () => ({ ...STATUS, ...status }));
  mock.onAction("start", () => "started");
  mock.onAction("stop", () => "stopped");
  return mock;
}

afterEach(() => {
  mock?.uninstall();
  mock = undefined;
});

describe("components map (slots)", () => {
  it("exports exactly VOICE_CONTROLS, USER_SETTINGS and HOME_SCREEN, one component each", () => {
    expect(Object.keys(components).sort()).toEqual(["home_screen", "user_settings", "voice_controls"]);
    for (const list of Object.values(components)) expect(list.length).toBe(1);
  });

  it("does not register connect_screen (R1) or full_screen (R8), and leaves chat_actions empty (R7)", () => {
    expect(components).not.toHaveProperty("connect_screen");
    expect(components).not.toHaveProperty("full_screen");
    expect(components).not.toHaveProperty("chat_actions");
  });

  it("exports a pages array with the Streams page", () => {
    expect(pages.length).toBe(1);
    expect(pages[0]?.id).toBe("streams");
    expect(pages[0]?.label).toBe("Streams");
    expect(typeof pages[0]?.component).toBe("function");
  });
});

describe("VOICE_CONTROLS (CastMateButton)", () => {
  it("renders exactly one button with an aria-label and no text label", async () => {
    setup();
    const { container } = render(<CastMateButton />);
    const buttons = container.querySelectorAll("button");
    expect(buttons.length).toBe(1);
    const button = buttons[0]!;
    expect(button.getAttribute("aria-label")).toBe("CastMate: go live");
    // Icon only: the accessible text must not grow a visible word.
    expect(button.textContent?.trim()).toBe("🎥");
    await waitFor(() => expect(mock?.actionCalls.some((c) => c.name === "status")).toBe(true));
  });

  it("shows the stop state when a stream is running", async () => {
    setup({ own: { path: "live/1-alice", startedAt: 1, protocol: "rtmp" } });
    const { container } = render(<CastMateButton />);
    await waitFor(() =>
      expect(container.querySelector("button")?.getAttribute("aria-label")).toBe("CastMate: stop your stream"),
    );
  });

  it("calls the server action with the plugin id as the first argument (CMATE-048)", async () => {
    setup();
    render(<CastMateButton />);
    await waitFor(() => expect(mock?.actionCalls.length).toBeGreaterThan(0));
    for (const call of mock!.actionCalls) expect(call.pluginId).toBe("sharkord-castmate");
  });
});

describe("HOME_SCREEN (CastMateCard)", () => {
  it("is one card with exactly one primary action", async () => {
    setup();
    const { container } = render(<CastMateCard />);
    expect(container.querySelectorAll("button").length).toBe(1);
    expect(screen.getByText("CastMate")).toBeDefined();
    await waitFor(() => expect(screen.getByText("Go live")).toBeDefined());
  });

  it("offers stop instead of go live while streaming", async () => {
    setup({ own: { path: "live/1-alice", startedAt: 1, protocol: "rtmp" } });
    render(<CastMateCard />);
    await waitFor(() => expect(screen.getByText("Stop stream")).toBeDefined());
    expect(screen.queryByText("Go live")).toBeNull();
  });
});

describe("USER_SETTINGS (CastMateSettings)", () => {
  it("shows path and publish urls, never a secret", async () => {
    setup();
    const { container } = render(<CastMateSettings />);
    await waitFor(() => expect(screen.getByDisplayValue("/live/1-alice")).toBeDefined());
    expect(screen.getByDisplayValue("rtmp://stream.local:1935/live/1-alice")).toBeDefined();
    expect(container.textContent).not.toMatch(/Secret:\s*\S/);
  });

  it("explains the registration step when no path exists", async () => {
    setup({ publish: undefined });
    render(<CastMateSettings />);
    await waitFor(() => expect(screen.getByText(/castmate-regenerate/)).toBeDefined());
  });
});

describe("pages (StreamsPage)", () => {
  it("lists the streams of the channel with viewer count", async () => {
    setup();
    render(<StreamsPage />);
    await waitFor(() => expect(screen.getByText("Bob")).toBeDefined());
    expect(screen.getByText("3 viewers")).toBeDefined();
    expect(screen.getByText("live/2-bob")).toBeDefined();
  });

  it("asks to join a voice channel when none is open", async () => {
    setup({ channelId: undefined, streams: [], activeStreams: 0 });
    render(<StreamsPage />);
    await waitFor(() => expect(screen.getByText(/Join a voice channel/)).toBeDefined());
  });

  it("opens the fullscreen viewer from the Watch action and closes it again", async () => {
    setup({
      streams: [
        {
          path: "live/2-bob",
          userId: 2,
          displayName: "Bob",
          protocol: "rtmp",
          startedAt: 1,
          viewers: 3,
          hlsUrl: "http://stream.local:8888/live/2-bob/index.m3u8",
        },
      ],
    });
    const { container } = render(<StreamsPage />);
    await waitFor(() => expect(screen.getByText("Watch")).toBeDefined());
    fireEvent.click(screen.getByText("Watch"));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeDefined());
    expect(container.querySelector("video")).not.toBeNull();
    expect(screen.getByText("Close (Esc)")).toBeDefined();
    fireEvent.click(screen.getByText("Close (Esc)"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("closes the viewer on Esc", async () => {
    setup({
      streams: [
        {
          path: "live/2-bob",
          userId: 2,
          displayName: "Bob",
          protocol: "rtmp",
          startedAt: 1,
          viewers: 3,
          hlsUrl: "http://stream.local:8888/live/2-bob/index.m3u8",
        },
      ],
    });
    render(<StreamsPage />);
    await waitFor(() => expect(screen.getByText("Watch")).toBeDefined());
    fireEvent.click(screen.getByText("Watch"));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeDefined());
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows an honest error instead of a silent black box when no HLS URL exists", async () => {
    setup({
      streams: [
        { path: "live/2-bob", userId: 2, displayName: "Bob", protocol: "rtmp", startedAt: 1, viewers: 0 },
      ],
    });
    const { container } = render(<StreamsPage />);
    await waitFor(() => expect(screen.getByText("Watch")).toBeDefined());
    fireEvent.click(screen.getByText("Watch"));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeDefined());
    // The video element cannot load the playlist: the error line names it.
    const video = container.ownerDocument.querySelector("video")!;
    expect(video).not.toBeNull();
    fireEvent.error(video);
    await waitFor(() => expect(screen.getByText(/HLS stream not reachable/)).toBeDefined());
    expect(screen.getByText(/no HLS URL configured for live\/2-bob/)).toBeDefined();
  });

  it("does not break the rows: the Watch action is per row", async () => {
    setup({
      streams: [
        { path: "live/2-bob", userId: 2, displayName: "Bob", protocol: "rtmp", startedAt: 1, viewers: 3 },
        { path: "live/3-eve", userId: 3, displayName: "Eve", protocol: "srt", startedAt: 2, viewers: 1 },
      ],
    });
    render(<StreamsPage />);
    await waitFor(() => expect(screen.getAllByText("Watch").length).toBe(2));
    expect(screen.getByText("Eve")).toBeDefined();
    expect(screen.getByText("1 viewer")).toBeDefined();
  });
});
