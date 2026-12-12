import { afterEach, describe, expect, it, vi } from "vitest";
import { createLesson, loadPlaylists, savePlaylists, type FocusPlaylist } from "./playlist";
import { formatDuration, parseYouTubePlaylistId } from "./youtube";

describe("Study Mode helpers & localStorage compatibility", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("parses valid YouTube playlist URLs and rejects invalid URLs", () => {
    expect(parseYouTubePlaylistId("https://www.youtube.com/playlist?list=PLillGF-RfqbYeck355_014231234567")).toBe(
      "PLillGF-RfqbYeck355_014231234567"
    );
    expect(parseYouTubePlaylistId("youtube.com/watch?v=abc123&list=PL1234567890")).toBe("PL1234567890");
    expect(parseYouTubePlaylistId("https://example.com/playlist?list=PL1234567890")).toBeNull();
    expect(parseYouTubePlaylistId("not a url")).toBeNull();
  });

  it("formats durations consistently", () => {
    expect(formatDuration(0)).toBe("—:—");
    expect(formatDuration(65)).toBe("1:05");
    expect(formatDuration(3661)).toBe("1:01:01");
  });

  it("persists and restores playlists under focustube.library.v1", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, val: string) => {
          store.set(key, val);
        },
      },
    });

    const sample: FocusPlaylist[] = [
      {
        playlistId: "PL1234567890",
        title: "Playlist · 567890",
        videos: [{ ...createLesson("vid1", 0), completed: true }],
        currentVideoId: "vid1",
        currentIndex: 0,
        updatedAt: 1700000000000,
      },
    ];

    savePlaylists(sample);
    expect(store.has("focustube.library.v1")).toBe(true);
    const loaded = loadPlaylists();
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.playlistId).toBe("PL1234567890");
    expect(loaded[0]?.videos[0]?.completed).toBe(true);
  });
});
