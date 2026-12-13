import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDuration } from "@/lib/youtube";
import { MessageSquare, Play, ThumbsUp } from "lucide-react";
import { Link } from "wouter";

export interface VideoCardItem {
  publicId: string;
  title: string;
  thumbnailUrl?: string | null;
  durationSeconds: number;
  viewsCount: number;
  likesCount?: number;
  commentsCount?: number;
  channelHandle: string;
  channelName: string;
  channelAvatarUrl?: string | null;
  createdAtLabel?: string;
}

export function VideoCard({ video }: { video: VideoCardItem }) {
  const initials = video.channelName
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <Card className="group overflow-hidden border-border/80 bg-card transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md">
      <Link href={`/watch/${video.publicId}`} className="block">
        <div className="relative aspect-video w-full overflow-hidden bg-muted">
          {video.thumbnailUrl ? (
            <img
              src={video.thumbnailUrl}
              alt={video.title}
              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
              loading="lazy"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-accent/60 text-accent-foreground">
              <Play className="h-8 w-8" />
            </div>
          )}
          <span className="absolute bottom-2 right-2 rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-semibold text-white tabular-nums">
            {formatDuration(video.durationSeconds)}
          </span>
        </div>
      </Link>
      <div className="flex gap-3 p-3.5">
        <Link href={`/channel/${video.channelHandle}`} className="shrink-0 pt-0.5">
          <Avatar className="h-9 w-9 border border-border">
            {video.channelAvatarUrl && (
              <AvatarImage src={video.channelAvatarUrl} alt={video.channelName} />
            )}
            <AvatarFallback className="bg-secondary text-xs font-bold">
              {initials || "MT"}
            </AvatarFallback>
          </Avatar>
        </Link>
        <div className="min-w-0 flex-1">
          <Link href={`/watch/${video.publicId}`}>
            <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-foreground group-hover:text-primary">
              {video.title}
            </h3>
          </Link>
          <Link
            href={`/channel/${video.channelHandle}`}
            className="mt-1 block truncate text-xs text-muted-foreground hover:text-foreground"
          >
            {video.channelName}
          </Link>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>{video.viewsCount.toLocaleString()} views</span>
            {video.createdAtLabel && (
              <>
                <span>•</span>
                <span>{video.createdAtLabel}</span>
              </>
            )}
            {(video.likesCount !== undefined || video.commentsCount !== undefined) && (
              <span className="ml-auto inline-flex items-center gap-2 text-[11px]">
                {video.likesCount !== undefined && (
                  <span className="inline-flex items-center gap-0.5">
                    <ThumbsUp className="h-3 w-3" />
                    {video.likesCount.toLocaleString()}
                  </span>
                )}
                {video.commentsCount !== undefined && (
                  <span className="inline-flex items-center gap-0.5">
                    <MessageSquare className="h-3 w-3" />
                    {video.commentsCount.toLocaleString()}
                  </span>
                )}
              </span>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}

export function VideoCardSkeleton() {
  return (
    <Card className="overflow-hidden border-border/80 bg-card">
      <Skeleton className="aspect-video w-full rounded-none" />
      <div className="flex gap-3 p-3.5">
        <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-3.5 w-7/12" />
          <Skeleton className="h-3 w-5/12" />
        </div>
      </div>
    </Card>
  );
}

export function VideoGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: count }).map((_, index) => (
        <VideoCardSkeleton key={index} />
      ))}
    </div>
  );
}
