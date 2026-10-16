import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";

export function TitleRail({ heading, href, children }: { heading: string; href?: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between px-4 md:px-8">
        <h2 className="text-lg font-semibold tracking-tight md:text-xl">{heading}</h2>
        {href && (
          <Link href={href} className="flex items-center text-sm text-muted-foreground hover:text-foreground">
            全部 <ChevronRightIcon className="size-4" />
          </Link>
        )}
      </div>
      <div className="scrollbar-none flex snap-x gap-3 overflow-x-auto px-4 pb-2 md:gap-4 md:px-8 [&>*]:w-32 [&>*]:shrink-0 [&>*]:snap-start sm:[&>*]:w-36 md:[&>*]:w-44">
        {children}
      </div>
    </section>
  );
}

export function TitleGrid({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7">
      {children}
    </div>
  );
}
