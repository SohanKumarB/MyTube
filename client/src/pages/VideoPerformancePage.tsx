import { useAuth } from "@/_core/hooks/useAuth";
import { EmptyState } from "@/components/common/EmptyState";
import { Skeleton } from "@/components/ui/skeleton";
import { VideoPerformancePanel } from "@/components/analytics/VideoPerformancePanel";
import { trpc } from "@/lib/trpc";
import { BarChart3, Lock } from "lucide-react";
import { useLocation, useParams } from "wouter";

export default function VideoPerformancePage() {
  const params = useParams<{ id: string }>();
  const [, setLocation] = useLocation();
  const { isAuthenticated, loading } = useAuth();
  const publicId = params.id ?? "";

  const myVideosQuery = trpc.video.listMine.useQuery(undefined, {
    enabled: isAuthenticated,
    staleTime: 30_000,
  });

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-44" />
        <Skeleton className="h-32 w-full rounded-xl" />
        <Skeleton className="h-80 w-full rounded-xl" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="mx-auto max-w-xl py-8">
        <EmptyState
          icon={Lock}
          title="Sign in to view video analytics"
          description="Detailed video performance metrics are restricted to the authenticated creator."
          primaryAction={{ label: "Sign In", href: "/auth" }}
          secondaryAction={{ label: "Back to Home", href: "/" }}
        />
      </div>
    );
  }

  if (!publicId) {
    return (
      <div className="mx-auto max-w-xl py-8">
        <EmptyState
          icon={BarChart3}
          title="No video selected"
          description="Choose a video from Creator Studio to inspect its performance analytics."
          primaryAction={{ label: "Open Creator Studio", href: "/studio" }}
        />
      </div>
    );
  }

  const creatorVideos = (myVideosQuery.data ?? []).map((v) => ({
    publicId: v.publicId,
    title: v.title,
    visibility: v.visibility,
    status: v.status,
  }));

  return (
    <VideoPerformancePanel
      publicId={publicId}
      creatorVideos={creatorVideos}
      onSelectVideo={(nextPublicId) => setLocation(`/studio/videos/${nextPublicId}`)}
    />
  );
}
