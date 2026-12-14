import { useAuth } from "@/_core/hooks/useAuth";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CreateOrEditPlaylistDialog } from "@/components/video/CreatePlaylistDialog";
import { WatchLaterPanel } from "@/components/video/WatchLaterPanel";
import { formatRelativeDate } from "@/lib/format";
import { submitSafely } from "@/lib/pagination";
import { loadPlaylists } from "@/lib/playlist";
import { trpc } from "@/lib/trpc";
import {
  ArrowRight,
  Clock,
  Globe,
  GraduationCap,
  ListVideo,
  Lock,
  Pencil,
  Play,
  Plus,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { toast } from "sonner";

export default function PlaylistsPage() {
  const { isAuthenticated, loading } = useAuth();
  const utils = trpc.useUtils();
  const [, setLocation] = useLocation();
  const search = useSearch();
  const initialTab = new URLSearchParams(search).get("tab") === "watch-later" ? "watch-later" : "library";
  const [tab, setTab] = useState<string>(initialTab);
  const [createOpen, setCreateOpen] = useState(false);
  const [editingPlaylist, setEditingPlaylist] = useState<{
    publicId: string;
    title: string;
    description: string | null;
    visibility: "public" | "private";
  } | null>(null);
  const [deletingPublicId, setDeletingPublicId] = useState<string | null>(null);

  const studyPlaylists = useMemo(() => loadPlaylists(), []);

  useEffect(() => {
    const next = new URLSearchParams(search).get("tab") === "watch-later" ? "watch-later" : "library";
    setTab(next);
  }, [search]);

  const playlistsQuery = trpc.playlist.listMine.useQuery(undefined, {
    enabled: isAuthenticated,
    staleTime: 10_000,
  });

  const deleteMutation = trpc.playlist.delete.useMutation({
    onSuccess: async () => {
      await utils.playlist.listMine.invalidate();
      toast.success("Playlist deleted");
      setDeletingPublicId(null);
    },
    onError: (err) => toast.error(err.message || "Could not delete playlist."),
  });

  const userPlaylists = playlistsQuery.data ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Library"
        title={tab === "watch-later" ? "Watch Later" : "Playlists"}
        description="Organize your saved videos, Watch Later queue, and Study Mode playlists."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {isAuthenticated && (
              <Button size="sm" className="gap-1.5" onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" />
                New Playlist
              </Button>
            )}
            <Button asChild size="sm" variant="outline" className="gap-1.5">
              <Link href="/study">
                <GraduationCap className="h-4 w-4" />
                Study Playlists ({studyPlaylists.length})
              </Link>
            </Button>
          </div>
        }
      />

      <Tabs
        value={tab}
        onValueChange={(value) => {
          setTab(value);
          setLocation(value === "watch-later" ? "/playlists?tab=watch-later" : "/playlists");
        }}
      >
        <TabsList>
          <TabsTrigger value="library" className="gap-1.5">
            <ListVideo className="h-3.5 w-3.5" /> Playlists
            {isAuthenticated && userPlaylists.length > 0 ? ` (${userPlaylists.length})` : ""}
          </TabsTrigger>
          <TabsTrigger value="watch-later" className="gap-1.5">
            <Clock className="h-3.5 w-3.5" /> Watch Later
          </TabsTrigger>
          <TabsTrigger value="study" className="gap-1.5">
            <GraduationCap className="h-3.5 w-3.5" /> Study Mode ({studyPlaylists.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="library" className="mt-4">
          {loading || (isAuthenticated && playlistsQuery.isLoading) ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[1, 2, 3].map((idx) => (
                <Skeleton key={idx} className="h-56 w-full rounded-xl" />
              ))}
            </div>
          ) : !isAuthenticated ? (
            <EmptyState
              icon={ListVideo}
              title="Sign in to manage playlists"
              description="Create public or private video playlists synced to your MyTube account."
              primaryAction={{ label: "Sign In", href: "/auth" }}
              secondaryAction={{ label: "Open Study Playlists", href: "/study" }}
            />
          ) : playlistsQuery.isError ? (
            <EmptyState
              icon={ListVideo}
              title="Could not load playlists"
              description={playlistsQuery.error.message || "Please try again."}
              primaryAction={{ label: "Retry", onClick: () => void playlistsQuery.refetch() }}
            />
          ) : userPlaylists.length === 0 ? (
            <EmptyState
              icon={ListVideo}
              title="No custom playlists yet"
              description="Create your first playlist to organize tutorials, favorites, and curated collections."
              primaryAction={{ label: "Create Playlist", onClick: () => setCreateOpen(true) }}
              secondaryAction={{ label: "Explore Videos", href: "/explore" }}
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {userPlaylists.map((playlist) => (
                <Card key={playlist.publicId} className="group overflow-hidden">
                  <Link href={`/playlists/${playlist.publicId}`} className="block">
                    <div className="relative aspect-video w-full overflow-hidden bg-muted">
                      {playlist.thumbnailUrl ? (
                        <img
                          src={playlist.thumbnailUrl}
                          alt={playlist.title}
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center bg-accent/50 text-muted-foreground">
                          <ListVideo className="h-9 w-9" />
                        </div>
                      )}
                      <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded bg-black/80 px-2 py-0.5 text-[11px] font-semibold text-white">
                        <Play className="h-3 w-3" />
                        {playlist.videoCount} video{playlist.videoCount === 1 ? "" : "s"}
                      </span>
                    </div>
                  </Link>

                  <CardContent className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <Link href={`/playlists/${playlist.publicId}`}>
                          <h3 className="truncate font-semibold text-foreground hover:text-primary">
                            {playlist.title}
                          </h3>
                        </Link>
                        {playlist.description && (
                          <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                            {playlist.description}
                          </p>
                        )}
                      </div>
                      <Badge variant="outline" className="shrink-0 gap-1 text-[10px] capitalize">
                        {playlist.visibility === "public" ? (
                          <Globe className="h-3 w-3" />
                        ) : (
                          <Lock className="h-3 w-3" />
                        )}
                        {playlist.visibility}
                      </Badge>
                    </div>

                    <div className="flex items-center justify-between pt-1 text-xs text-muted-foreground">
                      <span>Updated {formatRelativeDate(playlist.updatedAt)}</span>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          aria-label={`Edit ${playlist.title}`}
                          onClick={() =>
                            setEditingPlaylist({
                              publicId: playlist.publicId,
                              title: playlist.title,
                              description: playlist.description,
                              visibility:
                                playlist.visibility === "public" ? "public" : "private",
                            })
                          }
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-destructive hover:text-destructive"
                          aria-label={`Delete ${playlist.title}`}
                          onClick={() => setDeletingPublicId(playlist.publicId)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="watch-later" className="mt-4">
          <WatchLaterPanel />
        </TabsContent>

        <TabsContent value="study" className="mt-4 space-y-3">
          {studyPlaylists.length === 0 ? (
            <EmptyState
              icon={GraduationCap}
              title="No Study Mode playlists saved"
              description="Import a YouTube playlist in Study Mode to track lessons without distractions."
              primaryAction={{ label: "Add Study Playlist", href: "/study" }}
            />
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {studyPlaylists.map((playlist) => {
                const done = playlist.videos.filter((v) => v.completed).length;
                return (
                  <Card key={playlist.playlistId} className="hover:border-primary/50 transition-colors">
                    <CardContent className="flex items-center justify-between gap-4 p-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="truncate font-semibold text-foreground">{playlist.title}</h3>
                          <Badge variant="secondary" className="text-[10px]">
                            {done}/{playlist.videos.length}
                          </Badge>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Saved locally in Study Mode storage
                        </p>
                      </div>
                      <Button asChild size="sm" variant="outline" className="shrink-0 gap-1">
                        <Link href="/study">
                          Open <ArrowRight className="h-3.5 w-3.5" />
                        </Link>
                      </Button>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
          <div className="flex justify-end">
            <Button asChild size="sm" className="gap-1.5">
              <Link href="/study">
                <Plus className="h-4 w-4" /> Manage in Study Mode
              </Link>
            </Button>
          </div>
        </TabsContent>
      </Tabs>

      <CreateOrEditPlaylistDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        mode="create"
      />

      {editingPlaylist && (
        <CreateOrEditPlaylistDialog
          open={Boolean(editingPlaylist)}
          onOpenChange={(open) => {
            if (!open) setEditingPlaylist(null);
          }}
          mode="edit"
          playlistPublicId={editingPlaylist.publicId}
          initialTitle={editingPlaylist.title}
          initialDescription={editingPlaylist.description}
          initialVisibility={editingPlaylist.visibility}
        />
      )}

      <AlertDialog
        open={Boolean(deletingPublicId)}
        onOpenChange={(open) => {
          if (!open) setDeletingPublicId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete playlist?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the playlist permanently. The videos themselves will not be deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteMutation.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleteMutation.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (deletingPublicId) {
                  void submitSafely(() =>
                    deleteMutation.mutateAsync({ playlistPublicId: deletingPublicId })
                  );
                }
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleteMutation.isPending ? "Deleting..." : "Delete Playlist"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
