import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { History, Search, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

export default function HistoryPage() {
  const [filter, setFilter] = useState("");

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Library"
        title="Watch History"
        description="Resume videos you recently watched across MyTube."
        actions={
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            onClick={() => toast.info("No watch history entries to clear.")}
          >
            <Trash2 className="h-4 w-4" />
            Clear History
          </Button>
        }
      />

      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Search watch history..."
          className="pl-9"
        />
      </div>

      <EmptyState
        icon={History}
        title="No watch history recorded yet"
        description="Videos watched while signed in will be tracked in SQLite watch_history with resume timestamps starting in Phase 4."
        primaryAction={{ label: "Explore Videos", href: "/explore" }}
        secondaryAction={{ label: "Open Study Mode", href: "/study" }}
      />
    </div>
  );
}
