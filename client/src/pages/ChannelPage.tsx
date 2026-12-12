import { EmptyState } from "@/components/common/EmptyState";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Film, ListVideo, UserCheck } from "lucide-react";
import { useParams } from "wouter";

export default function ChannelPage() {
  const params = useParams<{ handle: string }>();
  const handle = params.handle ?? "creator";
  const initials = handle.slice(0, 2).toUpperCase();

  return (
    <div className="space-y-6">
      <Card className="overflow-hidden border-border">
        <div className="h-32 w-full bg-gradient-to-r from-[#155b3b]/25 via-accent to-secondary sm:h-44" />
        <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <Avatar className="-mt-12 h-20 w-20 border-4 border-card shadow-sm sm:-mt-14 sm:h-24 sm:w-24">
              <AvatarFallback className="bg-primary text-primary-foreground text-xl font-bold">
                {initials}
              </AvatarFallback>
            </Avatar>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-foreground">@{handle}</h1>
              <p className="text-sm text-muted-foreground">
                0 subscribers · 0 videos
              </p>
            </div>
          </div>
          <Button disabled className="gap-1.5 rounded-full">
            <UserCheck className="h-4 w-4" />
            Subscribe
          </Button>
        </CardContent>
      </Card>

      <Tabs defaultValue="videos">
        <TabsList>
          <TabsTrigger value="videos" className="gap-1.5">
            <Film className="h-3.5 w-3.5" /> Videos
          </TabsTrigger>
          <TabsTrigger value="playlists" className="gap-1.5">
            <ListVideo className="h-3.5 w-3.5" /> Playlists
          </TabsTrigger>
          <TabsTrigger value="about">About</TabsTrigger>
        </TabsList>
        <TabsContent value="videos" className="mt-4">
          <EmptyState
            icon={Film}
            title={`No videos on @${handle} yet`}
            description="Creator channel profiles and uploaded video libraries will connect to SQLite in Phases 3 and 4."
            primaryAction={{ label: "Upload a Video", href: "/upload" }}
          />
        </TabsContent>
        <TabsContent value="playlists" className="mt-4">
          <EmptyState
            icon={ListVideo}
            title="No public playlists yet"
            description="Public playlists curated by this creator will appear here."
          />
        </TabsContent>
        <TabsContent value="about" className="mt-4">
          <Card>
            <CardContent className="p-5 text-sm text-muted-foreground">
              Channel bio and social links can be customized in Settings once creator channel APIs are active in Phase 3.
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
