"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

// The console root layout serves both /admin and the personal centre (/account).
export function ConsoleBrand() {
  const personal = usePathname().startsWith("/account");
  return (
    <Link href={personal ? "/account/cloud" : "/admin"} className="text-lg font-bold tracking-tight">
      映集 <span className="text-sm font-normal text-muted-foreground">{personal ? "个人中心" : "管理后台"}</span>
    </Link>
  );
}
