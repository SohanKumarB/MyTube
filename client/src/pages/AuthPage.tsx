import { useAuth } from "@/_core/hooks/useAuth";
import { BrandLogo } from "@/components/layout/BrandLogo";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isManusOAuthConfigured, startLogin } from "@/const";
import { Info, LogIn, UserPlus } from "lucide-react";
import { useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";

export default function AuthPage() {
  const { isAuthenticated, user, logout } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const oauthAvailable = isManusOAuthConfigured();

  const handleLocalSubmit = (mode: "login" | "register") => (event: React.FormEvent) => {
    event.preventDefault();
    toast.info(
      mode === "login"
        ? "Email/password sign-in API will be enabled in Phase 3."
        : "Account registration API will be enabled in Phase 3."
    );
  };

  if (isAuthenticated && user) {
    return (
      <div className="mx-auto max-w-md py-10">
        <Card>
          <CardHeader className="text-center">
            <CardTitle>Signed in as {user.name || user.email || "User"}</CardTitle>
            <CardDescription>Your MyTube session is active.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Button asChild>
              <Link href="/">Go to Home Feed</Link>
            </Button>
            <Button variant="outline" onClick={() => void logout()}>
              Sign out
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md py-6 space-y-5">
      <div className="flex flex-col items-center text-center space-y-2">
        <BrandLogo />
        <p className="text-sm text-muted-foreground">
          Sign in to upload videos, subscribe to channels, and sync playlists.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Account Access</CardTitle>
          <CardDescription>
            Choose local credentials (Phase 3) or configured OAuth.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {oauthAvailable && (
            <Button onClick={() => startLogin()} className="w-full gap-2">
              <LogIn className="h-4 w-4" />
              Continue with Manus OAuth
            </Button>
          )}

          <Tabs defaultValue="signin">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="signin">Sign In</TabsTrigger>
              <TabsTrigger value="register">Create Account</TabsTrigger>
            </TabsList>

            <TabsContent value="signin" className="mt-4">
              <form onSubmit={handleLocalSubmit("login")} className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="signin-email">Email</Label>
                  <Input
                    id="signin-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="signin-password">Password</Label>
                  <Input
                    id="signin-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    required
                  />
                </div>
                <Button type="submit" className="w-full gap-1.5">
                  <LogIn className="h-4 w-4" />
                  Sign In
                </Button>
              </form>
            </TabsContent>

            <TabsContent value="register" className="mt-4">
              <form onSubmit={handleLocalSubmit("register")} className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="reg-name">Display Name</Label>
                  <Input
                    id="reg-name"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Your channel name"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="reg-email">Email</Label>
                  <Input
                    id="reg-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="reg-password">Password</Label>
                  <Input
                    id="reg-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Create a strong password"
                    required
                  />
                </div>
                <Button type="submit" className="w-full gap-1.5">
                  <UserPlus className="h-4 w-4" />
                  Create Account
                </Button>
              </form>
            </TabsContent>
          </Tabs>

          <Alert>
            <Info className="h-4 w-4" />
            <AlertTitle>Phase 2 Foundation</AlertTitle>
            <AlertDescription className="text-xs">
              Local Study Mode playlists at{" "}
              <Link href="/study" className="font-medium underline">
                /study
              </Link>{" "}
              work immediately without signing in. Full email/password session endpoints connect in Phase 3.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>
    </div>
  );
}
