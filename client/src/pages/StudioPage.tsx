import { AIStatusBanner } from "@/components/common/AIStatusBanner";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BarChart3, Clock, Eye, Film, Upload, Users } from "lucide-react";
import { Link } from "wouter";

const STUDIO_METRICS = [
  { label: "Total Views", value: "0", icon: Eye },
  { label: "Watch Time (hrs)", value: "0.0", icon: Clock },
  { label: "Subscribers", value: "0", icon: Users },
  { label: "Published Videos", value: "0", icon: Film },
] as const;

export default function StudioPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Creator Studio"
        title="Channel Analytics & Content"
        description="Monitor audience growth, engagement, and manage your uploaded videos."
        actions={
          <Button asChild size="sm" className="gap-1.5">
            <Link href="/upload">
              <Upload className="h-4 w-4" />
              Upload Video
            </Link>
          </Button>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {STUDIO_METRICS.map((metric) => {
          const Icon = metric.icon;
          return (
            <Card key={metric.label}>
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardDescription className="text-xs font-semibold uppercase tracking-wider">
                  {metric.label}
                </CardDescription>
                <Icon className="h-4 w-4 text-primary" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold tabular-nums">{metric.value}</div>
                <p className="mt-1 text-xs text-muted-foreground">Live SQLite metrics start in Phase 4</p>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Tabs defaultValue="analytics">
        <TabsList>
          <TabsTrigger value="analytics" className="gap-1.5">
            <BarChart3 className="h-3.5 w-3.5" /> Analytics
          </TabsTrigger>
          <TabsTrigger value="content" className="gap-1.5">
            <Film className="h-3.5 w-3.5" /> Content
          </TabsTrigger>
        </TabsList>

        <TabsContent value="analytics" className="mt-4">
          <EmptyState
            icon={BarChart3}
            title="No analytics events recorded yet"
            description="View velocity, watch duration, and retention charts will render here using Recharts once videos receive real playback telemetry."
            primaryAction={{ label: "Go to Upload", href: "/upload" }}
          />
        </TabsContent>

        <TabsContent value="content" className="mt-4">
          <EmptyState
            icon={Film}
            title="No studio videos uploaded yet"
            description="Your uploaded public, unlisted, and private videos will appear in a searchable management table here."
            primaryAction={{ label: "Upload First Video", href: "/upload" }}
          />
        </TabsContent>
      </Tabs>

      <AIStatusBanner />
    </div>
  );
}
