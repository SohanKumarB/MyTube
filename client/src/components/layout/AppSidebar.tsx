import { useAuth } from "@/_core/hooks/useAuth";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  Clock,
  Compass,
  Flame,
  GraduationCap,
  History,
  Home,
  LayoutDashboard,
  ListVideo,
  PlaySquare,
  Settings,
  Shield,
} from "lucide-react";
import { Link, useLocation, useSearch } from "wouter";
import { BrandLogo } from "./BrandLogo";

interface NavItem {
  label: string;
  href: string;
  match: (location: string, search: string) => boolean;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
}

const PRIMARY_ITEMS: NavItem[] = [
  {
    label: "Home",
    href: "/",
    match: (loc) => loc === "/",
    icon: Home,
  },
  {
    label: "Explore",
    href: "/explore",
    match: (loc, search) => loc === "/explore" && !search.includes("sort=trending"),
    icon: Compass,
  },
  {
    label: "Trending",
    href: "/explore?sort=trending",
    match: (loc, search) => loc === "/explore" && search.includes("sort=trending"),
    icon: Flame,
  },
  {
    label: "Subscriptions",
    href: "/subscriptions",
    match: (loc) => loc === "/subscriptions",
    icon: PlaySquare,
  },
];

const LIBRARY_ITEMS: NavItem[] = [
  {
    label: "History",
    href: "/history",
    match: (loc) => loc === "/history",
    icon: History,
  },
  {
    label: "Playlists",
    href: "/playlists",
    match: (loc, search) =>
      (loc === "/playlists" && !search.includes("tab=watch-later")) ||
      loc.startsWith("/playlists/"),
    icon: ListVideo,
  },
  {
    label: "Watch Later",
    href: "/watch-later",
    match: (loc, search) =>
      loc === "/watch-later" || (loc === "/playlists" && search.includes("tab=watch-later")),
    icon: Clock,
  },
  {
    label: "Study Mode",
    href: "/study",
    match: (loc) => loc === "/study",
    icon: GraduationCap,
    badge: "Focus",
  },
];

const STUDIO_ITEMS: NavItem[] = [
  {
    label: "Creator Studio",
    href: "/studio",
    match: (loc) => loc === "/studio" || loc.startsWith("/studio/"),
    icon: LayoutDashboard,
  },
  {
    label: "Settings",
    href: "/settings",
    match: (loc) => loc === "/settings",
    icon: Settings,
  },
];

interface AppSidebarProps {
  collapsed: boolean;
  mobileOpen: boolean;
  onMobileOpenChange: (open: boolean) => void;
}

function SidebarNavContent({
  collapsed,
  onNavigate,
}: {
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const [location] = useLocation();
  const search = useSearch();
  const { user } = useAuth();

  const isAdmin = user?.role === "admin";
  const accountItems: NavItem[] = isAdmin
    ? [
        ...STUDIO_ITEMS,
        {
          label: "Admin",
          href: "/admin",
          match: (loc) => loc === "/admin",
          icon: Shield,
        },
      ]
    : STUDIO_ITEMS;

  const renderGroup = (title: string, items: NavItem[]) => (
    <div className="space-y-1">
      {!collapsed && (
        <div className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {title}
        </div>
      )}
      {items.map((item) => {
        const Icon = item.icon;
        const active = item.match(location, search);
        const linkEl = (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            className={cn(
              "flex h-10 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors",
              collapsed ? "justify-center px-0" : "justify-start",
              active
                ? "bg-accent text-accent-foreground font-semibold"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
            aria-current={active ? "page" : undefined}
          >
            <Icon className="h-[18px] w-[18px] shrink-0" />
            {!collapsed && <span className="truncate">{item.label}</span>}
            {!collapsed && item.badge && (
              <span className="ml-auto rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-bold text-primary">
                {item.badge}
              </span>
            )}
          </Link>
        );

        if (collapsed) {
          return (
            <Tooltip key={item.href}>
              <TooltipTrigger asChild>{linkEl}</TooltipTrigger>
              <TooltipContent side="right">{item.label}</TooltipContent>
            </Tooltip>
          );
        }
        return linkEl;
      })}
    </div>
  );

  return (
    <nav className="flex flex-1 flex-col gap-3 overflow-y-auto px-2.5 py-3" aria-label="Main navigation">
      {renderGroup("Discover", PRIMARY_ITEMS)}
      <div className="h-px bg-border mx-1" />
      {renderGroup("Library", LIBRARY_ITEMS)}
      <div className="h-px bg-border mx-1" />
      {renderGroup("Workspace", accountItems)}
    </nav>
  );
}

export function AppSidebar({ collapsed, mobileOpen, onMobileOpenChange }: AppSidebarProps) {
  return (
    <>
      {/* Desktop Collapsible Sidebar */}
      <aside
        className={cn(
          "hidden md:flex shrink-0 flex-col border-r border-border bg-card/70 transition-[width] duration-200",
          "sticky top-16 h-[calc(100vh-4rem)]",
          collapsed ? "w-[72px]" : "w-60"
        )}
      >
        <SidebarNavContent collapsed={collapsed} />
      </aside>

      {/* Mobile Drawer */}
      <Sheet open={mobileOpen} onOpenChange={onMobileOpenChange}>
        <SheetContent side="left" className="w-72 p-0 flex flex-col">
          <SheetHeader className="border-b border-border px-4 py-3.5 text-left">
            <SheetTitle className="flex items-center">
              <BrandLogo />
            </SheetTitle>
          </SheetHeader>
          <SidebarNavContent collapsed={false} onNavigate={() => onMobileOpenChange(false)} />
        </SheetContent>
      </Sheet>
    </>
  );
}
