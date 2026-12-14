import { EmptyState } from "@/components/common/EmptyState";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { CreateOrEditPlaylistDialog } from "@/components/video/CreatePlaylistDialog";
import { formatRelativeDate } from "@/lib/format";
import { submitSafely } from "@/lib/pagination";
import { trpc } from "@/lib/trpc";
import { formatDuration } from "@/lib/youtube";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Globe,
  ListVideo,
  Lock,
  Pencil,
  Play,
  Share2,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { toast } from "sonner";

export default function PlaylistDetailPage() {
  const params = useParams<{ id: string }>();
  const [, setLocation] = useLocation();
  const utils = trpc.useUtils();
  const publicId = params.id ?? "";

  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const detailQuery = trpc.playlist.getById.useQuery(
    { playlistPublicId: publicId },
    { enabled: Boolean(publicId), retry: false }
  );

  const reorderMutation = trpc.playlist.reorderItems.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.playlist.getById.invalidate({ playlistPublicId: publicId }),
        utils.playlist.listMine.invalidate(),
      ]);
      toast.success("Playlist order updated");
    },
    onError: (err) => toast.error(err.message || "Could not reorder playlist."),
  });

  const removeItemMutation = trpc.playlist.removeItem.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.playlist.getById.invalidate({ playlistPublicId: publicId }),
        utils.playlist.listMine.invalidate(),
        utils.playlist.saveStateForVideo.invalidate(),
      ]);
      toast.success("Removed video from playlist");
    },
    onError: (err) => toast.error(err.message || "Could not remove video."),
  });

  const deletePlaylistMutation = trpc.playlist.delete.useMutation({
    onSuccess: async () => {
      await utils.playlist.listMine.invalidate();
      toast.success("Playlist deleted");
      setLocation("/playlists");
    },
    onError: (err) => toast.error(err.message || "Could not delete playlist."),
  });

  if (detailQuery.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-36" />
        <Skeleton className="h-40 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    const isForbidden = detailQuery.error?.data?.code === "FORBIDDEN";
    return (
      <div className="mx-auto max-w-xl space-y-4 py-8">
        <Button asChild variant="ghost" size="sm" className="gap-1.5">
          <Link href="/playlists">
            <ArrowLeft className="h-4 w-4" />
            Back to Playlists
          </Link>
        </Button>
        <EmptyState
          icon={isForbidden ? Lock : ListVideo}
          title={isForbidden ? "This playlist is private" : "Playlist not found"}
          description={
            isForbidden
              ? "Only the playlist owner can view this private playlist."
              : "This playlist may have been deleted or the link is incorrect."
          }
          primaryAction={{ label: "Browse Playlists", href: "/playlists" }}
          secondaryAction={isForbidden ? { label: "Sign In", href: "/auth" } : undefined}
        />
      </div>
    );
  }

  const playlist = detailQuery.data;
  const isMutating =
    reorderMutation.isPending ||
    removeItemMutation.isPending ||
    deletePlaylistMutation.isPending;

  const moveItem = (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= playlist.items.length || isMutating) return;
    const ids = playlist.items.map((item) => item.video.publicId);
    const [moved] = ids.splice(index, 1);
    if (!moved) return;
    ids.splice(targetIndex, 0, moved);
    void submitSafely(() =>
      reorderMutation.mutateAsync({
        playlistPublicId: playlist.publicId,
        orderedVideoPublicIds: ids,
      })
    );
  };

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast.success("Playlist link copied");
    } catch {
      toast.info(window.location.href);
    }
  };

  const firstVideo = playlist.items[0]?.video;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <Button asChild variant="ghost" size="sm" className="gap-1.5">
          <Link href="/playlists">
            <ArrowLeft className="h-4 w-4" />
            Back to Playlists
          </Link>
        </Button>
        {playlist.visibility === "public" && (
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => void handleShare()}>
            <Share2 className="h-4 w-4" />
            Share
          </Button>
        )}
      </div>

      <Card>
        <CardContent className="flex flex-col gap-5 p-6 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
            <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-lg bg-muted sm:w-52">
              {playlist.thumbnailUrl ? (
                <img
                  src={playlist.thumbnailUrl}
                  alt={playlist.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-accent/50 text-muted-foreground">
                  <ListVideo className="h-8 w-8" />
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="gap-1 text-xs capitalize">
                  {playlist.visibility === "public" ? (
                    <Globe className="h-3 w-3" />
                  ) : (
                    <Lock className="h-3 w-3" />
                  )}
                  {playlist.visibility}
                </Badge>
                <Badge variant="secondary">
                  {playlist.videoCount} video{playlist.videoCount === 1 ? "" : "s"}
                </Badge>
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-foreground">
                {playlist.title}
              </h1>
              {playlist.description && (
                <p className="max-w-2xl text-sm text-muted-foreground whitespace-pre-wrap">
                  {playlist.description}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {playlist.channel && (
                  <>
                    <Link
                      href={`/channel/${playlist.channel.handle}`}
                      className="font-semibold text-foreground hover:text-primary"
                    >
                      {playlist.channel.displayName}
                    </Link>
                    <span>•</span>
                  </>
                )}
                <span>Updated {formatRelativeDate(playlist.updatedAt)}</span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {firstVideo && (
              <Button asChild className="gap-1.5">
                <Link href={`/watch/${firstVideo.publicId}?list=${playlist.publicId}`}>
                  <Play className="h-4 w-4" />
                  Play All
                </Link>
              </Button>
            )}
            {playlist.isOwner && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => setEditOpen(true)}
                >
                  <Pencil className="h-4 w-4" />
                  Edit
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-1.5 text-destructive hover:text-destructive"
                  onClick={() => setDeleteOpen(true)}
                >
                  <Trash2 className="h-4 w-4" />
                  Delete
                </Button>
              </>
            )}
          </div>
        </CardContent>
      </Card>

      {playlist.items.length === 0 ? (
        <EmptyState
          icon={ListVideo}
          title="No videos in this playlist yet"
          description="Use the Save to playlist action on any video card or watch page to add videos here."
          primaryAction={{ label: "Browse Videos", href: "/explore" }}
        />
      ) : (
        <div className="space-y-3">
          {playlist.items.map((item, idx) => (
            <Card key={item.id} className="overflow-hidden">
              <CardContent className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <span className="w-6 shrink-0 text-center text-xs font-semibold text-muted-foreground tabular-nums">
                    {idx + 1}
                  </span>

                  <Link
                    href={`/watch/${item.video.publicId}?list=${playlist.publicId}`}
                    className="relative aspect-video w-36 shrink-0 overflow-hidden rounded-md bg-muted sm:w-44"
                  >
                    {item.video.thumbnailUrl ? (
                      <img
                        src={item.video.thumbnailUrl}
                        alt={item.video.title}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                        <Play className="h-5 w-5" />
                      </div>
                    )}
                    <span className="absolute bottom-1 right-1 rounded bg-black/80 px-1 py-0.5 text-[10px] font-semibold text-white tabular-nums">
                      {formatDuration(item.video.durationSeconds)}
                    </span>
                  </Link>

                  <div className="min-w-0 flex-1 space-y-1">
                    <Link href={`/watch/${item.video.publicId}?list=${playlist.publicId}`}>
                      <h3 className="line-clamp-2 text-sm font-semibold text-foreground hover:text-primary">
                        {item.video.title}
                      </h3>
                    </Link>
                    <Link
                      href={`/channel/${item.video.channelHandle}`}
                      className="block truncate text-xs text-muted-foreground hover:text-foreground"
                    >
                      {item.video.channelName}
                    </Link>
                    <p className="text-xs text-muted-foreground">
                      {item.video.viewsCount.toLocaleString()} views · Added{" "}
                      {formatRelativeDate(item.addedAt)}
                    </p>
                  </div>
                </div>

                {playlist.isOwner && (
                  <div className="flex shrink-0 items-center justify-end gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={idx === 0 || isMutating}
                      onClick={() => moveItem(idx, -1)}
                      aria-label={`Move ${item.video.title} up`}
                    >
                      <ArrowUp className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={idx === playlist.items.length - 1 || isMutating}
                      onClick={() => moveItem(idx, 1)}
                      aria-label={`Move ${item.video.title} down`}
                    >
                      <ArrowDown className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={isMutating}
                      onClick={() =>
                        void submitSafely(() =>
                          removeItemMutation.mutateAsync({
                            playlistPublicId: playlist.publicId,
                            videoPublicId: item.video.publicId,
                          })
                        )
                      }
                      className="text-destructive hover:text-destructive"
                      aria-label={`Remove ${item.video.title} from playlist`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {playlist.isOwner && (
        <>
          <CreateOrEditPlaylistDialog
            open={editOpen}
            onOpenChange={setEditOpen}
            mode="edit"
            playlistPublicId={playlist.publicId}
            initialTitle={playlist.title}
            initialDescription={playlist.description}
            initialVisibility={playlist.visibility === "public" ? "public" : "private"}
          />

          <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete “{playlist.title}”?</AlertDialogTitle>
                <AlertDialogDescription>
                  This playlist and its item ordering will be removed permanently.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={deletePlaylistMutation.isPending}>
                  Cancel
                </AlertDialogCancel>
                <AlertDialogAction
                  disabled={deletePlaylistMutation.isPending}
                  onClick={(e) => {
                    e.preventDefault();
                    void submitSafely(() =>
                      deletePlaylistMutation.mutateAsync({
                        playlistPublicId: playlist.publicId,
                      })
                    );
                  }}
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                >
                  {deletePlaylistMutation.isPending ? "Deleting..." : "Delete Playlist"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      )}
    </div>
  );
}
