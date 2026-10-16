import type { Metadata, Viewport } from "next";
import { DragScroll } from "@/components/whale/drag-scroll";
import { SiteFooter } from "@/components/whale/footer";
import { SiteHeader } from "@/components/whale/header";
import { ToastProvider } from "@/components/whale/toast";
// 映集 (Whale-Film) styles, loaded in the same order as the original
// frontend/prototype/index.html. The files are kept unmodified; Next.js
// specific additions live in bridge.css.
import "@/styles/abyss/abyss.css";
import "@/styles/abyss/spotlight.css";
import "@/styles/site/app.css";
import "@/styles/site/catalog.css";
import "@/styles/site/cinema.css";
import "@/styles/site/bridge.css";

export const metadata: Metadata = {
  title: { default: "映集 · 电影，值得相遇", template: "%s · 映集" },
  description: "映集，发现电影、动漫与电视剧。按频道、国家、类型、年份之前和语言自由筛选，建立自己的观影记录。",
};

export const viewport: Viewport = { themeColor: "#101010" };

export default function SiteLayout({ children, modal }: { children: React.ReactNode; modal: React.ReactNode }) {
  return (
    <html lang="zh-CN" data-theme="dark">
      <body>
        <ToastProvider>
          <a className="skip-link" href="#main">
            跳至内容
          </a>
          <SiteHeader />
          <main id="main">{children}</main>
          <SiteFooter />
          {modal}
        </ToastProvider>
        <DragScroll />
      </body>
    </html>
  );
}
