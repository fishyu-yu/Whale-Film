import Link from "next/link";

// Footer from the original frontend, plus the CineFlow site pages.
export function SiteFooter() {
  return (
    <footer>
      <Link className="footer-brand" href="/">
        映集 <span>YINGJI</span>
      </Link>
      <p>光影之间，总有一个属于你的故事。</p>
      <div>
        <a href="https://github.com/AumGupta/abyss-jellyfin" target="_blank" rel="noopener noreferrer">
          基于 Abyss 开源主题
        </a>
        <span>·</span>
        <Link href="/open-source">开源组件与许可证</Link>
        <span>·</span>
        <Link href="/credits">海报与资料来源</Link>
        <span>·</span>
        <Link href="/about">关于</Link>
      </div>
    </footer>
  );
}
