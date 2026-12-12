import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { loadPlaylists } from "@/lib/playlist";
import { ArrowRight, Clock, GraduationCap, ListVideo, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";

export default function PlaylistsPage() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const initialTab = new URLSearchParams(search).get("tab") === "watch-later" ? "watch-later" : "library";
  const [tab, setTab] = useState<string>(initialTab);
  const studyPlaylists = useMemo(() => loadPlaylists(), []);

  useEffect(() => {
    const next = new URLSearchParams(search).get("tab") === "watch-later" ? "watch-later" : "library";
    setTab(next);
  }, [search]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Library"
        title={tab === "watch-later" ? "Watch Later" : "Playlists"}
        description="Organize your saved videos, Watch Later queue, and Study Mode playlists."
        actions={
          <Button asChild size="sm" variant="outline" className="gap-1.5">
            <Link href="/study">
              <GraduationCap className="h-4 w-4" />
              Study Playlists ({studyPlaylists.length})
            </Link>
          </Button>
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
          </TabsTrigger>
          <TabsTrigger value="watch-later" className="gap-1.5">
            <Clock className="h-3.5 w-3.5" /> Watch Later
          </TabsTrigger>
          <TabsTrigger value="study" className="gap-1.5">
            <GraduationCap className="h-3.5 w-3.5" /> Study Mode ({studyPlaylists.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="library" className="mt-4">
          <EmptyState
            icon={ListVideo}
            title="No custom playlists yet"
            description="User-created MyTube playlists are stored in SQLite and will be editable once video playlists APIs are enabled in Phase 4."
            primaryAction={{ label: "Open Study Playlists", href: "/study" }}
            secondaryAction={{ label: "Explore Videos", href: "/explore" }}
          />
        </TabsContent>

        <TabsContent value="watch-later" className="mt-4">
          <EmptyState
            icon={Clock}
            title="Your Watch Later queue is empty"
            description="Save videos from the Home or Watch page to revisit them here."
            primaryAction={{ label: "Browse Home Feed", href: "/" }}
            secondaryAction={{ label: "Open Study Mode", href: "/study" }}
          />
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
    </div>
  );
}
