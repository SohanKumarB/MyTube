import { useAuth } from "@/_core/hooks/useAuth";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatFileSize } from "@/lib/format";
import { probeVideoMetadata, uploadBinaryWithProgress } from "@/lib/mediaUpload";
import { trpc } from "@/lib/trpc";
import { formatDuration } from "@/lib/youtube";
import { AlertCircle, Film, ImagePlus, LoaderCircle, Lock, UploadCloud } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";

export default function UploadPage() {
  const [, setLocation] = useLocation();
  const { isAuthenticated, loading } = useAuth();
  const utils = trpc.useUtils();
  const categoriesQuery = trpc.categories.list.useQuery(undefined, { staleTime: 60_000 });
  const createVideoMutation = trpc.video.create.useMutation();

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [thumbFile, setThumbFile] = useState<File | null>(null);
  const [autoThumbBlob, setAutoThumbBlob] = useState<Blob | null>(null);
  const [thumbPreviewUrl, setThumbPreviewUrl] = useState<string | null>(null);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [categoryId, setCategoryId] = useState<string>("");
  const [visibility, setVisibility] = useState<"public" | "unlisted" | "private">("public");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [isUploading, setIsUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    if (categoriesQuery.data?.length && !categoryId) {
      setCategoryId(String(categoriesQuery.data[0]!.id));
    }
  }, [categoriesQuery.data, categoryId]);

  useEffect(() => {
    return () => {
      if (thumbPreviewUrl) URL.revokeObjectURL(thumbPreviewUrl);
    };
  }, [thumbPreviewUrl]);

  const handleVideoChange = async (file: File | undefined) => {
    if (!file) return;
    setErrorMessage("");
    setVideoFile(file);
    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, "").slice(0, 120));
    }
    const meta = await probeVideoMetadata(file);
    setDurationSeconds(meta.durationSeconds);
    if (!thumbFile && meta.thumbnailBlob) {
      setAutoThumbBlob(meta.thumbnailBlob);
      if (thumbPreviewUrl) URL.revokeObjectURL(thumbPreviewUrl);
      setThumbPreviewUrl(URL.createObjectURL(meta.thumbnailBlob));
    }
  };

  const handleThumbChange = (file: File | undefined) => {
    if (!file) return;
    setThumbFile(file);
    setAutoThumbBlob(null);
    if (thumbPreviewUrl) URL.revokeObjectURL(thumbPreviewUrl);
    setThumbPreviewUrl(URL.createObjectURL(file));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!videoFile) {
      setErrorMessage("Please select a video file to upload.");
      return;
    }

    setErrorMessage("");
    setIsUploading(true);
    setUploadProgress(0);

    try {
      const uploadedVideo = await uploadBinaryWithProgress(
        "/api/media/upload/video",
        videoFile,
        videoFile.type || "application/octet-stream",
        setUploadProgress
      );

      let thumbnailStorageKey: string | null = null;
      const thumbSource = thumbFile ?? autoThumbBlob;
      if (thumbSource) {
        const uploadedThumb = await uploadBinaryWithProgress(
          "/api/media/upload/image?bucket=thumbnails",
          thumbSource,
          thumbFile ? thumbFile.type || "application/octet-stream" : "image/jpeg"
        );
        thumbnailStorageKey = uploadedThumb.storageKey;
      }

      const created = await createVideoMutation.mutateAsync({
        title: title.trim(),
        description: description.trim() || null,
        categoryId: categoryId ? Number(categoryId) : null,
        visibility,
        durationSeconds,
        videoStorageKey: uploadedVideo.storageKey,
        thumbnailStorageKey,
      });

      await Promise.all([
        utils.video.listFeed.invalidate(),
        utils.video.listMine.invalidate(),
      ]);

      toast.success("Video published!");
      setLocation(`/watch/${created.publicId}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to upload video.";
      setErrorMessage(msg);
      toast.error(msg);
    } finally {
      setIsUploading(false);
    }
  };

  if (loading) {
    return (
      <div className="py-12 text-center text-sm text-muted-foreground">
        Checking account session...
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="mx-auto max-w-xl py-8">
        <EmptyState
          icon={Lock}
          title="Sign in to upload videos"
          description="Create an account or sign in to upload videos, choose visibility, and manage your channel."
          primaryAction={{ label: "Sign In", href: "/auth" }}
          secondaryAction={{ label: "Open Study Mode", href: "/study" }}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <PageHeader
        eyebrow="Creator Upload"
        title="Upload Video"
        description="Upload MP4, WebM, MOV, or Ogg videos to secure local media storage."
        actions={<Badge variant="secondary">HTTP Range Streaming Ready</Badge>}
      />

      {errorMessage && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        <div className="grid grid-cols-1 gap-6 md:grid-cols-12">
          <Card className="md:col-span-7">
            <CardHeader>
              <CardTitle className="text-base">Video File</CardTitle>
              <CardDescription>MP4, WebM, MOV, or Ogg video file.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-border bg-muted/30 px-6 py-9 text-center transition-colors hover:border-primary/60 hover:bg-muted/50">
                <UploadCloud className="mb-3 h-10 w-10 text-primary" />
                {videoFile ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-center gap-2 text-sm font-semibold text-foreground">
                      <Film className="h-4 w-4 text-primary" />
                      <span className="max-w-[260px] truncate">{videoFile.name}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {formatFileSize(videoFile.size)}
                      {durationSeconds > 0 ? ` · ${formatDuration(durationSeconds)}` : ""}
                    </p>
                  </div>
                ) : (
                  <>
                    <span className="text-sm font-semibold text-foreground">
                      Click to choose a video file
                    </span>
                    <span className="mt-1 text-xs text-muted-foreground">
                      Validated by MIME &amp; file signature
                    </span>
                  </>
                )}
                <input
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime,video/ogg"
                  className="sr-only"
                  disabled={isUploading}
                  onChange={(e) => void handleVideoChange(e.target.files?.[0])}
                />
              </label>

              {isUploading && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>Uploading media...</span>
                    <span className="tabular-nums font-semibold">{uploadProgress}%</span>
                  </div>
                  <Progress value={uploadProgress} />
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="md:col-span-5">
            <CardHeader>
              <CardTitle className="text-base">Thumbnail</CardTitle>
              <CardDescription>Auto-captured or custom PNG/JPEG/WebP.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="aspect-video w-full overflow-hidden rounded-lg border border-border bg-muted flex items-center justify-center">
                {thumbPreviewUrl ? (
                  <img src={thumbPreviewUrl} alt="Thumbnail preview" className="h-full w-full object-cover" />
                ) : (
                  <div className="text-center text-xs text-muted-foreground px-4">
                    Select a video to auto-capture a frame or upload a custom thumbnail.
                  </div>
                )}
              </div>
              <label className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-border bg-secondary/50 px-3 py-2 text-xs font-semibold hover:bg-accent">
                <ImagePlus className="h-4 w-4" />
                <span>{thumbFile ? "Change custom thumbnail" : "Upload custom thumbnail"}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  disabled={isUploading}
                  onChange={(e) => handleThumbChange(e.target.files?.[0])}
                />
              </label>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Video Details</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="video-title">Title</Label>
              <Input
                id="video-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Give your video a clear, descriptive title"
                maxLength={120}
                required
                disabled={isUploading}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="video-description">Description</Label>
              <Textarea
                id="video-description"
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Tell viewers what your video covers..."
                maxLength={5000}
                disabled={isUploading}
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Category</Label>
                <Select value={categoryId} onValueChange={setCategoryId} disabled={isUploading}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select category" />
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

              <div className="space-y-2">
                <Label>Visibility</Label>
                <Select
                  value={visibility}
                  onValueChange={(v) => setVisibility(v as "public" | "unlisted" | "private")}
                  disabled={isUploading}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="public">Public — Visible everywhere</SelectItem>
                    <SelectItem value="unlisted">Unlisted — Accessible via link</SelectItem>
                    <SelectItem value="private">Private — Only you</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <Button type="submit" disabled={!videoFile || !title.trim() || isUploading} className="gap-2">
                {isUploading && <LoaderCircle className="h-4 w-4 animate-spin" />}
                {isUploading ? "Publishing..." : "Publish Video"}
              </Button>
            </div>
          </CardContent>
        </Card>
      </form>
    </div>
  );
}
