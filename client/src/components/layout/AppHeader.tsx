import { useAuth } from "@/_core/hooks/useAuth";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTheme } from "@/contexts/ThemeContext";
import {
  MAX_GLOBAL_SEARCH_QUERY_LENGTH,
  buildHeaderSearchTarget,
  resolveHeaderSearchInputSync,
} from "@/lib/globalSearch";
import { trpc } from "@/lib/trpc";
import {
  Bell,
  Clock,
  Compass,
  GraduationCap,
  LayoutDashboard,
  LogIn,
  LogOut,
  Menu,
  Moon,
  PanelLeft,
  Search,
  Settings,
  Shield,
  Sparkles,
  Sun,
  Upload,
  User as UserIcon,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { BrandLogo } from "./BrandLogo";

const SEARCH_HISTORY_KEY = "mytube.recent_searches.v1";

function loadRecentSearches(): string[] {
  try {
    const raw = window.localStorage.getItem(SEARCH_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string").slice(0, 6) : [];
  } catch {
    return [];
  }
}

function saveRecentSearch(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return loadRecentSearches();
  const next = [trimmed, ...loadRecentSearches().filter((q) => q.toLowerCase() !== trimmed.toLowerCase())].slice(0, 6);
  try {
    window.localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

interface AppHeaderProps {
  onToggleDesktopSidebar: () => void;
  onOpenMobileSidebar: () => void;
}

export function AppHeader({ onToggleDesktopSidebar, onOpenMobileSidebar }: AppHeaderProps) {
  const [location, setLocation] = useLocation();
  const search = useSearch();
  const isSearchRoute = location === "/search" || location.startsWith("/search/");
  const { user, isAuthenticated, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [searchValue, setSearchValue] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => loadRecentSearches());
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const isSearchFocusedRef = useRef(false);

  const categoriesQuery = trpc.categories.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const aiStatusQuery = trpc.system.aiStatus.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const myChannelQuery = trpc.channel.mine.useQuery(undefined, {
    enabled: isAuthenticated,
    staleTime: 60_000,
    retry: false,
  });

  useEffect(() => {
    const isInputFocused =
      isSearchFocusedRef.current ||
      (typeof document !== "undefined" && document.activeElement === searchInputRef.current);
    const sync = resolveHeaderSearchInputSync({
      isSearchRoute,
      currentSearch: search,
      isInputFocused,
    });
    if (sync.shouldSync) {
      setSearchValue(sync.nextValue);
    }
  }, [isSearchRoute, search]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "/" &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA"
      ) {
        event.preventDefault();
        searchInputRef.current?.focus();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(event.target as Node)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, []);

  const suggestions = useMemo(() => {
    const term = searchValue.trim().toLowerCase();
    const matchedRecent = recentSearches.filter((item) => !term || item.toLowerCase().includes(term));
    const matchedCategories = (categoriesQuery.data ?? []).filter(
      (cat) => !term || cat.name.toLowerCase().includes(term) || cat.slug.includes(term)
    );
    return {
      recent: matchedRecent.slice(0, 4),
      categories: matchedCategories.slice(0, 4),
    };
  }, [categoriesQuery.data, recentSearches, searchValue]);

  const submitSearch = (query: string) => {
    const trimmed = query.trim();
    setSearchOpen(false);
    isSearchFocusedRef.current = false;
    searchInputRef.current?.blur();
    if (trimmed) {
      setRecentSearches(saveRecentSearch(trimmed));
    }
    setLocation(
      buildHeaderSearchTarget({
        query: trimmed,
        isSearchRoute,
        currentSearch: search,
      })
    );
  };

  const userInitials = (user?.name || user?.email || "M")
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  const channelHandle =
    myChannelQuery.data?.handle ||
    (user?.name || `creator-${user?.id ?? 1}`)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");

  return (
    <header className="sticky top-0 z-40 flex min-h-16 w-full flex-wrap items-center justify-between gap-2 border-b border-border bg-background/90 px-3 py-2 backdrop-blur-md sm:h-16 sm:flex-nowrap sm:gap-3 sm:px-5 sm:py-0">
      <div className="flex items-center gap-2 sm:gap-3 shrink-0">
        <Button
          variant="ghost"
          size="icon"
          className="md:hidden"
          onClick={onOpenMobileSidebar}
          aria-label="Open navigation menu"
        >
          <Menu className="h-5 w-5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="hidden md:inline-flex"
          onClick={onToggleDesktopSidebar}
          aria-label="Toggle sidebar"
        >
          <PanelLeft className="h-5 w-5" />
        </Button>
        <BrandLogo />
      </div>

      {/* Search Bar with Suggestions */}
      <div
        ref={searchWrapRef}
        className="relative order-last w-full min-w-0 sm:order-none sm:flex-1 sm:max-w-xl"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitSearch(searchValue);
          }}
          className="flex items-center"
        >
          <div className="relative flex w-full items-center">
            <Search className="pointer-events-none absolute left-3.5 h-4 w-4 text-muted-foreground" />
            <input
              ref={searchInputRef}
              id="header-search-input"
              name="q"
              type="search"
              maxLength={MAX_GLOBAL_SEARCH_QUERY_LENGTH}
              value={searchValue}
              onFocus={() => {
                isSearchFocusedRef.current = true;
                setSearchOpen(true);
              }}
              onBlur={() => {
                isSearchFocusedRef.current = false;
              }}
              onChange={(e) => {
                setSearchValue(e.target.value);
                setSearchOpen(true);
              }}
              placeholder="Search videos, channels, categories..."
              aria-label="Search MyTube"
              className="h-10 w-full rounded-full border border-input bg-card pl-10 pr-20 text-sm text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/25"
            />
            {searchValue && (
              <button
                type="button"
                onClick={() => {
                  setSearchValue("");
                  searchInputRef.current?.focus();
                }}
                aria-label="Clear search"
                className="absolute right-12 rounded-full p-1 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="submit"
              aria-label="Run search"
              className="absolute right-1.5 flex h-7 items-center rounded-full bg-secondary px-3 text-xs font-semibold text-secondary-foreground hover:bg-accent hover:text-accent-foreground transition-colors"
            >
              Go
            </button>
          </div>
        </form>

        {searchOpen && (
          <div className="absolute left-0 right-0 top-12 z-50 overflow-hidden rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-lg">
            {suggestions.recent.length > 0 && (
              <div className="mb-1.5">
                <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Recent searches
                </div>
                {suggestions.recent.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => {
                      setSearchValue(item);
                      submitSearch(item);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-muted"
                  >
                    <Clock className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="truncate">{item}</span>
                  </button>
                ))}
              </div>
            )}

            {suggestions.categories.length > 0 && (
              <div className="mb-1.5">
                <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Browse categories
                </div>
                <div className="flex flex-wrap gap-1.5 px-2.5 py-1">
                  {suggestions.categories.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => {
                        setSearchOpen(false);
                        setLocation(`/explore?category=${encodeURIComponent(cat.slug)}`);
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/70 px-2.5 py-1 text-xs font-medium hover:bg-accent hover:text-accent-foreground"
                    >
                      <Compass className="h-3 w-3" />
                      {cat.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="border-t border-border pt-1.5 mt-1 flex items-center justify-between px-2.5 py-1 text-xs text-muted-foreground">
              <span>Press Enter to search</span>
              <button
                type="button"
                onClick={() => {
                  setSearchOpen(false);
                  setLocation("/study");
                }}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <GraduationCap className="h-3.5 w-3.5" />
                Open Study Mode
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Right Actions */}
      <div className="flex items-center gap-1 sm:gap-2 shrink-0">
        <Button asChild variant="outline" size="sm" className="gap-1.5 rounded-full">
          <Link href="/upload" aria-label="Upload video">
            <Upload className="h-4 w-4" />
            <span className="hidden sm:inline">Upload</span>
          </Link>
        </Button>

        {/* Notifications */}
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon" className="rounded-full" aria-label="Notifications">
              <Bell className="h-5 w-5" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 p-3">
            <div className="flex items-center justify-between border-b border-border pb-2">
              <span className="text-sm font-semibold">Notifications</span>
              <Badge variant="secondary" className="text-[10px]">
                Live status
              </Badge>
            </div>
            <div className="mt-2.5 space-y-2.5 text-xs">
              <div className="rounded-lg border border-border bg-muted/40 p-2.5">
                <div className="flex items-center gap-1.5 font-semibold text-foreground">
                  <Sparkles className="h-3.5 w-3.5 text-primary" />
                  AI Provider Status
                </div>
                <p className="mt-1 text-muted-foreground leading-relaxed">
                  {aiStatusQuery.data?.message ?? "Checking AI provider configuration..."}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-muted/40 p-2.5">
                <div className="font-semibold text-foreground">Study Mode preserved</div>
                <p className="mt-1 text-muted-foreground leading-relaxed">
                  Your distraction-free YouTube playlists remain available in{" "}
                  <Link href="/study" className="font-medium text-primary underline">
                    Study Mode
                  </Link>
                  .
                </p>
              </div>
            </div>
          </PopoverContent>
        </Popover>

        {/* Theme Toggle */}
        <Button
          variant="ghost"
          size="icon"
          onClick={toggleTheme}
          className="rounded-full"
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        >
          {theme === "dark" ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
        </Button>

        {/* User Menu */}
        {isAuthenticated && user ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="rounded-full" aria-label="User profile menu">
                <Avatar className="h-8 w-8 border border-border">
                  {myChannelQuery.data?.avatarUrl && (
                    <AvatarImage src={myChannelQuery.data.avatarUrl} alt={user.name ?? "Avatar"} />
                  )}
                  <AvatarFallback className="bg-primary text-primary-foreground text-xs font-bold">
                    {userInitials}
                  </AvatarFallback>
                </Avatar>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel>
                <div className="flex flex-col space-y-0.5">
                  <span className="text-sm font-semibold">{user.name || "MyTube Creator"}</span>
                  {user.email && (
                    <span className="text-xs font-normal text-muted-foreground truncate">
                      {user.email}
                    </span>
                  )}
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setLocation(`/channel/${channelHandle}`)}>
                <UserIcon className="mr-2 h-4 w-4" />
                Your Channel
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setLocation("/studio")}>
                <LayoutDashboard className="mr-2 h-4 w-4" />
                Creator Studio
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setLocation("/settings")}>
                <Settings className="mr-2 h-4 w-4" />
                Settings
              </DropdownMenuItem>
              {user.role === "admin" && (
                <DropdownMenuItem onClick={() => setLocation("/admin")}>
                  <Shield className="mr-2 h-4 w-4" />
                  Admin Dashboard
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => void logout()} className="text-destructive">
                <LogOut className="mr-2 h-4 w-4" />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <Button asChild size="sm" className="rounded-full gap-1.5">
            <Link href="/auth" aria-label="Sign in">
              <LogIn className="h-4 w-4" />
              <span className="hidden sm:inline">Sign in</span>
            </Link>
          </Button>
        )}
      </div>
    </header>
  );
}
