import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { submitSafely } from "@/lib/pagination";
import { trpc } from "@/lib/trpc";
import { Clock, Globe, LoaderCircle, Lock, Plus } from "lucide-react";
import { useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";

interface SaveToPlaylistDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  videoPublicId: string;
  videoTitle?: string;
}

export function SaveToPlaylistDialog({
  open,
  onOpenChange,
  videoPublicId,
  videoTitle,
}: SaveToPlaylistDialogProps) {
  const { isAuthenticated } = useAuth();
  const utils = trpc.useUtils();
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newVisibility, setNewVisibility] = useState<"private" | "public">("private");

  const saveStateQuery = trpc.playlist.saveStateForVideo.useQuery(
    { videoPublicId },
    { enabled: open && isAuthenticated && Boolean(videoPublicId) }
  );

  const invalidateActivityCaches = async () => {
    await Promise.all([
      utils.playlist.saveStateForVideo.invalidate({ videoPublicId }),
      utils.playlist.listMine.invalidate(),
      utils.playlist.getById.invalidate(),
      utils.watchLater.listVideoIds.invalidate(),
      utils.watchLater.list.invalidate(),
    ]);
  };

  const watchLaterSaveMutation = trpc.watchLater.save.useMutation({
    onSuccess: async (res) => {
      await invalidateActivityCaches();
      toast.success(res.alreadyPresent ? "Already in Watch Later" : "Saved to Watch Later");
    },
    onError: (err) => toast.error(err.message || "Could not update Watch Later."),
  });

  const watchLaterRemoveMutation = trpc.watchLater.remove.useMutation({
    onSuccess: async () => {
      await invalidateActivityCaches();
      toast.success("Removed from Watch Later");
    },
    onError: (err) => toast.error(err.message || "Could not remove from Watch Later."),
  });

  const addItemMutation = trpc.playlist.addItem.useMutation({
    onSuccess: async (res) => {
      await invalidateActivityCaches();
      toast.success(res.alreadyPresent ? "Already in playlist" : "Added to playlist");
    },
    onError: (err) => toast.error(err.message || "Could not add video to playlist."),
  });

  const removeItemMutation = trpc.playlist.removeItem.useMutation({
    onSuccess: async () => {
      await invalidateActivityCaches();
      toast.success("Removed from playlist");
    },
    onError: (err) => toast.error(err.message || "Could not remove video from playlist."),
  });

  const createPlaylistMutation = trpc.playlist.create.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.playlist.listMine.invalidate(),
        utils.playlist.saveStateForVideo.invalidate({ videoPublicId }),
      ]);
    },
    onError: (err) => toast.error(err.message || "Could not create playlist."),
  });

  const isMutating =
    watchLaterSaveMutation.isPending ||
    watchLaterRemoveMutation.isPending ||
    addItemMutation.isPending ||
    removeItemMutation.isPending ||
    createPlaylistMutation.isPending;

  const handleCreateAndAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed) return;

    const ok = await submitSafely(async () => {
      const created = await createPlaylistMutation.mutateAsync({
        title: trimmed,
        visibility: newVisibility,
      });
      await addItemMutation.mutateAsync({
        playlistPublicId: created.publicId,
        videoPublicId,
      });
    });

    if (ok) {
      setNewTitle("");
      setNewVisibility("private");
      setShowCreateForm(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Save video to...</DialogTitle>
          <DialogDescription className="line-clamp-1">
            {videoTitle || "Choose Watch Later or one of your playlists."}
          </DialogDescription>
        </DialogHeader>

        {!isAuthenticated ? (
          <div className="space-y-3 py-2 text-sm text-muted-foreground">
            <p>Sign in to save videos to Watch Later or custom playlists.</p>
            <Button asChild size="sm" onClick={() => onOpenChange(false)}>
              <Link href="/auth">Sign In</Link>
            </Button>
          </div>
        ) : saveStateQuery.isLoading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <LoaderCircle className="h-4 w-4 animate-spin" />
            Loading your playlists...
          </div>
        ) : saveStateQuery.isError ? (
          <p className="py-4 text-sm text-destructive">
            {saveStateQuery.error.message || "Could not load save options."}
          </p>
        ) : (
          <div className="space-y-4">
            <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-border px-3 py-2.5 hover:bg-muted/50">
                <div className="flex items-center gap-3">
                  <Checkbox
                    checked={Boolean(saveStateQuery.data?.inWatchLater)}
                    disabled={isMutating}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        watchLaterSaveMutation.mutate({ videoPublicId });
                      } else {
                        watchLaterRemoveMutation.mutate({ videoPublicId });
                      }
                    }}
                  />
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Clock className="h-4 w-4 text-muted-foreground" />
                    <span>Watch Later</span>
                  </div>
                </div>
                <Lock className="h-3.5 w-3.5 text-muted-foreground" />
              </label>

              {(saveStateQuery.data?.playlists ?? []).map((playlist) => (
                <label
                  key={playlist.publicId}
                  className="flex cursor-pointer items-center justify-between rounded-lg border border-border px-3 py-2.5 hover:bg-muted/50"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Checkbox
                      checked={playlist.containsVideo}
                      disabled={isMutating}
                      onCheckedChange={(checked) => {
                        if (checked) {
                          addItemMutation.mutate({
                            playlistPublicId: playlist.publicId,
                            videoPublicId,
                          });
                        } else {
                          removeItemMutation.mutate({
                            playlistPublicId: playlist.publicId,
                            videoPublicId,
                          });
                        }
                      }}
                    />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{playlist.title}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {playlist.videoCount} video{playlist.videoCount === 1 ? "" : "s"}
                      </p>
                    </div>
                  </div>
                  {playlist.visibility === "public" ? (
                    <Globe className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <Lock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  )}
                </label>
              ))}
            </div>

            <Separator />

            {!showCreateForm ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full gap-1.5"
                onClick={() => setShowCreateForm(true)}
              >
                <Plus className="h-4 w-4" />
                Create new playlist
              </Button>
            ) : (
              <form onSubmit={(e) => void handleCreateAndAdd(e)} className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="quick-playlist-title">New Playlist Name</Label>
                  <Input
                    id="quick-playlist-title"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="e.g. System Design Favorites"
                    maxLength={100}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="quick-playlist-vis">Visibility</Label>
                  <Select
                    value={newVisibility}
                    onValueChange={(v) => setNewVisibility(v as "private" | "public")}
                  >
                    <SelectTrigger id="quick-playlist-vis">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="private">Private (only you)</SelectItem>
                      <SelectItem value="public">Public (anyone)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowCreateForm(false)}
                    disabled={isMutating}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" size="sm" disabled={isMutating || !newTitle.trim()}>
                    {createPlaylistMutation.isPending && (
                      <LoaderCircle className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    )}
                    Create & Save
                  </Button>
                </div>
              </form>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
