import { Link } from "wouter";
import { cn } from "@/lib/utils";

interface BrandLogoProps {
  compact?: boolean;
  className?: string;
}

export function BrandLogo({ compact = false, className }: BrandLogoProps) {
  return (
    <Link
      href="/"
      className={cn("inline-flex items-center gap-2.5 group select-none", className)}
      aria-label="MyTube Home"
    >
      <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center gap-0.5 rounded-[9px] bg-[#155b3b] shadow-sm transition-transform duration-200 group-hover:-translate-y-0.5">
        <span className="h-2.5 w-[3px] rounded-full bg-[#a8f2c1]/75 transition-all group-hover:h-3" />
        <span className="h-4 w-[3px] rounded-full bg-[#b7f6c9]" />
        <span className="h-3 w-[3px] rounded-full bg-[#a8f2c1]/85 transition-all group-hover:h-3.5" />
      </span>
      {!compact && (
        <span className="font-display text-lg font-extrabold tracking-tight text-foreground">
          My<span className="text-primary font-bold">Tube</span>
        </span>
      )}
    </Link>
  );
}
