import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { requireUser } from "@/server/session";

export const metadata: Metadata = {
  title: { default: "个人中心", template: "%s · 个人中心" },
  robots: { index: false },
};

async function AccountGate({ children }: { children: React.ReactNode }) {
  await requireUser("/account/cloud");
  return <>{children}</>;
}

// Personal centre for cloud accounts. Same shadcn/Tailwind root layout as the console.
export default function AccountLayout({ children }: LayoutProps<"/account">) {
  return (
    <div className="mx-auto max-w-screen-xl px-4 py-6 md:px-8">
      <nav className="mb-6 flex gap-1 text-sm" aria-label="个人中心">
        <Link href="/account/cloud" className="rounded-md px-3 py-2 hover:bg-white/5">
          我的云盘
        </Link>
        <Link href="/account/library" className="rounded-md px-3 py-2 hover:bg-white/5">
          我的影视库
        </Link>
        <Link href="/" className="ml-auto rounded-md px-3 py-2 text-muted-foreground hover:bg-white/5">
          返回前台
        </Link>
      </nav>
      <Suspense fallback={<Skeleton className="h-64 w-full" />}>
        <AccountGate>{children}</AccountGate>
      </Suspense>
    </div>
  );
}
