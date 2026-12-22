import { describe, expect, it } from "bun:test";
import {
  LIVE_PREFIX,
  buildStreamPath,
  displayPath,
  rtmpUrl,
  slugify,
  srtUrl,
} from "../../src/services/paths";

describe("slugify", () => {
  it("lowercases and replaces separators with dashes", () => {
    expect(slugify("Max Mustermann")).toBe("max-mustermann");
  });

  it("strips diacritics instead of dropping the letter", () => {
    expect(slugify("Jürgen Müller")).toBe("jurgen-muller");
    expect(slugify("Élodie")).toBe("elodie");
  });

  it("collapses runs of special characters into one dash", () => {
    expect(slugify("a  __  b")).toBe("a-b");
    expect(slugify("--Alice--")).toBe("alice");
  });

  it("falls back to 'user' for names without ascii letters", () => {
    expect(slugify("🎮🎮")).toBe("user");
    expect(slugify("")).toBe("user");
  });

  it("caps the slug length and never ends with a dash", () => {
    const slug = slugify("x".repeat(80));
    expect(slug.length).toBeLessThanOrEqual(32);
    const capped = slugify("a".repeat(31) + " b");
    expect(capped.endsWith("-")).toBe(false);
  });
});

describe("buildStreamPath", () => {
  it("is deterministic: same input, same path", () => {
    expect(buildStreamPath(42, "alice")).toBe(buildStreamPath(42, "alice"));
    expect(buildStreamPath(42, "alice")).toBe(`${LIVE_PREFIX}/42-alice`);
  });

  it("uses the userId so two identically named users differ", () => {
    expect(buildStreamPath(1, "alice")).not.toBe(buildStreamPath(2, "alice"));
  });

  it("normalizes the slug it is given", () => {
    expect(buildStreamPath(7, "Max Mustermann")).toBe("live/7-max-mustermann");
  });

  it("has no leading slash (MediaMTX API form)", () => {
    expect(buildStreamPath(1, "a").startsWith("/")).toBe(false);
  });

  it("rejects invalid user ids", () => {
    expect(() => buildStreamPath(-1, "a")).toThrow();
    expect(() => buildStreamPath(1.5, "a")).toThrow();
  });
});

describe("displayPath", () => {
  it("adds exactly one leading slash", () => {
    expect(displayPath("live/1-a")).toBe("/live/1-a");
    expect(displayPath("/live/1-a")).toBe("/live/1-a");
  });
});

describe("publish urls", () => {
  it("builds the RTMP url OBS expects", () => {
    expect(rtmpUrl("stream.local", 1935, "live/1-a")).toBe("rtmp://stream.local:1935/live/1-a");
  });

  it("builds the SRT url with streamid", () => {
    expect(srtUrl("stream.local", 8890, "/live/1-a")).toBe(
      "srt://stream.local:8890?streamid=publish:live/1-a",
    );
  });
});
