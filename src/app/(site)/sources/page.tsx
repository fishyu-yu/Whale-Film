import type { Metadata } from "next";
import { TvboxSearch } from "@/components/whale/tvbox-search";
import { db } from "@/lib/db";
import { requireUser } from "@/server/session";
import { getTvboxSettings, viewerOf } from "@/server/tvbox/service";
import { usableConfigWhere } from "@/server/tvbox/service-core";
import { addPrivateConfig, deletePrivateConfig, refreshPrivateConfig } from "./actions";

export const metadata: Metadata = { title: "影视源搜索" };

export default async function SourcesPage({ searchParams }: PageProps<"/sources">) {
  const user = await requireUser("/sources");
  const sp = await searchParams;
  const viewer = viewerOf(user);
  const settings = await getTvboxSettings();
  const [siteCount, mine] = await Promise.all([
    db.tvboxSite.count({
      where: {
        enabled: true,
        hidden: false,
        searchable: true,
        support: settings.spiderHostUrl ? { in: ["supported", "spider"] } : "supported",
        config: usableConfigWhere(viewer),
      },
    }),
    db.tvboxConfig.findMany({
      where: { scope: "PRIVATE", ownerId: user.id },
      orderBy: { createdAt: "asc" },
      include: { _count: { select: { sites: true } } },
    }),
  ]);
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  const canAdd = settings.allowPrivateConfigs || viewer.admin;

  return (
    <section className="library" aria-labelledby="sources-title">
      <div className="section-heading">
        <div>
          <div className="overline">TVBOX SOURCES</div>
          <h2 id="sources-title">
            影视源搜索<span className="heading-dot">.</span>
          </h2>
          <p>同时搜索 {siteCount} 个可用站点，结果逐个站点返回；站点失败不影响其他站点。</p>
        </div>
      </div>

      {notice && (
        <p className="tvbox-status" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="tvbox-status tvbox-failed" role="alert">
          {error}
        </p>
      )}

      {siteCount > 0 ? <TvboxSearch /> : <p className="tvbox-status">暂时没有可搜索的影视源，请联系管理员添加。</p>}

      {canAdd && (
        <div className="tvbox-private">
          <h3>我的私人影视源</h3>
          <p className="tvbox-status">仅你自己可见，不会出现在其他用户（包括管理员）的搜索和列表中。</p>
          <ul className="tvbox-config-list">
            {mine.map((c) => (
              <li key={c.id}>
                <span>
                  {c.name}（{c._count.sites} 个站点）{c.lastError ? ` · 最近同步失败：${c.lastError}` : ""}
                </span>
                {c.sourceUrl && (
                  <form action={refreshPrivateConfig.bind(null, c.id)}>
                    <button className="btn btn-info" type="submit">
                      刷新
                    </button>
                  </form>
                )}
                <form action={deletePrivateConfig.bind(null, c.id)}>
                  <button className="btn btn-info" type="submit">
                    删除
                  </button>
                </form>
              </li>
            ))}
          </ul>
          <form action={addPrivateConfig} className="tvbox-add-form">
            <input name="name" placeholder="名称" maxLength={60} />
            <input name="url" placeholder="配置地址（JSON / XML）" />
            <textarea name="text" placeholder="或粘贴配置内容" rows={4} />
            <button className="btn btn-play" type="submit">
              添加
            </button>
          </form>
        </div>
      )}
    </section>
  );
}
