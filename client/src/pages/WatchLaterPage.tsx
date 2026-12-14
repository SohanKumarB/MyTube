import { PageHeader } from "@/components/common/PageHeader";
import { Button } from "@/components/ui/button";
import { WatchLaterPanel } from "@/components/video/WatchLaterPanel";
import { ListVideo } from "lucide-react";
import { Link } from "wouter";

export default function WatchLaterPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Library"
        title="Watch Later"
        description="Your private queue of saved videos to revisit anytime."
        actions={
          <Button asChild size="sm" variant="outline" className="gap-1.5">
            <Link href="/playlists">
              <ListVideo className="h-4 w-4" />
              All Playlists
            </Link>
          </Button>
        }
      />

      <WatchLaterPanel />
    </div>
  );
}
