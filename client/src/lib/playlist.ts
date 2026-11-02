export interface FocusLesson {
  videoId: string;
  title: string;
  duration: number;
  completed: boolean;
}

export interface FocusPlaylist {
  playlistId: string;
  title: string;
  videos: FocusLesson[];
  currentVideoId: string | null;
  currentIndex: number;
  updatedAt: number;
}

const STORAGE_KEY = "focustube.library.v1";

export function loadPlaylists(): FocusPlaylist[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isFocusPlaylist).map((playlist) => ({
      ...playlist,
      videos: playlist.videos.map((video) => ({
        videoId: video.videoId,
        title: video.title,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        completed: Boolean(video.completed),
      })),
    }));
  } catch {
    return [];
  }
}

export function savePlaylists(playlists: FocusPlaylist[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(playlists));
  } catch {
    // A full or unavailable browser store should not prevent a study session.
  }
}

export function createLesson(videoId: string, index: number): FocusLesson {
  return {
    videoId,
    title: `Lesson ${index + 1}`,
    duration: 0,
    completed: false,
  };
}

function isFocusPlaylist(value: unknown): value is FocusPlaylist {
  if (!value || typeof value !== "object") return false;
  const playlist = value as Partial<FocusPlaylist>;
  return typeof playlist.playlistId === "string"
    && typeof playlist.title === "string"
    && Array.isArray(playlist.videos)
    && typeof playlist.currentIndex === "number";
}
