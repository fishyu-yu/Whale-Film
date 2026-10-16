import Link from "next/link";

export function SiteFooter() {
  return (
    <footer className="border-t border-white/5 py-8 text-sm text-muted-foreground">
      <div className="mx-auto flex max-w-screen-2xl flex-col gap-3 px-4 md:flex-row md:items-center md:justify-between md:px-8">
        <p>CineFlow · 影视内容版权归其原始权利人所有。</p>
        <nav className="flex gap-4">
          <Link href="/about" className="hover:text-foreground">
            关于
          </Link>
          <Link href="/open-source" className="hover:text-foreground">
            开源组件
          </Link>
          <Link href="/credits" className="hover:text-foreground">
            内容来源
          </Link>
        </nav>
      </div>
    </footer>
  );
}
