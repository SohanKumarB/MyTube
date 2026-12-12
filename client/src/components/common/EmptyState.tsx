import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { LucideIcon } from "lucide-react";
import { Link } from "wouter";

interface EmptyAction {
  label: string;
  href?: string;
  onClick?: () => void;
  variant?: "default" | "outline" | "secondary";
}

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  primaryAction?: EmptyAction;
  secondaryAction?: EmptyAction;
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  primaryAction,
  secondaryAction,
}: EmptyStateProps) {
  const renderAction = (action: EmptyAction, fallbackVariant: "default" | "outline") => {
    const variant = action.variant ?? fallbackVariant;
    if (action.href) {
      return (
        <Button asChild variant={variant} size="sm">
          <Link href={action.href}>{action.label}</Link>
        </Button>
      );
    }
    return (
      <Button variant={variant} size="sm" onClick={action.onClick}>
        {action.label}
      </Button>
    );
  };

  return (
    <Card className="border-dashed bg-card/70">
      <CardContent className="flex flex-col items-center justify-center py-12 px-6 text-center">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent text-accent-foreground">
          <Icon className="h-6 w-6" />
        </div>
        <h3 className="text-base font-bold text-foreground">{title}</h3>
        <p className="mt-1.5 max-w-md text-sm text-muted-foreground leading-relaxed">
          {description}
        </p>
        {(primaryAction || secondaryAction) && (
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            {primaryAction && renderAction(primaryAction, "default")}
            {secondaryAction && renderAction(secondaryAction, "outline")}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
