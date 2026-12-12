import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { AlertCircle, Home } from "lucide-react";
import { useEffect } from "react";
import { useLocation } from "wouter";

const NOT_FOUND_PATH = "/404";

export default function NotFound() {
  const [, setLocation] = useLocation();

  useEffect(() => {
    const robots = document.createElement("meta");
    robots.name = "robots";
    robots.content = "noindex";
    document.head.appendChild(robots);

    if (window.location.pathname.replace(/\/$/, "") !== NOT_FOUND_PATH) {
      window.location.replace(NOT_FOUND_PATH);
    }

    return () => robots.remove();
  }, []);

  return (
    <div className="flex min-h-[60vh] w-full items-center justify-center py-8">
      <Card className="w-full max-w-lg border-border bg-card shadow-sm">
        <CardContent className="pt-8 pb-8 text-center">
          <div className="mb-6 flex justify-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <AlertCircle className="h-10 w-10" />
            </div>
          </div>
          <h1 className="mb-2 text-4xl font-bold text-foreground">404</h1>
          <h2 className="mb-3 text-xl font-semibold text-foreground/80">Page Not Found</h2>
          <p className="mb-8 text-sm text-muted-foreground leading-relaxed">
            Sorry, the page you are looking for doesn’t exist or may have been moved.
          </p>
          <Button onClick={() => setLocation("/")} className="gap-2">
            <Home className="h-4 w-4" />
            Go Home
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
