import { useAuth } from "@/_core/hooks/useAuth";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { PlaySquare } from "lucide-react";

export default function SubscriptionsPage() {
  const { isAuthenticated } = useAuth();

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Following"
        title="Subscriptions"
        description="Latest uploads from creators you follow."
      />

      {!isAuthenticated ? (
        <EmptyState
          icon={PlaySquare}
          title="Sign in to view your subscriptions"
          description="Follow creators and keep up with their newest uploads once authentication is connected in Phase 3."
          primaryAction={{ label: "Sign In", href: "/auth" }}
          secondaryAction={{ label: "Explore Videos", href: "/explore" }}
        />
      ) : (
        <EmptyState
          icon={PlaySquare}
          title="You have no channel subscriptions yet"
          description="Subscribe to creator channels to see their latest uploads in a chronological feed."
          primaryAction={{ label: "Explore Creators", href: "/explore" }}
        />
      )}
    </div>
  );
}
