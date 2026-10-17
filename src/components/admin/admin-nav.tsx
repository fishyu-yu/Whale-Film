"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const ITEMS = [
  { href: "/admin", label: "概览" },
  { href: "/admin/titles", label: "影视作品" },
  { href: "/admin/metadata", label: "元数据（TMDB）" },
  { href: "/admin/matching", label: "匹配审核" },
  { href: "/admin/files", label: "文件索引" },
  { href: "/admin/providers", label: "媒体提供方" },
  { href: "/admin/cloud", label: "云盘账户" },
  { href: "/admin/sources", label: "媒体来源" },
  { href: "/admin/sync", label: "同步任务" },
  { href: "/admin/users", label: "用户" },
  { href: "/admin/audit", label: "操作日志" },
];

export function AdminNav() {
  const pathname = usePathname();
  return (
    <nav className="scrollbar-none flex gap-1 overflow-x-auto md:flex-col">
      {ITEMS.map((i) => {
        const active = i.href === "/admin" ? pathname === "/admin" : pathname.startsWith(i.href);
        return (
          <Link
            key={i.href}
            href={i.href}
            className={cn(
              "rounded-md px-3 py-2 text-sm whitespace-nowrap text-muted-foreground hover:bg-white/5 hover:text-foreground",
              active && "bg-white/5 font-medium text-foreground",
            )}
          >
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}
