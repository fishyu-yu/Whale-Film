import Link from "next/link";
import { Suspense } from "react";
import { SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { MainNav } from "./main-nav";
import { UserMenu } from "./user-menu";

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-white/5 bg-background/80 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="mx-auto flex h-14 max-w-screen-2xl items-center gap-4 px-4 md:px-8">
        <Link href="/" className="text-lg font-bold tracking-tight text-primary">
          CineFlow
        </Link>
        <Suspense fallback={<div className="flex-1" />}>
          <MainNav />
        </Suspense>
        <div className="ml-auto flex items-center gap-1">
          <Button asChild variant="ghost" size="icon" aria-label="搜索">
            <Link href="/search">
              <SearchIcon />
            </Link>
          </Button>
          <Suspense fallback={<Skeleton className="h-8 w-16" />}>
            <UserMenu />
          </Suspense>
        </div>
      </div>
    </header>
  );
}
