import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { PublicTranscriptSearchResults } from "@/components/search/PublicTranscriptSearchResults";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { VideoCard, VideoGridSkeleton } from "@/components/video/VideoCard";
import { sanitizeUiErrorMessage } from "@/lib/aiArtifacts";
import { formatRelativeDate } from "@/lib/format";
import {
  MAX_GLOBAL_SEARCH_QUERY_LENGTH,
  buildGlobalSearchUrl,
  buildScopeSwitchUrl,
  parseGlobalSearchParams,
  type GlobalSearchScope,
} from "@/lib/globalSearch";
import { trpc } from "@/lib/trpc";
import { AlertCircle, FileSearch, Film, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocation, useSearch } from "wouter";

export default function SearchPage() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const { query: queryParam, trimmedQuery, scope } = parseGlobalSearchParams(search);
  const [term, setTerm] = useState(queryParam);
  const [sort, setSort] = useState<"recent" | "views">("recent");

  useEffect(() => {
    setTerm(queryParam);
  }, [queryParam]);

  const isVideoQueryTooLong = trimmedQuery.length > MAX_GLOBAL_SEARCH_QUERY_LENGTH;

  const searchQuery = trpc.video.listFeed.useQuery(
    { search: queryParam, sort, limit: 30 },
    {
      enabled: scope === "videos" && trimmedQuery.length > 0 && !isVideoQueryTooLong,
      staleTime: 10_000,
    }
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setLocation(buildGlobalSearchUrl({ query: term, scope }));
  };

  const handleScopeChange = (nextScope: string) => {
    const normalized: GlobalSearchScope = nextScope === "transcripts" ? "transcripts" : "videos";
    if (normalized === scope) return;
    setLocation(
      buildScopeSwitchUrl({
        currentSearch: search,
        nextScope: normalized,
        draftQuery: term,
      })
    );
  };

  const results = searchQuery.data ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Search"
        title={trimmedQuery ? `Results for “${trimmedQuery}”` : "Search MyTube"}
        description={
          scope === "transcripts"
            ? "Search spoken captions and transcripts across public videos ranked by relevance."
            : "Search across public video titles, descriptions, and creator channels."
        }
      />

      <form onSubmit={handleSubmit} className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1 max-w-xl">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="search-page-input"
            name="q"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            maxLength={MAX_GLOBAL_SEARCH_QUERY_LENGTH}
            placeholder={
              scope === "transcripts"
                ? "Search words spoken in public videos..."
                : "Type keywords to search..."
            }
            aria-label="Search query"
            className="pl-9"
          />
        </div>
        <Button type="submit">Search</Button>
      </form>

      <Tabs value={scope} onValueChange={handleScopeChange} className="space-y-5">
        <TabsList>
          <TabsTrigger value="videos" className="gap-1.5">
            <Film className="h-4 w-4" />
            <span>Videos</span>
          </TabsTrigger>
          <TabsTrigger value="transcripts" className="gap-1.5">
            <FileSearch className="h-4 w-4" />
            <span>Transcripts</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="videos" className="space-y-5 mt-0">
          {trimmedQuery && !isVideoQueryTooLong && (
            <div className="flex items-center justify-between gap-3">
              <Badge variant="secondary">
                {results.length} matching video{results.length === 1 ? "" : "s"}
              </Badge>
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

          {!trimmedQuery ? (
            <EmptyState
              icon={Search}
              title="Enter a search query"
              description="Search by video title, description, or creator channel name."
              primaryAction={{ label: "Browse Explore", href: "/explore" }}
              secondaryAction={{ label: "Study Mode", href: "/study" }}
            />
          ) : isVideoQueryTooLong ? (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>
                Search queries cannot exceed {MAX_GLOBAL_SEARCH_QUERY_LENGTH} characters.
              </AlertDescription>
            </Alert>
          ) : searchQuery.isLoading ? (
            <VideoGridSkeleton count={6} />
          ) : searchQuery.isError ? (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {sanitizeUiErrorMessage(searchQuery.error?.message) ||
                    "Unable to search videos right now."}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void searchQuery.refetch()}
                >
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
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
              title={`No matches found for “${trimmedQuery}”`}
              description="Try a different keyword, search spoken Transcripts, or browse categories in Explore."
              primaryAction={{
                label: "Search Transcripts",
                onClick: () => handleScopeChange("transcripts"),
              }}
              secondaryAction={{ label: "Browse Explore", href: "/explore" }}
            />
          )}
        </TabsContent>

        <TabsContent value="transcripts" className="mt-0">
          <PublicTranscriptSearchResults
            query={queryParam}
            onSwitchToVideos={() => handleScopeChange("videos")}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
