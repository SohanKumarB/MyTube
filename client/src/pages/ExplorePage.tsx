import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { VideoGridSkeleton } from "@/components/video/VideoCard";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Compass, Flame } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocation, useSearch } from "wouter";

export default function ExplorePage() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const params = new URLSearchParams(search);
  const initialSort = params.get("sort") === "trending" ? "trending" : "recent";
  const initialCategory = params.get("category") ?? "all";

  const [sort, setSort] = useState<"trending" | "recent" | "views">(initialSort);
  const [category, setCategory] = useState(initialCategory);

  useEffect(() => {
    const p = new URLSearchParams(search);
    setSort(p.get("sort") === "trending" ? "trending" : "recent");
    setCategory(p.get("category") ?? "all");
  }, [search]);

  const categoriesQuery = trpc.categories.list.useQuery(undefined, { staleTime: 60_000 });

  const updateRoute = (nextSort: string, nextCat: string) => {
    const next = new URLSearchParams();
    if (nextSort === "trending") next.set("sort", "trending");
    if (nextCat !== "all") next.set("category", nextCat);
    const qs = next.toString();
    setLocation(qs ? `/explore?${qs}` : "/explore");
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={sort === "trending" ? "Trending Now" : "Explore"}
        title={sort === "trending" ? "Trending Videos" : "Explore Categories"}
        description="Browse creator uploads across topics, sorted by momentum or recency."
        actions={
          <Tabs
            value={sort}
            onValueChange={(value) => {
              const next = value as "trending" | "recent" | "views";
              setSort(next);
              updateRoute(next, category);
            }}
          >
            <TabsList>
              <TabsTrigger value="trending" className="gap-1.5">
                <Flame className="h-3.5 w-3.5" />
                Trending
              </TabsTrigger>
              <TabsTrigger value="recent">Recent</TabsTrigger>
              <TabsTrigger value="views">Most Viewed</TabsTrigger>
            </TabsList>
          </Tabs>
        }
      />

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => {
            setCategory("all");
            updateRoute(sort, "all");
          }}
          className={cn(
            "rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors",
            category === "all"
              ? "bg-primary text-primary-foreground"
              : "bg-secondary text-secondary-foreground hover:bg-accent"
          )}
        >
          All Topics
        </button>
        {(categoriesQuery.data ?? []).map((cat) => (
          <button
            key={cat.id}
            type="button"
            onClick={() => {
              setCategory(cat.slug);
              updateRoute(sort, cat.slug);
            }}
            className={cn(
              "rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors",
              category === cat.slug
                ? "bg-primary text-primary-foreground"
                : "bg-secondary text-secondary-foreground hover:bg-accent"
            )}
          >
            {cat.name}
          </button>
        ))}
      </div>

      {categoriesQuery.isLoading ? (
        <VideoGridSkeleton count={6} />
      ) : (
        <EmptyState
          icon={sort === "trending" ? Flame : Compass}
          title={
            sort === "trending"
              ? "No trending videos yet"
              : "No explore videos published yet"
          }
          description="Categories are seeded in SQLite. Once video uploads and view tracking are enabled in Phase 3 & 4, trending and category feeds will appear here."
          primaryAction={{ label: "Go to Upload", href: "/upload" }}
          secondaryAction={{ label: "Open Study Mode", href: "/study" }}
        />
      )}
    </div>
  );
}
