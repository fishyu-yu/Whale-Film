import type { Metadata } from "next";
import { db } from "@/lib/db";
import { DEMO_FILES } from "@/server/providers/demo-files";

export const metadata: Metadata = { title: "内容来源" };

export default async function CreditsPage() {
  const titles = await db.title.findMany({
    where: { status: "PUBLISHED", credit: { not: null } },
    orderBy: { name: "asc" },
    select: { id: true, name: true, originalName: true, credit: true },
  });
  const demo = DEMO_FILES.filter((f) => f.license !== "n/a");

  return (
    <div className="mx-auto max-w-4xl space-y-10 px-4 py-12 md:px-8">
      <div className="space-y-3">
        <h1 className="text-3xl font-bold tracking-tight">内容来源</h1>
        <p className="text-muted-foreground">本页列出站内作品的版权与许可信息。所有版权归其原始权利人所有。</p>
      </div>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">已发布作品</h2>
        {titles.length === 0 ? (
          <p className="text-sm text-muted-foreground">暂无。</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {titles.map((t) => (
              <li key={t.id}>
                <span className="font-medium">{t.name}</span>
                {t.originalName && t.originalName !== t.name && (
                  <span className="text-muted-foreground">（{t.originalName}）</span>
                )}
                <span className="text-muted-foreground"> — {t.credit}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">演示媒体文件</h2>
        <p className="text-sm text-muted-foreground">
          演示来源（DemoProvider）中的视频直接从原始托管方播放，CineFlow 不保存或修改这些文件。
        </p>
        <ul className="space-y-2 text-sm">
          {demo.map((f) => (
            <li key={f.path}>
              <span className="font-mono text-xs">{f.path.split("/").pop()}</span>
              <span className="text-muted-foreground">
                {" "}
                — {f.attribution} · {f.license} ·{" "}
                <a
                  href={f.sourcePage}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-4"
                >
                  来源
                </a>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
