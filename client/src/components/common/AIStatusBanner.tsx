import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { trpc } from "@/lib/trpc";
import { CheckCircle2, Sparkles } from "lucide-react";

export function AIStatusBanner() {
  const aiStatusQuery = trpc.system.aiStatus.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });

  const status = aiStatusQuery.data;

  return (
    <Card className="border-border bg-card/80">
      <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-foreground">
                AI Foundation
              </span>
              <Badge variant={status?.configured ? "default" : "secondary"} className="text-[10px]">
                {aiStatusQuery.isLoading
                  ? "Checking..."
                  : status?.configured
                    ? `Active: ${status.activeProvider}`
                    : "Optional / Not Configured"}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
              {status?.message ?? "Checking environment-based AI provider configuration..."}
            </p>
          </div>
        </div>
        {status && (
          <div className="flex flex-wrap gap-1.5 shrink-0">
            {status.providers.map((provider) => (
              <Badge
                key={provider.id}
                variant={provider.configured ? "default" : "outline"}
                className="gap-1 text-[11px]"
              >
                {provider.configured && <CheckCircle2 className="h-3 w-3" />}
                {provider.label}
              </Badge>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
