import { AppShell } from "@/components/layout/AppShell";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import AdminPage from "@/pages/AdminPage";
import AuthPage from "@/pages/AuthPage";
import ChannelPage from "@/pages/ChannelPage";
import ExplorePage from "@/pages/ExplorePage";
import HistoryPage from "@/pages/HistoryPage";
import HomePage from "@/pages/HomePage";
import NotFound from "@/pages/NotFound";
import PlaylistDetailPage from "@/pages/PlaylistDetailPage";
import PlaylistsPage from "@/pages/PlaylistsPage";
import SearchPage from "@/pages/SearchPage";
import SettingsPage from "@/pages/SettingsPage";
import StudioPage from "@/pages/StudioPage";
import StudyPage from "@/pages/StudyPage";
import SubscriptionsPage from "@/pages/SubscriptionsPage";
import UploadPage from "@/pages/UploadPage";
import WatchLaterPage from "@/pages/WatchLaterPage";
import WatchPage from "@/pages/WatchPage";
import { Route, Switch } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";

function Router() {
  return (
    <AppShell>
      <Switch>
        <Route path="/" component={HomePage} />
        <Route path="/watch/:id" component={WatchPage} />
        <Route path="/search" component={SearchPage} />
        <Route path="/explore" component={ExplorePage} />
        <Route path="/channel/:handle" component={ChannelPage} />
        <Route path="/upload" component={UploadPage} />
        <Route path="/playlists" component={PlaylistsPage} />
        <Route path="/playlists/:id" component={PlaylistDetailPage} />
        <Route path="/watch-later" component={WatchLaterPage} />
        <Route path="/history" component={HistoryPage} />
        <Route path="/subscriptions" component={SubscriptionsPage} />
        <Route path="/study" component={StudyPage} />
        <Route path="/studio" component={StudioPage} />
        <Route path="/admin" component={AdminPage} />
        <Route path="/settings" component={SettingsPage} />
        <Route path="/auth" component={AuthPage} />
        <Route path="/404" component={NotFound} />
        <Route component={NotFound} />
      </Switch>
    </AppShell>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light" switchable>
        <TooltipProvider>
          <Toaster />
          <Router />
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
