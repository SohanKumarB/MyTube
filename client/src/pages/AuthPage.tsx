import { useAuth } from "@/_core/hooks/useAuth";
import { BrandLogo } from "@/components/layout/BrandLogo";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isManusOAuthConfigured, startLogin } from "@/const";
import { trpc } from "@/lib/trpc";
import { AlertCircle, LoaderCircle, LogIn, UserPlus } from "lucide-react";
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";

export default function AuthPage() {
  const [, setLocation] = useLocation();
  const { isAuthenticated, user, logout } = useAuth();
  const utils = trpc.useUtils();

  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [regName, setRegName] = useState("");
  const [regHandle, setRegHandle] = useState("");
  const [regEmail, setRegEmail] = useState("");
  const [regPassword, setRegPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const oauthAvailable = isManusOAuthConfigured();

  const loginMutation = trpc.auth.login.useMutation({
    onSuccess: async () => {
      setErrorMessage("");
      await Promise.all([utils.auth.me.invalidate(), utils.channel.mine.invalidate()]);
      toast.success("Signed in to MyTube");
      setLocation("/");
    },
    onError: (err) => {
      setErrorMessage(err.message || "Invalid email or password.");
    },
  });

  const registerMutation = trpc.auth.register.useMutation({
    onSuccess: async () => {
      setErrorMessage("");
      await Promise.all([utils.auth.me.invalidate(), utils.channel.mine.invalidate()]);
      toast.success("Account and channel created!");
      setLocation("/");
    },
    onError: (err) => {
      setErrorMessage(err.message || "Could not create account.");
    },
  });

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
            <Button asChild variant="outline">
              <Link href="/studio">Open Creator Studio</Link>
            </Button>
            <Button variant="ghost" onClick={() => void logout()}>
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
          Sign in to upload videos, customize your channel, and manage your library.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Account Access</CardTitle>
          <CardDescription>
            Sign in with your email and password or create a new MyTube creator account.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {oauthAvailable && (
            <Button onClick={() => startLogin()} variant="outline" className="w-full gap-2">
              <LogIn className="h-4 w-4" />
              Continue with Manus OAuth
            </Button>
          )}

          {errorMessage && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          )}

          <Tabs
            defaultValue="signin"
            onValueChange={() => setErrorMessage("")}
          >
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="signin">Sign In</TabsTrigger>
              <TabsTrigger value="register">Create Account</TabsTrigger>
            </TabsList>

            <TabsContent value="signin" className="mt-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setErrorMessage("");
                  loginMutation.mutate({ email: loginEmail, password: loginPassword });
                }}
                className="space-y-3"
              >
                <div className="space-y-1.5">
                  <Label htmlFor="signin-email">Email</Label>
                  <Input
                    id="signin-email"
                    type="email"
                    autoComplete="email"
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="signin-password">Password</Label>
                  <Input
                    id="signin-password"
                    type="password"
                    autoComplete="current-password"
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="••••••••"
                    required
                  />
                </div>
                <Button type="submit" className="w-full gap-1.5" disabled={loginMutation.isPending}>
                  {loginMutation.isPending ? (
                    <LoaderCircle className="h-4 w-4 animate-spin" />
                  ) : (
                    <LogIn className="h-4 w-4" />
                  )}
                  Sign In
                </Button>
              </form>
            </TabsContent>

            <TabsContent value="register" className="mt-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setErrorMessage("");
                  registerMutation.mutate({
                    name: regName,
                    email: regEmail,
                    password: regPassword,
                    handle: regHandle.trim() || undefined,
                  });
                }}
                className="space-y-3"
              >
                <div className="space-y-1.5">
                  <Label htmlFor="reg-name">Display Name</Label>
                  <Input
                    id="reg-name"
                    autoComplete="name"
                    value={regName}
                    onChange={(e) => setRegName(e.target.value)}
                    placeholder="Your channel display name"
                    minLength={2}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="reg-handle">Channel Handle (optional)</Label>
                  <Input
                    id="reg-handle"
                    value={regHandle}
                    onChange={(e) => setRegHandle(e.target.value)}
                    placeholder="@my-channel"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="reg-email">Email</Label>
                  <Input
                    id="reg-email"
                    type="email"
                    autoComplete="email"
                    value={regEmail}
                    onChange={(e) => setRegEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="reg-password">Password</Label>
                  <Input
                    id="reg-password"
                    type="password"
                    autoComplete="new-password"
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    minLength={8}
                    required
                  />
                </div>
                <Button type="submit" className="w-full gap-1.5" disabled={registerMutation.isPending}>
                  {registerMutation.isPending ? (
                    <LoaderCircle className="h-4 w-4 animate-spin" />
                  ) : (
                    <UserPlus className="h-4 w-4" />
                  )}
                  Create Account
                </Button>
              </form>
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
    </div>
  );
}
