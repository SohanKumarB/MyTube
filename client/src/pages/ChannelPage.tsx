import { useAuth } from "@/_core/hooks/useAuth";
import { EmptyState } from "@/components/common/EmptyState";
import { SubscribeButton } from "@/components/video/SubscribeButton";
import { VideoCard, VideoGridSkeleton } from "@/components/video/VideoCard";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { formatRelativeDate } from "@/lib/format";
import { uploadBinaryWithProgress } from "@/lib/mediaUpload";
import { trpc } from "@/lib/trpc";
import { Film, Globe, ImagePlus, ListVideo, LoaderCircle, Pencil, Play, Users, UserX } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { toast } from "sonner";

export default function ChannelPage() {
  const params = useParams<{ handle: string }>();
  const [, setLocation] = useLocation();
  const { user } = useAuth();
  const handle = params.handle ?? "";
  const utils = trpc.useUtils();

  const channelQuery = trpc.channel.byHandle.useQuery(
    { handle },
    { enabled: Boolean(handle), retry: false }
  );

  const canViewSubscribers = Boolean(
    channelQuery.data?.isOwner || user?.role === "admin"
  );

  const publicPlaylistsQuery = trpc.playlist.listByChannel.useQuery(
    { channelHandle: handle },
    { enabled: Boolean(handle) && Boolean(channelQuery.data), staleTime: 15_000 }
  );

  const subscribersQuery = trpc.subscription.listSubscribers.useQuery(
    { channelHandle: handle, limit: 30, offset: 0 },
    { enabled: Boolean(handle) && canViewSubscribers, retry: false }
  );

  const [editOpen, setEditOpen] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [nextHandle, setNextHandle] = useState("");
  const [bio, setBio] = useState("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [bannerUrl, setBannerUrl] = useState<string | null>(null);
  const [uploadingAsset, setUploadingAsset] = useState<"avatar" | "banner" | null>(null);

  useEffect(() => {
    if (channelQuery.data?.channel) {
      const ch = channelQuery.data.channel;
      setDisplayName(ch.displayName);
      setNextHandle(ch.handle);
      setBio(ch.bio ?? "");
      setAvatarUrl(ch.avatarUrl ?? null);
      setBannerUrl(ch.bannerUrl ?? null);
    }
  }, [channelQuery.data?.channel]);

  const updateMutation = trpc.channel.update.useMutation({
    onSuccess: async (updated) => {
      await Promise.all([
        utils.channel.byHandle.invalidate(),
        utils.channel.mine.invalidate(),
      ]);
      setEditOpen(false);
      toast.success("Channel updated");
      if (updated.handle !== handle) {
        setLocation(`/channel/${updated.handle}`);
      }
    },
    onError: (err) => {
      toast.error(err.message || "Could not update channel.");
    },
  });

  const uploadImage = async (file: File | undefined, bucket: "avatars" | "banners") => {
    if (!file) return;
    setUploadingAsset(bucket === "avatars" ? "avatar" : "banner");
    try {
      const uploaded = await uploadBinaryWithProgress(
        `/api/media/upload/image?bucket=${bucket}`,
        file,
        file.type || "image/jpeg"
      );
      if (uploaded.url) {
        if (bucket === "avatars") setAvatarUrl(uploaded.url);
        else setBannerUrl(uploaded.url);
      }
      toast.success(bucket === "avatars" ? "Avatar uploaded" : "Banner uploaded");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Image upload failed.");
    } finally {
      setUploadingAsset(null);
    }
  };

  if (channelQuery.isLoading) {
    return <VideoGridSkeleton count={3} />;
  }

  if (channelQuery.isError || !channelQuery.data) {
    return (
      <EmptyState
        icon={UserX}
        title="Channel not found"
        description={`No channel exists with handle @${handle}.`}
        primaryAction={{ label: "Go Home", href: "/" }}
        secondaryAction={{ label: "Explore Videos", href: "/explore" }}
      />
    );
  }

  const { channel, isOwner, videos, subscriberCount } = channelQuery.data;
  const initials = channel.displayName
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="space-y-6">
      <Card className="overflow-hidden border-border">
        <div className="h-36 w-full bg-gradient-to-r from-[#155b3b]/25 via-accent to-secondary sm:h-48 overflow-hidden">
          {channel.bannerUrl && (
            <img
              src={channel.bannerUrl}
              alt={`${channel.displayName} banner`}
              className="h-full w-full object-cover"
            />
          )}
        </div>
        <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <Avatar className="-mt-12 h-20 w-20 border-4 border-card shadow-sm sm:-mt-14 sm:h-24 sm:w-24">
              {channel.avatarUrl && (
                <AvatarImage src={channel.avatarUrl} alt={channel.displayName} />
              )}
              <AvatarFallback className="bg-primary text-primary-foreground text-xl font-bold">
                {initials || "MT"}
              </AvatarFallback>
            </Avatar>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-2xl font-bold tracking-tight text-foreground">
                  {channel.displayName}
                </h1>
                {isOwner && <Badge variant="secondary">Your Channel</Badge>}
              </div>
              <p className="text-sm text-muted-foreground">
                @{channel.handle} · {subscriberCount.toLocaleString()} subscriber
                {subscriberCount === 1 ? "" : "s"} · {videos.length} video
                {videos.length === 1 ? "" : "s"}
              </p>
              {channel.bio && (
                <p className="mt-1.5 max-w-2xl text-xs text-muted-foreground line-clamp-2">
                  {channel.bio}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!isOwner && <SubscribeButton channelHandle={channel.handle} size="default" />}

            {isOwner && (
              <Dialog open={editOpen} onOpenChange={setEditOpen}>
                <DialogTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-1.5 shrink-0">
                    <Pencil className="h-4 w-4" />
                    Edit Channel
                  </Button>
                </DialogTrigger>
                <DialogContent className="sm:max-w-lg">
                  <DialogHeader>
                    <DialogTitle>Edit Channel Profile</DialogTitle>
                    <DialogDescription>
                      Customize your channel name, unique handle, bio, avatar, and banner.
                    </DialogDescription>
                  </DialogHeader>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      updateMutation.mutate({
                        displayName,
                        handle: nextHandle,
                        bio,
                        avatarUrl,
                        bannerUrl,
                      });
                    }}
                    className="space-y-4"
                  >
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label htmlFor="ch-name">Channel Name</Label>
                        <Input
                          id="ch-name"
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          required
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="ch-handle">Handle</Label>
                        <Input
                          id="ch-handle"
                          value={nextHandle}
                          onChange={(e) => setNextHandle(e.target.value)}
                          required
                        />
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="ch-bio">Bio</Label>
                      <Textarea
                        id="ch-bio"
                        rows={3}
                        value={bio}
                        onChange={(e) => setBio(e.target.value)}
                        maxLength={500}
                      />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted">
                        <ImagePlus className="h-3.5 w-3.5" />
                        {uploadingAsset === "avatar" ? "Uploading..." : "Upload Avatar"}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="sr-only"
                          onChange={(e) => void uploadImage(e.target.files?.[0], "avatars")}
                        />
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted">
                        <ImagePlus className="h-3.5 w-3.5" />
                        {uploadingAsset === "banner" ? "Uploading..." : "Upload Banner"}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="sr-only"
                          onChange={(e) => void uploadImage(e.target.files?.[0], "banners")}
                        />
                      </label>
                    </div>
                    <DialogFooter>
                      <Button type="submit" disabled={updateMutation.isPending || Boolean(uploadingAsset)}>
                        {updateMutation.isPending && <LoaderCircle className="mr-2 h-4 w-4 animate-spin" />}
                        Save Changes
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>
            )}
          </div>
        </CardContent>
      </Card>

      <Tabs defaultValue="videos">
        <TabsList>
          <TabsTrigger value="videos" className="gap-1.5">
            <Film className="h-3.5 w-3.5" /> Videos ({videos.length})
          </TabsTrigger>
          <TabsTrigger value="playlists" className="gap-1.5">
            <ListVideo className="h-3.5 w-3.5" /> Playlists ({(publicPlaylistsQuery.data ?? []).length})
          </TabsTrigger>
          {canViewSubscribers && (
            <TabsTrigger value="subscribers" className="gap-1.5">
              <Users className="h-3.5 w-3.5" /> Subscribers ({subscriberCount})
            </TabsTrigger>
          )}
          <TabsTrigger value="about">About</TabsTrigger>
        </TabsList>

        <TabsContent value="videos" className="mt-4">
          {videos.length === 0 ? (
            <EmptyState
              icon={Film}
              title={`No videos on @${channel.handle} yet`}
              description={
                isOwner
                  ? "Upload your first video to start building your channel."
                  : "This creator hasn’t published any public videos yet."
              }
              primaryAction={isOwner ? { label: "Upload a Video", href: "/upload" } : undefined}
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {videos.map((video) => (
                <VideoCard
                  key={video.publicId}
                  video={{
                    publicId: video.publicId,
                    title: video.title,
                    thumbnailUrl: video.thumbnailUrl,
                    durationSeconds: video.durationSeconds,
                    viewsCount: video.viewsCount,
                    likesCount: video.likesCount,
                    commentsCount: video.commentsCount,
                    channelHandle: video.channelHandle,
                    channelName: video.channelName,
                    channelAvatarUrl: video.channelAvatarUrl,
                    createdAtLabel: formatRelativeDate(video.createdAt),
                  }}
                />
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="playlists" className="mt-4">
          {(publicPlaylistsQuery.data ?? []).length === 0 ? (
            <EmptyState
              icon={ListVideo}
              title={`No public playlists on @${channel.handle} yet`}
              description="Public playlists curated by this creator will appear here."
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {(publicPlaylistsQuery.data ?? []).map((playlist) => (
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
                          <ListVideo className="h-8 w-8" />
                        </div>
                      )}
                      <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded bg-black/80 px-2 py-0.5 text-[11px] font-semibold text-white">
                        <Play className="h-3 w-3" />
                        {playlist.videoCount} video{playlist.videoCount === 1 ? "" : "s"}
                      </span>
                    </div>
                  </Link>
                  <CardContent className="space-y-1.5 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <Link href={`/playlists/${playlist.publicId}`} className="min-w-0">
                        <h3 className="truncate font-semibold text-foreground hover:text-primary">
                          {playlist.title}
                        </h3>
                      </Link>
                      <Badge variant="outline" className="shrink-0 gap-1 text-[10px]">
                        <Globe className="h-3 w-3" />
                        Public
                      </Badge>
                    </div>
                    {playlist.description && (
                      <p className="line-clamp-2 text-xs text-muted-foreground">
                        {playlist.description}
                      </p>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        {canViewSubscribers && (
          <TabsContent value="subscribers" className="mt-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Channel Subscribers</CardTitle>
                <CardDescription>
                  Only visible to you as the channel owner. Subscriber emails and private account details are never shown.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {subscribersQuery.isLoading ? (
                  <p className="text-xs text-muted-foreground">Loading subscribers...</p>
                ) : (subscribersQuery.data?.items ?? []).length === 0 ? (
                  <p className="text-xs text-muted-foreground">No subscribers yet.</p>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {(subscribersQuery.data?.items ?? []).map((sub, idx) => (
                      <div
                        key={`${sub.handle ?? sub.displayName}-${idx}`}
                        className="flex items-center gap-3 rounded-lg border border-border p-3"
                      >
                        <Avatar className="h-9 w-9 border border-border">
                          {sub.avatarUrl && <AvatarImage src={sub.avatarUrl} alt={sub.displayName} />}
                          <AvatarFallback className="bg-secondary text-xs font-bold">
                            {sub.displayName.slice(0, 2).toUpperCase()}
                          </AvatarFallback>
                        </Avatar>
                        <div className="min-w-0 flex-1">
                          {sub.handle ? (
                            <Link
                              href={`/channel/${sub.handle}`}
                              className="block truncate text-sm font-semibold hover:text-primary"
                            >
                              {sub.displayName}
                            </Link>
                          ) : (
                            <span className="block truncate text-sm font-semibold">
                              {sub.displayName}
                            </span>
                          )}
                          <span className="text-[11px] text-muted-foreground">
                            Subscribed {formatRelativeDate(sub.subscribedAt)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        )}

        <TabsContent value="about" className="mt-4">
          <Card>
            <CardContent className="space-y-2 p-5 text-sm">
              <p className="font-semibold text-foreground">About {channel.displayName}</p>
              <p className="text-muted-foreground whitespace-pre-wrap">
                {channel.bio || "No channel description provided yet."}
              </p>
              <p className="pt-2 text-xs text-muted-foreground">
                Joined {new Date(channel.createdAt).toLocaleDateString()}
              </p>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
