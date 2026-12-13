import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { VideoCard, VideoGridSkeleton } from "@/components/video/VideoCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatRelativeDate } from "@/lib/format";
import { trpc } from "@/lib/trpc";
import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocation, useSearch } from "wouter";

export default function SearchPage() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const queryParam = new URLSearchParams(search).get("q") ?? "";
  const [term, setTerm] = useState(queryParam);
  const [sort, setSort] = useState<"recent" | "views">("recent");

  useEffect(() => {
    setTerm(queryParam);
  }, [queryParam]);

  const searchQuery = trpc.video.listFeed.useQuery(
    { search: queryParam, sort, limit: 30 },
    { enabled: queryParam.trim().length > 0, staleTime: 10_000 }
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = term.trim();
    setLocation(trimmed ? `/search?q=${encodeURIComponent(trimmed)}` : "/search");
  };

  const results = searchQuery.data ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Search"
        title={queryParam ? `Results for “${queryParam}”` : "Search MyTube"}
        description="Search across public video titles, descriptions, and creator channels."
      />

      <form onSubmit={handleSubmit} className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1 max-w-xl">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="Type keywords to search..."
            className="pl-9"
          />
        </div>
        <Button type="submit">Search</Button>
      </form>

      {queryParam.trim() && (
        <div className="flex items-center justify-between gap-3">
          <Badge variant="secondary">{results.length} matching video{results.length === 1 ? "" : "s"}</Badge>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant={sort === "recent" ? "default" : "outline"}
              onClick={() => setSort("recent")}
            >
              Newest
            </Button>
            <Button
              size="sm"
              variant={sort === "views" ? "default" : "outline"}
              onClick={() => setSort("views")}
            >
              Most Viewed
            </Button>
          </div>
        </div>
      )}

      {!queryParam.trim() ? (
        <EmptyState
          icon={Search}
          title="Enter a search query"
          description="Search by video title, description, or creator channel name."
          primaryAction={{ label: "Browse Explore", href: "/explore" }}
          secondaryAction={{ label: "Study Mode", href: "/study" }}
        />
      ) : searchQuery.isLoading ? (
        <VideoGridSkeleton count={6} />
      ) : results.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {results.map((video) => (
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
          icon={Search}
          title={`No matches found for “${queryParam}”`}
          description="Try a different keyword or browse public categories in Explore."
          primaryAction={{ label: "Browse Explore", href: "/explore" }}
        />
      )}
    </div>
  );
}
