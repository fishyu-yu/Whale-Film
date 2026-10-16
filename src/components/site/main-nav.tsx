"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/", label: "首页" },
  { href: "/movies", label: "电影" },
  { href: "/series", label: "剧集" },
  { href: "/anime", label: "动漫" },
  { href: "/favorites", label: "收藏" },
];

export function MainNav() {
  const pathname = usePathname();
  return (
    <nav className="scrollbar-none flex items-center gap-1 overflow-x-auto text-sm">
      {LINKS.map((l) => {
        const active = l.href === "/" ? pathname === "/" : pathname.startsWith(l.href);
        return (
          <Link
            key={l.href}
            href={l.href}
            className={cn(
              "rounded-md px-2.5 py-1.5 whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground",
              active && "text-foreground font-medium",
            )}
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
