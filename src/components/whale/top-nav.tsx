"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", label: "首页" },
  { href: "/library", label: "片库" },
  { href: "/history", label: "观影历史" },
  { href: "/favorites", label: "收藏" },
  { href: "/sources", label: "影视源" },
];

function Nav({ pathname }: { pathname: string | null }) {
  return (
    <nav className="top-nav" aria-label="主导航">
      {LINKS.map((l) => {
        const active = pathname != null && (l.href === "/" ? pathname === "/" : pathname.startsWith(l.href));
        return (
          <Link
            key={l.href}
            href={l.href}
            className={`emby-tab-button${active ? " emby-tab-button-active" : ""}`}
            aria-current={active ? "page" : undefined}
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function TopNav() {
  return <Nav pathname={usePathname()} />;
}

export function TopNavFallback() {
  return <Nav pathname={null} />;
}
