import { useAuth } from "@/_core/hooks/useAuth";
import { ModeratorOverview } from "@/components/admin/ModeratorOverview";
import { ReportDetails } from "@/components/admin/ReportDetails";
import { ReportFilters } from "@/components/admin/ReportFilters";
import { ReportQueue } from "@/components/admin/ReportQueue";
import type { ReportStatusValue } from "@/components/admin/moderationLabels";
import { AIStatusBanner } from "@/components/common/AIStatusBanner";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import type { ReportCategoryValue } from "@/components/video/ReportVideoDialog";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { buildOverviewReportOpenState } from "@/lib/pagination";
import { trpc } from "@/lib/trpc";
import { FolderTree, Lock, Shield, Users, Video } from "lucide-react";
import { useEffect, useState } from "react";

export default function AdminPage() {
  const { user, loading, isAuthenticated } = useAuth();
  const [activeTab, setActiveTab] = useState("overview");
  const [statusFilter, setStatusFilter] = useState<ReportStatusValue | "all">("pending");
  const [categoryFilter, setCategoryFilter] = useState<ReportCategoryValue | "all">("all");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [queueRefreshSignal, setQueueRefreshSignal] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchInput), 250);
    return () => clearTimeout(t);
  }, [searchInput]);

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
          primaryAction={
            !isAuthenticated ? { label: "Sign In", href: "/auth" } : { label: "Back to Home", href: "/" }
          }
          secondaryAction={{ label: "Open Study Mode", href: "/study" }}
        />
      </div>
    );
  }

  const handleSelectReport = (reportPublicId: string) => {
    setSelectedReportId(reportPublicId);
    setActiveTab("moderation");
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setMobileDetailOpen(true);
    }
  };

  const handleOpenFromOverview = (reportPublicId: string) => {
    const next = buildOverviewReportOpenState(reportPublicId);
    setStatusFilter(next.statusFilter);
    setCategoryFilter(next.categoryFilter);
    setSearchInput(next.searchInput);
    setDebouncedSearch(next.debouncedSearch);
    setQueueRefreshSignal((n) => n + 1);
    setSelectedReportId(next.selectedReportId);
    setActiveTab(next.activeTab);
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setMobileDetailOpen(true);
    }
  };

  const triggerQueueRefresh = () => {
    setQueueRefreshSignal((n) => n + 1);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Administration"
        title="Moderator Dashboard"
        description="Content report review, explicit video moderation, and audit logging."
        actions={
          <Badge className="gap-1">
            <Shield className="h-3 w-3" /> Admin Verified
          </Badge>
        }
      />

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="moderation" className="gap-1.5">
            <Video className="h-3.5 w-3.5" /> Moderation
          </TabsTrigger>
          <TabsTrigger value="categories" className="gap-1.5">
            <FolderTree className="h-3.5 w-3.5" /> Categories
          </TabsTrigger>
          <TabsTrigger value="users" className="gap-1.5">
            <Users className="h-3.5 w-3.5" /> Users
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-4 space-y-6">
          <ModeratorOverview onSelectReport={handleOpenFromOverview} />
          <AIStatusBanner />
        </TabsContent>

        <TabsContent value="moderation" className="mt-4 space-y-4">
          <ReportFilters
            status={statusFilter}
            category={categoryFilter}
            search={searchInput}
            onStatusChange={setStatusFilter}
            onCategoryChange={setCategoryFilter}
            onSearchChange={setSearchInput}
            onReset={() => {
              setStatusFilter("all");
              setCategoryFilter("all");
              setSearchInput("");
            }}
          />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <ReportQueue
                status={statusFilter}
                category={categoryFilter}
                search={debouncedSearch}
                refreshSignal={queueRefreshSignal}
                selectedReportPublicId={selectedReportId}
                onSelectReport={handleSelectReport}
              />
            </div>

            <div className="hidden lg:block lg:col-span-7">
              <div className="sticky top-20">
                <ReportDetails
                  reportPublicId={selectedReportId}
                  onQueueMutated={triggerQueueRefresh}
                />
              </div>
            </div>
          </div>

          <Sheet open={mobileDetailOpen} onOpenChange={setMobileDetailOpen}>
            <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-xl lg:hidden">
              <SheetHeader className="sr-only">
                <SheetTitle>Report Details</SheetTitle>
                <SheetDescription>Inspect report details and moderation actions</SheetDescription>
              </SheetHeader>
              <div className="pt-4">
                <ReportDetails
                  reportPublicId={selectedReportId}
                  onQueueMutated={triggerQueueRefresh}
                />
              </div>
            </SheetContent>
          </Sheet>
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

        <TabsContent value="users" className="mt-4">
          <EmptyState
            icon={Users}
            title="Account moderation not enabled in this stage"
            description="Stage C4 scopes moderation strictly to content reports and explicit video status/visibility controls."
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
