import type { Metadata } from "next";
import { COMPONENTS } from "@/lib/open-source";

export const metadata: Metadata = { title: "开源组件" };

export default function OpenSourcePage() {
  return (
    <section className="library prose-page" aria-labelledby="library-title">
      <div className="section-heading">
        <div>
          <div className="overline">OPEN SOURCE</div>
          <h2 id="library-title">
            开源组件<span className="heading-dot">.</span>
          </h2>
          <p id="section-description">
            映集（CineFlow）以 GPL-3.0
            许可证发布，并复用下列开源项目。所有版权归各自的权利人所有；全部依赖与许可证原文见代码仓库的
            THIRD_PARTY_NOTICES.md 与 docs/THIRD_PARTY_LICENSES.md。
          </p>
        </div>
      </div>
      <div className="prose-table-wrap">
        <table className="prose-table">
          <thead>
            <tr>
              <th>项目</th>
              <th>作者 / 版权人</th>
              <th>许可证</th>
              <th>用途</th>
            </tr>
          </thead>
          <tbody>
            {COMPONENTS.map((c) => (
              <tr key={c.name}>
                <td>
                  <a href={c.url} target="_blank" rel="noopener noreferrer">
                    {c.name}
                  </a>
                </td>
                <td>{c.author}</td>
                <td>
                  <code>{c.license}</code>
                </td>
                <td>{c.use}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
