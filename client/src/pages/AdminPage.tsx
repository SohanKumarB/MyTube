import { useAuth } from "@/_core/hooks/useAuth";
import { AIStatusBanner } from "@/components/common/AIStatusBanner";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { trpc } from "@/lib/trpc";
import { FolderTree, Lock, Shield, Users, Video } from "lucide-react";

export default function AdminPage() {
  const { user, loading, isAuthenticated } = useAuth();
  const categoriesQuery = trpc.categories.list.useQuery(undefined, { staleTime: 60_000 });

  if (loading) {
    return (
      <div className="py-12 text-center text-sm text-muted-foreground">
        Verifying administrator permissions...
      </div>
    );
  }

  if (!isAuthenticated || user?.role !== "admin") {
    return (
      <div className="mx-auto max-w-xl py-8">
        <EmptyState
          icon={Lock}
          title="Administrator Access Required"
          description={
            isAuthenticated
              ? "Your current account does not have administrator privileges."
              : "Sign in with an authorized administrator account to access platform moderation and system controls."
          }
          primaryAction={!isAuthenticated ? { label: "Sign In", href: "/auth" } : { label: "Back to Home", href: "/" }}
          secondaryAction={{ label: "Open Study Mode", href: "/study" }}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Administration"
        title="Admin Dashboard"
        description="Platform moderation, category management, and system health."
        actions={<Badge className="gap-1"><Shield className="h-3 w-3" /> Admin Verified</Badge>}
      />

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="categories" className="gap-1.5">
            <FolderTree className="h-3.5 w-3.5" /> Categories
          </TabsTrigger>
          <TabsTrigger value="moderation" className="gap-1.5">
            <Video className="h-3.5 w-3.5" /> Moderation
          </TabsTrigger>
          <TabsTrigger value="users" className="gap-1.5">
            <Users className="h-3.5 w-3.5" /> Users
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-4 space-y-4">
          <AIStatusBanner />
        </TabsContent>

        <TabsContent value="categories" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">SQLite Categories</CardTitle>
              <CardDescription>Live categories seeded in the local SQLite database.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {(categoriesQuery.data ?? []).map((cat) => (
                <Badge key={cat.id} variant="secondary" className="px-3 py-1 text-xs">
                  {cat.name}
                </Badge>
              ))}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="moderation" className="mt-4">
          <EmptyState
            icon={Video}
            title="Moderation queue is clear"
            description="Reported videos and flagged comments will appear here once Phase 4 moderation APIs are active."
          />
        </TabsContent>

        <TabsContent value="users" className="mt-4">
          <EmptyState
            icon={Users}
            title="User directory ready for Phase 3"
            description="Role assignment and account status controls will connect to the SQLite users table in Phase 3."
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
