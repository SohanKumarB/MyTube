import { AIStatusBanner } from "@/components/common/AIStatusBanner";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { VideoCard, VideoGridSkeleton } from "@/components/video/VideoCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatRelativeDate } from "@/lib/format";
import { loadPlaylists } from "@/lib/playlist";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Compass, Film, GraduationCap, Upload } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "wouter";

export default function HomePage() {
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const categoriesQuery = trpc.categories.list.useQuery(undefined, { staleTime: 60_000 });
  const feedQuery = trpc.video.listFeed.useQuery(
    { categorySlug: selectedCategory, sort: "recent", limit: 24 },
    { staleTime: 15_000 }
  );
  const studyPlaylists = useMemo(() => loadPlaylists(), []);

  const videos = feedQuery.data ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="MyTube Platform"
        title="Home Feed"
        description="Discover creator videos, manage playlists, or switch to distraction-free Study Mode."
        actions={
          <>
            <Button asChild variant="outline" size="sm" className="gap-1.5">
              <Link href="/study">
                <GraduationCap className="h-4 w-4" />
                Study Mode
              </Link>
            </Button>
            <Button asChild size="sm" className="gap-1.5">
              <Link href="/upload">
                <Upload className="h-4 w-4" />
                Upload Video
              </Link>
            </Button>
          </>
        }
      />

      {/* Category Filter Strip backed by SQLite */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        <button
          type="button"
          onClick={() => setSelectedCategory("all")}
          className={cn(
            "shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors",
            selectedCategory === "all"
              ? "bg-primary text-primary-foreground"
              : "bg-secondary text-secondary-foreground hover:bg-accent hover:text-accent-foreground"
          )}
        >
          All
        </button>
        {(categoriesQuery.data ?? []).map((cat) => (
          <button
            key={cat.id}
            type="button"
            onClick={() => setSelectedCategory(cat.slug)}
            className={cn(
              "shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors",
              selectedCategory === cat.slug
                ? "bg-primary text-primary-foreground"
                : "bg-secondary text-secondary-foreground hover:bg-accent hover:text-accent-foreground"
            )}
          >
            {cat.name}
          </button>
        ))}
      </div>

      {/* Main Feed Area */}
      {feedQuery.isLoading ? (
        <VideoGridSkeleton count={6} />
      ) : feedQuery.isError ? (
        <EmptyState
          icon={Film}
          title="Could not load videos"
          description={feedQuery.error.message || "Please try refreshing the feed."}
          primaryAction={{ label: "Retry", onClick: () => void feedQuery.refetch() }}
        />
      ) : videos.length > 0 ? (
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
      ) : (
        <EmptyState
          icon={Film}
          title={
            selectedCategory === "all"
              ? "No public videos uploaded yet"
              : `No videos in ${
                  categoriesQuery.data?.find((c) => c.slug === selectedCategory)?.name ?? selectedCategory
                } yet`
          }
          description="Sign in and upload your first video to publish it to the MyTube feed, or jump into Study Mode."
          primaryAction={{ label: "Upload a Video", href: "/upload" }}
          secondaryAction={{ label: "Launch Study Mode", href: "/study" }}
        />
      )}

      {/* Existing Study Playlists Shortcut */}
      {studyPlaylists.length > 0 && (
        <Card className="border-border bg-card">
          <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-foreground">
                <GraduationCap className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">Your Study Playlists</span>
                  <Badge variant="secondary">{studyPlaylists.length} saved</Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  Resume your saved YouTube study playlists without distractions.
                </p>
              </div>
            </div>
            <Button asChild size="sm" variant="outline" className="gap-1.5 shrink-0">
              <Link href="/study">
                <Compass className="h-4 w-4" />
                Resume Study Mode
              </Link>
            </Button>
          </CardContent>
        </Card>
      )}

      <AIStatusBanner />
    </div>
  );
}
