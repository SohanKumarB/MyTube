import { AIStatusBanner } from "@/components/common/AIStatusBanner";
import { EmptyState } from "@/components/common/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  ArrowLeft,
  Captions,
  ListPlus,
  MessageSquare,
  PlaySquare,
  Share2,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { Link, useParams } from "wouter";

export default function WatchPage() {
  const params = useParams<{ id: string }>();
  const videoId = params.id ?? "unknown";

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <Button asChild variant="ghost" size="sm" className="gap-1.5">
          <Link href="/">
            <ArrowLeft className="h-4 w-4" />
            Back to Home
          </Link>
        </Button>
        <Badge variant="outline">Video ID: {videoId}</Badge>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Player & Metadata Column */}
        <div className="space-y-4 lg:col-span-8">
          <Card className="overflow-hidden border-border">
            <div className="flex aspect-video flex-col items-center justify-center bg-muted/60 p-6 text-center">
              <PlaySquare className="mb-3 h-10 w-10 text-primary" />
              <h2 className="text-lg font-bold text-foreground">Video Watch Stage</h2>
              <p className="mt-1 max-w-md text-xs text-muted-foreground">
                No video record was found for <code className="font-mono">{videoId}</code>. Upload and
                range-streaming playback endpoints will be wired in Phases 3 &amp; 4.
              </p>
            </div>
          </Card>

          <Card>
            <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <h1 className="text-lg font-bold text-foreground">Watch Page Shell</h1>
                <p className="text-xs text-muted-foreground">
                  Prepared for likes, subscriptions, playlist saving, captions, and comments.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" disabled className="gap-1.5">
                  <ThumbsUp className="h-4 w-4" /> Like
                </Button>
                <Button variant="secondary" size="sm" disabled className="gap-1.5">
                  <ThumbsDown className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="sm" disabled className="gap-1.5">
                  <ListPlus className="h-4 w-4" /> Save
                </Button>
                <Button variant="outline" size="sm" disabled className="gap-1.5">
                  <Share2 className="h-4 w-4" /> Share
                </Button>
              </div>
            </CardContent>
          </Card>

          <Tabs defaultValue="summary">
            <TabsList>
              <TabsTrigger value="summary" className="gap-1.5">
                <Sparkles className="h-3.5 w-3.5" /> AI Summary
              </TabsTrigger>
              <TabsTrigger value="captions" className="gap-1.5">
                <Captions className="h-3.5 w-3.5" /> Captions
              </TabsTrigger>
              <TabsTrigger value="comments" className="gap-1.5">
                <MessageSquare className="h-3.5 w-3.5" /> Comments
              </TabsTrigger>
            </TabsList>
            <TabsContent value="summary" className="mt-3">
              <AIStatusBanner />
            </TabsContent>
            <TabsContent value="captions" className="mt-3">
              <EmptyState
                icon={Captions}
                title="Automatic captions ready for Phase 5"
                description="WebVTT transcripts and interactive timestamp jumping will appear here once a video is uploaded and transcribed."
              />
            </TabsContent>
            <TabsContent value="comments" className="mt-3 space-y-3">
              <Card>
                <CardContent className="space-y-3 p-4">
                  <Textarea placeholder="Add a comment (enabled in Phase 4)..." disabled />
                  <div className="flex justify-end">
                    <Button size="sm" disabled>
                      Post Comment
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </div>

        {/* Right Recommendations Column */}
        <div className="space-y-4 lg:col-span-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-bold uppercase tracking-wider text-muted-foreground">
                Up Next &amp; Recommendations
              </CardTitle>
            </CardHeader>
            <CardContent>
              <EmptyState
                icon={PlaySquare}
                title="No recommendations yet"
                description="Related and AI-ranked recommendations will populate once videos are available."
                primaryAction={{ label: "Open Study Mode", href: "/study" }}
              />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
