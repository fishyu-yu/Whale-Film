import type { Metadata } from "next";
import Link from "next/link";
import "@/styles/abyss/abyss.css";
import "@/styles/site/app.css";
import "@/styles/site/bridge.css";

// Unmatched URLs. The app has two root layouts ((site) and (console)), so the
// 404 page brings its own styles (see experimental.globalNotFound).
export const metadata: Metadata = { title: "页面不存在 · 映集" };

export default function GlobalNotFound() {
  return (
    <html lang="zh-CN" data-theme="dark">
      <body>
        <main id="main">
          <section className="library">
            <div className="empty-state">
              <h3>页面不存在</h3>
              <p>你访问的地址不存在或已经移动。</p>
              <Link className="btn btn-info" href="/">
                返回首页
              </Link>
            </div>
          </section>
        </main>
      </body>
    </html>
  );
}
