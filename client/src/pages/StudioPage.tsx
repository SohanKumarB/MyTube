import { useAuth } from "@/_core/hooks/useAuth";
import { AIStatusBanner } from "@/components/common/AIStatusBanner";
import { EmptyState } from "@/components/common/EmptyState";
import { StudioTranscriptSearchPanel } from "@/components/studio/StudioTranscriptSearchPanel";
import { TranscriptManagerDialog } from "@/components/studio/TranscriptManagerDialog";
import { Skeleton } from "@/components/ui/skeleton";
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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { formatRelativeDate } from "@/lib/format";
import { uploadBinaryWithProgress } from "@/lib/mediaUpload";
import { invalidateStudioVideoLifecycleCaches } from "@/lib/studioAi";
import { trpc } from "@/lib/trpc";
import { formatDuration } from "@/lib/youtube";
import {
  BarChart3,
  ExternalLink,
  Eye,
  Film,
  Globe,
  ImagePlus,
  LoaderCircle,
  Lock,
  Pencil,
  Sparkles,
  Subtitles,
  Trash2,
  Upload,
  User as UserIcon,
} from "lucide-react";
import { Suspense, lazy, useEffect, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";

const LazyCreatorAnalyticsTab = lazy(() =>
  import("@/components/analytics/CreatorAnalyticsTab").then((mod) => ({
    default: mod.CreatorAnalyticsTab,
  }))
);

const LazyVideoAiStudioDialog = lazy(() =>
  import("@/components/studio/VideoAiStudioDialog").then((mod) => ({
    default: mod.VideoAiStudioDialog,
  }))
);

function AnalyticsTabFallback() {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[1, 2, 3, 4].map((idx) => (
          <Skeleton key={idx} className="h-28 w-full rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-80 w-full rounded-xl" />
    </div>
  );
}

export default function StudioPage() {
  const { user, isAuthenticated, loading } = useAuth();
  const utils = trpc.useUtils();

  const channelQuery = trpc.channel.mine.useQuery(undefined, { enabled: isAuthenticated });
  const videosQuery = trpc.video.listMine.useQuery(undefined, { enabled: isAuthenticated });
  const categoriesQuery = trpc.categories.list.useQuery(undefined, { staleTime: 60_000 });

  // Edit video dialog state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editVisibility, setEditVisibility] = useState<"public" | "unlisted" | "private">("public");
  const [editCategoryId, setEditCategoryId] = useState<string>("");
  const [deletingVideo, setDeletingVideo] = useState<{ publicId: string; title: string } | null>(null);
  const [transcriptVideo, setTranscriptVideo] = useState<{
    publicId: string;
    title: string;
    status: "ready" | "processing" | "blocked";
  } | null>(null);
  const [aiVideo, setAiVideo] = useState<{
    publicId: string;
    title: string;
    status: "ready" | "processing" | "blocked";
  } | null>(null);
  const [activeTab, setActiveTab] = useState<string>("content");

  // Channel form state
  const [chName, setChName] = useState("");
  const [chHandle, setChHandle] = useState("");
  const [chBio, setChBio] = useState("");
  const [chAvatarUrl, setChAvatarUrl] = useState<string | null>(null);
  const [chBannerUrl, setChBannerUrl] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);

  useEffect(() => {
    if (channelQuery.data) {
      setChName(channelQuery.data.displayName);
      setChHandle(channelQuery.data.handle);
      setChBio(channelQuery.data.bio ?? "");
      setChAvatarUrl(channelQuery.data.avatarUrl ?? null);
      setChBannerUrl(channelQuery.data.bannerUrl ?? null);
    } else if (user) {
      setChName(user.name || "");
    }
  }, [channelQuery.data, user]);

  const createChannelMutation = trpc.channel.create.useMutation({
    onSuccess: async () => {
      await utils.channel.mine.invalidate();
      toast.success("Channel created!");
    },
    onError: (err) => toast.error(err.message),
  });

  const updateChannelMutation = trpc.channel.update.useMutation({
    onSuccess: async () => {
      await Promise.all([utils.channel.mine.invalidate(), utils.video.listMine.invalidate()]);
      toast.success("Channel profile saved");
    },
    onError: (err) => toast.error(err.message),
  });

  const invalidateVideoLifecycleFor = (publicId: string) =>
    invalidateStudioVideoLifecycleCaches(
      {
        invalidateVideoListMine: () => utils.video.listMine.invalidate(),
        invalidateVideoListFeed: () => utils.video.listFeed.invalidate(),
        invalidateVideoById: (input) => utils.video.getById.invalidate(input),
        invalidateIntelligence: (input) => utils.ai.getVideoIntelligence.invalidate(input),
        invalidateTranscript: (input) => utils.transcript.get.invalidate(input),
        invalidateMyTranscriptSearch: () => utils.ai.searchMyTranscripts.invalidate(),
        invalidatePublicTranscriptSearch: () => utils.ai.searchTranscripts.invalidate(),
      },
      publicId
    );

  const updateVideoMutation = trpc.video.update.useMutation({
    onSuccess: async (_data, variables) => {
      await invalidateVideoLifecycleFor(variables.publicId);
      setEditingId(null);
      toast.success("Video updated");
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteVideoMutation = trpc.video.delete.useMutation({
    onSuccess: async (_data, variables) => {
      await invalidateVideoLifecycleFor(variables.publicId);
      toast.success("Video deleted");
    },
    onError: (err) => toast.error(err.message),
  });

  const handleAssetUpload = async (file: File | undefined, bucket: "avatars" | "banners") => {
    if (!file) return;
    setUploadingImage(true);
    try {
      const uploaded = await uploadBinaryWithProgress(
        `/api/media/upload/image?bucket=${bucket}`,
        file,
        file.type || "image/jpeg"
      );
      if (uploaded.url) {
        if (bucket === "avatars") setChAvatarUrl(uploaded.url);
        else setChBannerUrl(uploaded.url);
      }
      toast.success(`${bucket === "avatars" ? "Avatar" : "Banner"} uploaded — click Save Channel to apply`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Image upload failed.");
    } finally {
      setUploadingImage(false);
    }
  };

  if (loading) {
    return <div className="py-12 text-center text-sm text-muted-foreground">Loading Studio...</div>;
  }

  if (!isAuthenticated) {
    return (
      <div className="mx-auto max-w-xl py-8">
        <EmptyState
          icon={Lock}
          title="Sign in to access Creator Studio"
          description="Manage your channel profile, uploaded videos, and visibility settings."
          primaryAction={{ label: "Sign In", href: "/auth" }}
          secondaryAction={{ label: "Open Study Mode", href: "/study" }}
        />
      </div>
    );
  }

  const myVideos = videosQuery.data ?? [];
  const totalViews = myVideos.reduce((acc, v) => acc + v.viewsCount, 0);
  const publicCount = myVideos.filter((v) => v.visibility === "public").length;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Creator Studio"
        title="Content & Channel Management"
        description="Manage uploaded videos, visibility permissions, and your creator channel."
        actions={
          <>
            {channelQuery.data && (
              <Button asChild variant="outline" size="sm" className="gap-1.5">
                <Link href={`/channel/${channelQuery.data.handle}`}>
                  <ExternalLink className="h-4 w-4" />
                  View Channel
                </Link>
              </Button>
            )}
            <Button asChild size="sm" className="gap-1.5">
              <Link href="/upload">
                <Upload className="h-4 w-4" />
                Upload Video
              </Link>
            </Button>
          </>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardDescription className="text-xs font-semibold uppercase tracking-wider">
              Total Videos
            </CardDescription>
            <Film className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{myVideos.length}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardDescription className="text-xs font-semibold uppercase tracking-wider">
              Public Videos
            </CardDescription>
            <Globe className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{publicCount}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardDescription className="text-xs font-semibold uppercase tracking-wider">
              Total Views
            </CardDescription>
            <Eye className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{totalViews.toLocaleString()}</div>
          </CardContent>
        </Card>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="content" className="gap-1.5">
            <Film className="h-3.5 w-3.5" /> Videos ({myVideos.length})
          </TabsTrigger>
          <TabsTrigger value="ai" className="gap-1.5">
            <Sparkles className="h-3.5 w-3.5" /> AI &amp; Transcripts
          </TabsTrigger>
          <TabsTrigger value="analytics" className="gap-1.5">
            <BarChart3 className="h-3.5 w-3.5" /> Analytics
          </TabsTrigger>
          <TabsTrigger value="channel" className="gap-1.5">
            <UserIcon className="h-3.5 w-3.5" /> Channel Profile
          </TabsTrigger>
        </TabsList>

        <TabsContent value="content" className="mt-4">
          {myVideos.length === 0 ? (
            <EmptyState
              icon={Film}
              title="No videos uploaded yet"
              description="Upload your first video to manage titles, visibility, and playback."
              primaryAction={{ label: "Upload First Video", href: "/upload" }}
            />
          ) : (
            <Card>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Video</TableHead>
                    <TableHead>Visibility</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Duration</TableHead>
                    <TableHead>Views</TableHead>
                    <TableHead>Uploaded</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {myVideos.map((video) => (
                    <TableRow key={video.publicId}>
                      <TableCell>
                        <Link
                          href={`/watch/${video.publicId}`}
                          className="font-semibold text-foreground hover:text-primary line-clamp-1"
                        >
                          {video.title}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="capitalize">
                          {video.visibility}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            video.status === "blocked"
                              ? "destructive"
                              : video.status === "processing"
                                ? "secondary"
                                : "outline"
                          }
                          className="capitalize"
                        >
                          {video.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="tabular-nums text-xs text-muted-foreground">
                        {formatDuration(video.durationSeconds)}
                      </TableCell>
                      <TableCell className="tabular-nums text-xs text-muted-foreground">
                        {video.viewsCount.toLocaleString()}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatRelativeDate(video.createdAt)}
                      </TableCell>
                      <TableCell className="text-right space-x-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Manage captions for ${video.title}`}
                          disabled={video.status === "blocked"}
                          title={
                            video.status === "blocked"
                              ? "Blocked videos cannot be modified"
                              : video.hasCaptions
                                ? "Captions active — click to manage transcript"
                                : "Add captions or transcript"
                          }
                          onClick={() => {
                            if (video.status === "blocked") return;
                            setTranscriptVideo({
                              publicId: video.publicId,
                              title: video.title,
                              status: video.status,
                            });
                          }}
                        >
                          <Subtitles
                            className={`h-4 w-4 ${video.hasCaptions ? "text-primary" : ""}`}
                          />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Manage AI insights for ${video.title}`}
                          disabled={video.status === "blocked"}
                          title={
                            video.status === "blocked"
                              ? "Blocked videos cannot use AI tools"
                              : "Manage AI summary, chapters, and learning notes"
                          }
                          onClick={() => {
                            if (video.status === "blocked") return;
                            setAiVideo({
                              publicId: video.publicId,
                              title: video.title,
                              status: video.status,
                            });
                          }}
                        >
                          <Sparkles className="h-4 w-4 text-primary" />
                        </Button>
                        <Button
                          asChild
                          variant="ghost"
                          size="icon"
                          aria-label={`View performance for ${video.title}`}
                        >
                          <Link href={`/studio/videos/${video.publicId}`}>
                            <BarChart3 className="h-4 w-4" />
                          </Link>
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Edit ${video.title}`}
                          disabled={video.status === "blocked"}
                          title={
                            video.status === "blocked"
                              ? "Blocked videos cannot be edited"
                              : undefined
                          }
                          onClick={() => {
                            if (video.status === "blocked") return;
                            setEditingId(video.publicId);
                            setEditTitle(video.title);
                            setEditDescription(video.description ?? "");
                            setEditVisibility(video.visibility);
                            setEditCategoryId(video.categoryId ? String(video.categoryId) : "");
                          }}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="text-destructive"
                          aria-label={`Delete ${video.title}`}
                          disabled={deleteVideoMutation.isPending}
                          onClick={() =>
                            setDeletingVideo({ publicId: video.publicId, title: video.title })
                          }
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="ai" className="mt-4 space-y-4">
          <StudioTranscriptSearchPanel
            onOpenAiForVideo={(video) => {
              if (video.status === "blocked") return;
              setAiVideo(video);
            }}
          />
        </TabsContent>

        <TabsContent value="analytics" className="mt-4">
          {activeTab === "analytics" && (
            <Suspense fallback={<AnalyticsTabFallback />}>
              <LazyCreatorAnalyticsTab />
            </Suspense>
          )}
        </TabsContent>

        <TabsContent value="channel" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {channelQuery.data ? "Customize Channel" : "Create Your Channel"}
              </CardTitle>
              <CardDescription>
                Set your public channel handle, display name, bio, avatar, and banner.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (channelQuery.data) {
                    updateChannelMutation.mutate({
                      displayName: chName,
                      handle: chHandle,
                      bio: chBio,
                      avatarUrl: chAvatarUrl,
                      bannerUrl: chBannerUrl,
                    });
                  } else {
                    createChannelMutation.mutate({
                      displayName: chName,
                      handle: chHandle,
                      bio: chBio,
                    });
                  }
                }}
                className="space-y-4 max-w-2xl"
              >
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="studio-ch-name">Channel Name</Label>
                    <Input
                      id="studio-ch-name"
                      value={chName}
                      onChange={(e) => setChName(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="studio-ch-handle">Handle</Label>
                    <Input
                      id="studio-ch-handle"
                      value={chHandle}
                      onChange={(e) => setChHandle(e.target.value)}
                      placeholder="my-channel"
                      required
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="studio-ch-bio">Bio</Label>
                  <Textarea
                    id="studio-ch-bio"
                    rows={3}
                    value={chBio}
                    onChange={(e) => setChBio(e.target.value)}
                    maxLength={500}
                  />
                </div>
                {channelQuery.data && (
                  <div className="flex flex-wrap gap-3">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 py-2 text-xs font-semibold hover:bg-muted">
                      <ImagePlus className="h-4 w-4" />
                      Upload Avatar
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="sr-only"
                        onChange={(e) => void handleAssetUpload(e.target.files?.[0], "avatars")}
                      />
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 py-2 text-xs font-semibold hover:bg-muted">
                      <ImagePlus className="h-4 w-4" />
                      Upload Banner
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="sr-only"
                        onChange={(e) => void handleAssetUpload(e.target.files?.[0], "banners")}
                      />
                    </label>
                  </div>
                )}
                <Button
                  type="submit"
                  disabled={
                    uploadingImage ||
                    createChannelMutation.isPending ||
                    updateChannelMutation.isPending
                  }
                >
                  {(createChannelMutation.isPending || updateChannelMutation.isPending) && (
                    <LoaderCircle className="mr-2 h-4 w-4 animate-spin" />
                  )}
                  {channelQuery.data ? "Save Channel" : "Create Channel"}
                </Button>
              </form>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Edit Video Dialog */}
      <Dialog open={Boolean(editingId)} onOpenChange={(open) => !open && setEditingId(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Video</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!editingId) return;
              updateVideoMutation.mutate({
                publicId: editingId,
                title: editTitle,
                description: editDescription,
                visibility: editVisibility,
                categoryId: editCategoryId ? Number(editCategoryId) : null,
              });
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <Label htmlFor="edit-title">Title</Label>
              <Input
                id="edit-title"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-desc">Description</Label>
              <Textarea
                id="edit-desc"
                rows={3}
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Category</Label>
                <Select value={editCategoryId} onValueChange={setEditCategoryId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Category" />
                  </SelectTrigger>
                  <SelectContent>
                    {(categoriesQuery.data ?? []).map((cat) => (
                      <SelectItem key={cat.id} value={String(cat.id)}>
                        {cat.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Visibility</Label>
                <Select
                  value={editVisibility}
                  onValueChange={(v) => setEditVisibility(v as "public" | "unlisted" | "private")}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="public">Public</SelectItem>
                    <SelectItem value="unlisted">Unlisted</SelectItem>
                    <SelectItem value="private">Private</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <DialogFooter>
              <Button type="submit" disabled={updateVideoMutation.isPending}>
                Save Changes
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Video Confirmation Dialog */}
      <AlertDialog
        open={Boolean(deletingVideo)}
        onOpenChange={(open) => !open && setDeletingVideo(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete video permanently?</AlertDialogTitle>
            <AlertDialogDescription>
              “{deletingVideo?.title}” and its stored media files will be permanently removed. This
              action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (!deletingVideo) return;
                deleteVideoMutation.mutate({ publicId: deletingVideo.publicId });
                setDeletingVideo(null);
              }}
            >
              Delete Video
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AIStatusBanner />

      <TranscriptManagerDialog
        open={Boolean(transcriptVideo)}
        onOpenChange={(open) => !open && setTranscriptVideo(null)}
        videoPublicId={transcriptVideo?.publicId ?? ""}
        videoTitle={transcriptVideo?.title ?? ""}
        onOpenAiStudio={
          transcriptVideo
            ? () => {
                const target = transcriptVideo;
                setTranscriptVideo(null);
                setAiVideo(target);
              }
            : undefined
        }
      />

      {aiVideo && (
        <Suspense fallback={null}>
          <LazyVideoAiStudioDialog
            open={Boolean(aiVideo)}
            onOpenChange={(open) => !open && setAiVideo(null)}
            videoPublicId={aiVideo.publicId}
            videoTitle={aiVideo.title}
            videoStatus={aiVideo.status}
            onOpenTranscriptManager={() => {
              const target = aiVideo;
              setAiVideo(null);
              setTranscriptVideo(target);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
