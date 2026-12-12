import { useAuth } from "@/_core/hooks/useAuth";
import { AIStatusBanner } from "@/components/common/AIStatusBanner";
import { PageHeader } from "@/components/common/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useTheme } from "@/contexts/ThemeContext";
import { trpc } from "@/lib/trpc";
import { Moon, Sun, User } from "lucide-react";
import { useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";

const PREFS_KEY = "mytube.playback_prefs.v1";

interface PlaybackPrefs {
  defaultSpeed: string;
  autoplayNext: boolean;
}

function loadPrefs(): PlaybackPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { defaultSpeed: "1", autoplayNext: true };
    const parsed = JSON.parse(raw) as Partial<PlaybackPrefs>;
    return {
      defaultSpeed: typeof parsed.defaultSpeed === "string" ? parsed.defaultSpeed : "1",
      autoplayNext: parsed.autoplayNext ?? true,
    };
  } catch {
    return { defaultSpeed: "1", autoplayNext: true };
  }
}

export default function SettingsPage() {
  const { user, isAuthenticated } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [prefs, setPrefs] = useState<PlaybackPrefs>(() => loadPrefs());
  const myChannelQuery = trpc.channel.mine.useQuery(undefined, { enabled: isAuthenticated });

  const updatePrefs = (next: PlaybackPrefs) => {
    setPrefs(next);
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      toast.success("Playback preference saved");
    } catch {
      // ignore storage errors
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <PageHeader
        eyebrow="Preferences"
        title="Settings"
        description="Customize your MyTube appearance, playback defaults, and inspect account status."
      />

      {/* Appearance */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Appearance</CardTitle>
          <CardDescription>Switch between light and dark themes across MyTube and Study Mode.</CardDescription>
        </CardHeader>
        <CardContent className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            {theme === "dark" ? <Moon className="h-5 w-5 text-primary" /> : <Sun className="h-5 w-5 text-primary" />}
            <div>
              <p className="text-sm font-semibold">Theme Mode</p>
              <p className="text-xs text-muted-foreground">
                Currently using {theme === "dark" ? "Dark" : "Light"} theme
              </p>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={toggleTheme}>
            Switch to {theme === "dark" ? "Light" : "Dark"}
          </Button>
        </CardContent>
      </Card>

      {/* Playback */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Playback Preferences</CardTitle>
          <CardDescription>Saved locally in your browser.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <Label>Default Playback Speed</Label>
              <p className="text-xs text-muted-foreground">Used for new video sessions</p>
            </div>
            <Select
              value={prefs.defaultSpeed}
              onValueChange={(value) => updatePrefs({ ...prefs, defaultSpeed: value })}
            >
              <SelectTrigger className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="1">1×</SelectItem>
                <SelectItem value="1.25">1.25×</SelectItem>
                <SelectItem value="1.5">1.5×</SelectItem>
                <SelectItem value="1.75">1.75×</SelectItem>
                <SelectItem value="2">2×</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center justify-between gap-4">
            <div>
              <Label htmlFor="autoplay-switch">Autoplay Next Video</Label>
              <p className="text-xs text-muted-foreground">Automatically advance playlists</p>
            </div>
            <Switch
              id="autoplay-switch"
              checked={prefs.autoplayNext}
              onCheckedChange={(checked) => updatePrefs({ ...prefs, autoplayNext: checked })}
            />
          </div>
        </CardContent>
      </Card>

      {/* Account */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Account</CardTitle>
          <CardDescription>Authentication and channel identity.</CardDescription>
        </CardHeader>
        <CardContent className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-secondary">
              <User className="h-5 w-5 text-muted-foreground" />
            </div>
            <div>
              <p className="text-sm font-semibold">
                {isAuthenticated && user ? user.name || "Signed-in User" : "Not signed in"}
              </p>
              <p className="text-xs text-muted-foreground">
                {isAuthenticated && user
                  ? `${user.email ?? "No email"} · Role: ${user.role}${
                      myChannelQuery.data ? ` · @${myChannelQuery.data.handle}` : ""
                    }`
                  : "Sign in to manage your channel, upload videos, and sync settings."}
              </p>
            </div>
          </div>
          {isAuthenticated ? (
            <Button asChild size="sm" variant="outline">
              <Link href="/studio">Manage Channel</Link>
            </Button>
          ) : (
            <Button asChild size="sm">
              <Link href="/auth">Sign In</Link>
            </Button>
          )}
        </CardContent>
      </Card>

      <AIStatusBanner />
    </div>
  );
}
