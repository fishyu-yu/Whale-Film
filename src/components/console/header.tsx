import Link from "next/link";
import { Suspense } from "react";
import { ExternalLinkIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { ConsoleBrand } from "./brand";
import { UserMenu } from "./user-menu";

export function ConsoleHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-white/5 bg-background/80 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="mx-auto flex h-14 max-w-screen-2xl items-center gap-4 px-4 md:px-8">
        <Suspense fallback={<span className="text-lg font-bold tracking-tight">映集</span>}>
          <ConsoleBrand />
        </Suspense>
        <div className="ml-auto flex items-center gap-3">
          <Link href="/" className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            前台首页 <ExternalLinkIcon className="size-3.5" />
          </Link>
          <Suspense fallback={<Skeleton className="h-8 w-16" />}>
            <UserMenu />
          </Suspense>
        </div>
      </div>
    </header>
  );
}
