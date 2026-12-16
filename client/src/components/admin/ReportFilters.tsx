import {
  REPORT_CATEGORY_LABELS,
  type ReportStatusValue,
} from "@/components/admin/moderationLabels";
import type { ReportCategoryValue } from "@/components/video/ReportVideoDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Search, X } from "lucide-react";

interface ReportFiltersProps {
  status: ReportStatusValue | "all";
  category: ReportCategoryValue | "all";
  search: string;
  onStatusChange: (status: ReportStatusValue | "all") => void;
  onCategoryChange: (category: ReportCategoryValue | "all") => void;
  onSearchChange: (search: string) => void;
  onReset: () => void;
}

export function ReportFilters({
  status,
  category,
  search,
  onStatusChange,
  onCategoryChange,
  onSearchChange,
  onReset,
}: ReportFiltersProps) {
  const hasFilters = status !== "all" || category !== "all" || search.trim().length > 0;

  return (
    <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
      <div className="relative flex-1 sm:min-w-52">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search video title, video ID, or report ID..."
          aria-label="Search moderation reports"
          className="pl-8"
        />
      </div>

      <Select
        value={status}
        onValueChange={(val) => onStatusChange(val as ReportStatusValue | "all")}
      >
        <SelectTrigger className="w-full sm:w-40" aria-label="Filter by report status">
          <SelectValue placeholder="Status" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All statuses</SelectItem>
          <SelectItem value="pending">Pending</SelectItem>
          <SelectItem value="reviewing">Reviewing</SelectItem>
          <SelectItem value="resolved">Resolved</SelectItem>
          <SelectItem value="dismissed">Dismissed</SelectItem>
        </SelectContent>
      </Select>

      <Select
        value={category}
        onValueChange={(val) => onCategoryChange(val as ReportCategoryValue | "all")}
      >
        <SelectTrigger className="w-full sm:w-48" aria-label="Filter by report category">
          <SelectValue placeholder="Category" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All categories</SelectItem>
          {(Object.keys(REPORT_CATEGORY_LABELS) as ReportCategoryValue[]).map((cat) => (
            <SelectItem key={cat} value={cat}>
              {REPORT_CATEGORY_LABELS[cat]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {hasFilters && (
        <Button type="button" variant="ghost" size="sm" onClick={onReset} className="gap-1">
          <X className="h-3.5 w-3.5" />
          Clear
        </Button>
      )}
    </div>
  );
}
