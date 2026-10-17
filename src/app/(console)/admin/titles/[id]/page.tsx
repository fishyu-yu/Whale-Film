import Link from "next/link";
import { notFound } from "next/navigation";
import {
  addEpisode,
  addSeason,
  deleteEpisode,
  deleteSeason,
  deleteTitle,
  setTitleStatus,
  updateEpisode,
  updateTitle,
} from "@/app/(console)/admin/actions";
import { ActionForm } from "@/components/admin/action-form";
import { PageHeader } from "@/components/admin/page-header";
import { StatusBadge } from "@/components/admin/status-badge";
import { SubmitButton } from "@/components/admin/submit-button";
import { TitleMetadataCard, TitleRightsCard } from "@/components/admin/title-metadata-card";
import { TitleFields } from "@/components/admin/title-form";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { db } from "@/lib/db";
import { GLOBAL_ONLY } from "@/server/cloud/access";

export const metadata = { title: "编辑作品" };

export default async function EditTitlePage({ params }: PageProps<"/admin/titles/[id]">) {
  const { id } = await params;
  const title = await db.title.findFirst({
    where: { id, ownerUserId: null },
    include: {
      seasons: {
        orderBy: { number: "asc" },
        include: {
          episodes: {
            orderBy: { number: "asc" },
            include: { files: { where: { source: GLOBAL_ONLY }, select: { id: true } } },
          },
        },
      },
      files: {
        where: { source: GLOBAL_ONLY },
        include: { source: { select: { name: true } } },
        orderBy: [{ episodeId: "asc" }, { priority: "asc" }],
      },
    },
  });
  if (!title) notFound();

  const playable = title.files.some((f) => !f.missing);

  return (
    <div className="space-y-8">
      <PageHeader
        title={title.name}
        description={
          <span className="flex items-center gap-2">
            <StatusBadge status={title.status} />
            <span>
              元数据：{title.metadataProvider ?? title.metadataSource}
              {title.metadataRef ? `（${title.metadataRef}）` : ""}
            </span>
            {title.status === "PUBLISHED" && (
              <Link href={`/title/${title.slug}`} className="underline-offset-4 hover:underline">
                查看前台
              </Link>
            )}
          </span>
        }
        actions={
          <>
            {title.status !== "PUBLISHED" && (
              <form action={setTitleStatus.bind(null, title.id, "PUBLISHED")}>
                <SubmitButton disabled={!playable} title={playable ? undefined : "需要至少关联一个文件"}>
                  发布
                </SubmitButton>
              </form>
            )}
            {title.status === "PUBLISHED" && (
              <form action={setTitleStatus.bind(null, title.id, "ARCHIVED")}>
                <SubmitButton variant="secondary">下架</SubmitButton>
              </form>
            )}
            {title.status === "ARCHIVED" && (
              <form action={setTitleStatus.bind(null, title.id, "DRAFT")}>
                <SubmitButton variant="secondary">转为草稿</SubmitButton>
              </form>
            )}
            <form action={deleteTitle.bind(null, title.id)}>
              <SubmitButton variant="destructive" confirm="确定删除该作品？关联的文件会保留在索引中。">
                删除
              </SubmitButton>
            </form>
          </>
        }
      />

      <TitleMetadataCard title={title} />

      <Card>
        <CardHeader>
          <CardTitle>基本信息</CardTitle>
        </CardHeader>
        <CardContent>
          <ActionForm action={updateTitle.bind(null, title.id)}>
            {/* Remount the uncontrolled fields when the title changes (sync, restored override). */}
            <TitleFields key={title.updatedAt.toISOString()} title={title} />
          </ActionForm>
        </CardContent>
      </Card>

      <TitleRightsCard title={title} />

      {title.type === "SERIES" && (
        <Card>
          <CardHeader>
            <CardTitle>季与剧集</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            {title.seasons.map((season) => (
              <div key={season.id} className="space-y-3 rounded-lg border border-white/5 p-4">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold">
                    第 {season.number} 季{season.name ? ` · ${season.name}` : ""}
                  </h3>
                  <form action={deleteSeason.bind(null, season.id)}>
                    <SubmitButton size="sm" variant="ghost" confirm="删除整季及其剧集？">
                      删除季
                    </SubmitButton>
                  </form>
                </div>
                {season.episodes.map((ep) => (
                  <div key={ep.id} className="flex flex-wrap items-center gap-2">
                    <span className="w-14 text-sm text-muted-foreground">E{ep.number}</span>
                    <ActionForm action={updateEpisode.bind(null, ep.id)} className="flex flex-1 flex-wrap gap-2">
                      <div key={`${ep.name}|${ep.overview}`} className="contents">
                        <Input name="name" defaultValue={ep.name ?? ""} placeholder="集标题" className="w-56" />
                        <Input
                          name="overview"
                          defaultValue={ep.overview ?? ""}
                          placeholder="简介"
                          className="min-w-40 flex-1"
                        />
                      </div>
                      <SubmitButton size="sm" variant="secondary">
                        保存
                      </SubmitButton>
                    </ActionForm>
                    <span className="text-xs text-muted-foreground">{ep.files.length} 个文件</span>
                    <form action={deleteEpisode.bind(null, ep.id)}>
                      <SubmitButton size="sm" variant="ghost" confirm="删除该集？">
                        删除
                      </SubmitButton>
                    </form>
                  </div>
                ))}
                <ActionForm action={addEpisode.bind(null, season.id)} className="flex flex-wrap gap-2 pt-2">
                  <Input name="number" type="number" min={0} required placeholder="集号" className="w-24" />
                  <Input name="name" placeholder="集标题（可选）" className="w-56" />
                  <SubmitButton size="sm" variant="outline">
                    添加剧集
                  </SubmitButton>
                </ActionForm>
              </div>
            ))}
            <ActionForm action={addSeason.bind(null, title.id)} className="flex flex-wrap gap-2">
              <Input name="number" type="number" min={0} required placeholder="季号" className="w-24" />
              <Input name="name" placeholder="季名称（可选）" className="w-56" />
              <SubmitButton variant="outline">添加季</SubmitButton>
            </ActionForm>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>已关联文件</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {title.files.length === 0 && (
            <p className="text-muted-foreground">
              尚未关联文件。请到{" "}
              <Link href="/admin/files?filter=unmapped" className="underline">
                文件索引
              </Link>{" "}
              中关联。
            </p>
          )}
          {title.files.map((f) => {
            const ep = title.seasons
              .flatMap((s) => s.episodes.map((e) => ({ ...e, s: s.number })))
              .find((e) => e.id === f.episodeId);
            return (
              <div key={f.id} className="flex flex-wrap items-center gap-2">
                {ep && (
                  <span className="text-muted-foreground">
                    S{ep.s}E{ep.number}
                  </span>
                )}
                <span className="font-mono text-xs break-all">{f.path}</span>
                <span className="text-xs text-muted-foreground">
                  ({f.source.name}
                  {f.missing ? "，缺失" : ""})
                </span>
                <Link href={`/admin/files?q=${encodeURIComponent(f.name)}`} className="text-xs underline">
                  修改
                </Link>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
