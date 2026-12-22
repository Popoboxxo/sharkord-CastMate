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
import { render, screen, waitFor } from "@testing-library/react";
import type { StatusSnapshot } from "../../src/client/index.tsx";
import { CastMateButton, CastMateCard, CastMateSettings, StreamsPage, components, pages } from "../../src/client/index.tsx";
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
  mock.onAction("castmate:status", () => ({ ...STATUS, ...status }));
  mock.onAction("castmate:start", () => "started");
  mock.onAction("castmate:stop", () => "stopped");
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
    expect(pages[0]?.label).toBe("CastMate");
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
    await waitFor(() => expect(mock?.actionCalls.some((c) => c.name === "castmate:status")).toBe(true));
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
});
