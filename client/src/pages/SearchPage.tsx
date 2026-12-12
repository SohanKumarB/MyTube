import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocation, useSearch } from "wouter";

export default function SearchPage() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const queryParam = new URLSearchParams(search).get("q") ?? "";
  const [term, setTerm] = useState(queryParam);
  const [scope, setScope] = useState("all");

  useEffect(() => {
    setTerm(queryParam);
  }, [queryParam]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = term.trim();
    setLocation(trimmed ? `/search?q=${encodeURIComponent(trimmed)}` : "/search");
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Search"
        title={queryParam ? `Results for “${queryParam}”` : "Search MyTube"}
        description="Search across uploaded videos, creator channels, and public playlists."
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

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={scope} onValueChange={setScope}>
          <TabsList>
            <TabsTrigger value="all">All</TabsTrigger>
            <TabsTrigger value="videos">Videos</TabsTrigger>
            <TabsTrigger value="channels">Channels</TabsTrigger>
            <TabsTrigger value="playlists">Playlists</TabsTrigger>
          </TabsList>
        </Tabs>
        {queryParam && <Badge variant="secondary">Filter: {scope}</Badge>}
      </div>

      <EmptyState
        icon={Search}
        title={queryParam ? `No matches found for “${queryParam}”` : "Enter a search query"}
        description="Full-text video, channel, and playlist search queries will run against the SQLite catalog once video uploads are connected in Phase 3 & 4."
        primaryAction={{ label: "Browse Explore", href: "/explore" }}
        secondaryAction={{ label: "Study Mode", href: "/study" }}
      />
    </div>
  );
}
