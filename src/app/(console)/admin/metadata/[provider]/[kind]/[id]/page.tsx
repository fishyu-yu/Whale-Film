import Link from "next/link";
import { notFound } from "next/navigation";
import { importMetadata, linkMetadata } from "@/app/(console)/admin/actions";
import { ActionForm } from "@/components/admin/action-form";
import { PageHeader } from "@/components/admin/page-header";
import { StatusBadge } from "@/components/admin/status-badge";
import { SubmitButton } from "@/components/admin/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { db } from "@/lib/db";
import { sizedImage } from "@/server/metadata/images";
import { findDuplicates } from "@/server/metadata/import";
import {
  FIELD_LABELS,
  IMAGE_FIELDS,
  isEmptyValue,
  sameValue,
  sourceValues,
  TITLE_FIELDS,
} from "@/server/metadata/merge";
import { getMetadataProvider } from "@/server/metadata/registry";
import {
  describeMetadataError,
  isUsable,
  kindToTitleType,
  refKey,
  type MetadataKind,
  type MetadataTitle,
} from "@/server/metadata/types";

export const metadata = { title: "元数据预览" };

function show(v: unknown): string {
  if (isEmptyValue(v)) return "—";
  if (Array.isArray(v)) {
    return v
      .map((x) => (typeof x === "object" && x && "name" in x ? (x as { name: string }).name : String(x)))
      .join(" / ");
  }
  if (typeof v === "object")
    return Object.entries(v as object)
      .map(([k, x]) => `${k}: ${x}`)
      .join("，");
  return String(v);
}

function LangNote({ language, wanted }: { language: string | null; wanted: string }) {
  if (!language) return <Badge variant="outline">无资料</Badge>;
  if (language === wanted) return null;
  return <Badge variant="secondary">来自 {language}</Badge>;
}

export default async function MetadataPreview({
  params,
  searchParams,
}: PageProps<"/admin/metadata/[provider]/[kind]/[id]">) {
  const { provider: providerId, kind, id } = await params;
  const sp = await searchParams;
  if (kind !== "movie" && kind !== "tv") notFound();
  let provider;
  try {
    provider = getMetadataProvider(providerId);
  } catch {
    notFound();
  }
  const ref = { kind: kind as MetadataKind, id };
  const status = provider.status();
  const titleId = typeof sp.titleId === "string" ? sp.titleId : "";
  const linkQ = typeof sp.linkQ === "string" ? sp.linkQ.trim() : "";

  let meta: MetadataTitle | null = null;
  let error: string | null = null;
  if (isUsable(status)) {
    try {
      meta = await provider.getTitle(ref);
    } catch (err) {
      error = describeMetadataError(err);
    }
  } else {
    error = status.message;
  }

  const back = `/admin/metadata?provider=${provider.id}${meta ? `&q=${encodeURIComponent(meta.name.value ?? meta.originalName ?? "")}` : ""}${titleId ? `&titleId=${titleId}` : ""}`;
  if (!meta) {
    return (
      <div className="space-y-6">
        <PageHeader title="元数据预览" description={`${provider.displayName} · ${refKey(ref)}`} />
        <Alert variant="destructive">
          <AlertTitle>无法读取资料</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
        <Button asChild variant="outline">
          <Link href={back}>返回搜索</Link>
        </Button>
      </div>
    );
  }

  const type = kindToTitleType(ref.kind);
  const dup = await findDuplicates(db, provider.id, ref, {
    name: meta.name.value,
    originalName: meta.originalName,
    year: meta.year,
  });
  const [target, linkResults] = await Promise.all([
    titleId ? db.title.findFirst({ where: { id: titleId, ownerUserId: null } }) : null,
    linkQ
      ? db.title.findMany({
          where: {
            type,
            ownerUserId: null,
            OR: [
              { name: { contains: linkQ, mode: "insensitive" } },
              { originalName: { contains: linkQ, mode: "insensitive" } },
            ],
          },
          select: { id: true, name: true, year: true, status: true, metadataProvider: true },
          take: 20,
        })
      : [],
  ]);
  const source = sourceValues(meta);
  const wanted = meta.requestedLanguage;
  const posterThumb = sizedImage(meta.posterUrl, "poster-detail");

  return (
    <div className="space-y-6">
      <PageHeader
        title={meta.name.value ?? meta.originalName ?? refKey(ref)}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">{ref.kind === "movie" ? "电影" : "电视剧"}</Badge>
            {provider.displayName} · {provider.id === "tmdb" ? "TMDB ID" : "ID"} {ref.id}
            {meta.sourceUrl && (
              <a href={meta.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline">
                查看来源
              </a>
            )}
          </span>
        }
        actions={
          <Button asChild variant="outline">
            <Link href={back}>取消</Link>
          </Button>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>资料预览</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-6 md:grid-cols-[180px_1fr]">
          <div className="aspect-[2/3] overflow-hidden rounded-md bg-muted">
            {posterThumb ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={posterThumb} alt="" className="size-full object-cover" />
            ) : (
              <div className="flex size-full items-center justify-center text-xs text-muted-foreground">无海报</div>
            )}
          </div>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div className="sm:col-span-2">
              <dt className="text-muted-foreground">中文名称</dt>
              <dd className="flex items-center gap-2 font-medium">
                {meta.name.value ?? "—"} <LangNote language={meta.name.language} wanted={wanted} />
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">原始名称</dt>
              <dd>{meta.originalName ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{ref.kind === "movie" ? "上映日期" : "首播日期"}</dt>
              <dd>{meta.releaseDate ?? meta.year ?? "—"}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="flex items-center gap-2 text-muted-foreground">
                中文简介 <LangNote language={meta.overview.language} wanted={wanted} />
              </dt>
              <dd className="whitespace-pre-line">{meta.overview.value ?? "—"}</dd>
            </div>
            {meta.originalOverview && meta.originalOverview !== meta.overview.value && (
              <div className="sm:col-span-2">
                <dt className="text-muted-foreground">原始简介</dt>
                <dd className="whitespace-pre-line text-muted-foreground">{meta.originalOverview}</dd>
              </div>
            )}
            <div>
              <dt className="text-muted-foreground">类型</dt>
              <dd>{meta.genres.join(" / ") || "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">国家 / 地区</dt>
              <dd>{meta.countries.join(" / ") || "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">原始语言</dt>
              <dd>{meta.originalLanguage ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{ref.kind === "movie" ? "片长" : "单集时长"}</dt>
              <dd>{meta.runtimeMin ? `${meta.runtimeMin} 分钟` : "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{ref.kind === "movie" ? "导演" : "主创"}</dt>
              <dd>{meta.director ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">评分</dt>
              <dd>{meta.rating != null ? `${meta.rating}（${meta.voteCount ?? 0} 票）` : "—"}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-muted-foreground">外部 ID</dt>
              <dd>{show(meta.externalIds)}</dd>
            </div>
            {meta.cast.length > 0 && (
              <div className="sm:col-span-2">
                <dt className="mb-2 text-muted-foreground">演员</dt>
                <dd className="flex flex-wrap gap-3">
                  {meta.cast.map((c) => (
                    <span
                      key={`${c.name}-${c.character}`}
                      className="flex w-20 flex-col items-center gap-1 text-center text-xs"
                    >
                      <span className="size-12 overflow-hidden rounded-full bg-muted">
                        {c.profileUrl && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={sizedImage(c.profileUrl, "profile")}
                            alt=""
                            loading="lazy"
                            className="size-full object-cover"
                          />
                        )}
                      </span>
                      <span>{c.name}</span>
                      {c.character && <span className="text-muted-foreground">{c.character}</span>}
                    </span>
                  ))}
                </dd>
              </div>
            )}
          </dl>
          {meta.seasons.length > 0 && (
            <div className="md:col-span-2">
              <h3 className="mb-2 text-sm font-semibold">季信息</h3>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>季</TableHead>
                    <TableHead>名称</TableHead>
                    <TableHead>集数</TableHead>
                    <TableHead>首播</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {meta.seasons.map((s) => (
                    <TableRow key={s.number}>
                      <TableCell>{s.number === 0 ? "特别篇" : `第 ${s.number} 季`}</TableCell>
                      <TableCell>{s.name ?? "—"}</TableCell>
                      <TableCell>{s.episodeCount ?? "—"}</TableCell>
                      <TableCell>{s.airDate ?? "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="mt-2 text-xs text-muted-foreground">
                导入时会读取每一季的剧集标题与简介（特别篇仅在本地已存在时同步）。
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>重复检查</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {dup.linked ? (
            <Alert>
              <AlertTitle>已导入</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center gap-2">
                该资料已关联到
                <Link href={`/admin/titles/${dup.linked.id}`} className="underline">
                  《{dup.linked.name}》
                </Link>
                <StatusBadge status={dup.linked.status} />
                ，不会重复创建。可在作品页“从元数据更新”。
              </AlertDescription>
            </Alert>
          ) : (
            <p className="text-muted-foreground">
              没有作品关联此资料（按类型 + {provider.id === "tmdb" ? "TMDB ID" : "资料 ID"} 判断）。
            </p>
          )}
          {dup.likely.length > 0 && (
            <div className="space-y-2">
              <p>可能是同一作品：</p>
              {dup.likely.map((t) => (
                <div key={t.id} className="flex flex-wrap items-center gap-2">
                  <Link href={`/admin/titles/${t.id}`} className="underline">
                    {t.name}
                  </Link>
                  <span className="text-muted-foreground">
                    {t.originalName ?? ""} {t.year ?? ""}
                  </span>
                  <StatusBadge status={t.status} />
                  {t.metadataProvider && <Badge variant="outline">已关联 {t.metadataProvider}</Badge>}
                  <Link href={`?titleId=${t.id}`} className="text-xs underline">
                    对比并关联
                  </Link>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {!dup.linked && !target && (
        <Card>
          <CardHeader>
            <CardTitle>导入为新作品</CardTitle>
          </CardHeader>
          <CardContent>
            <ActionForm action={importMetadata.bind(null, provider.id, refKey(ref))} className="space-y-3">
              {ref.kind === "tv" && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="seasons" defaultChecked className="size-4 accent-primary" />
                  同时导入季与剧集
                </label>
              )}
              {provider.providesImages && (
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="images" className="mt-0.5 size-4 accent-primary" />
                  <span>
                    使用该提供方的海报与背景图
                    <span className="block text-xs text-muted-foreground">
                      仅在已确认图片可用于本站（含商业用途）时勾选；未勾选时前台使用站内生成的封面。
                    </span>
                  </span>
                </label>
              )}
              <p className="text-xs text-muted-foreground">新作品为草稿，关联可播放文件并审核后再发布。</p>
              <SubmitButton>导入资料</SubmitButton>
            </ActionForm>
          </CardContent>
        </Card>
      )}

      {target && target.type !== type && (
        <Alert variant="destructive">
          <AlertTitle>类型不一致</AlertTitle>
          <AlertDescription>《{target.name}》与该资料的类型（电影 / 剧集）不同，不能关联。</AlertDescription>
        </Alert>
      )}

      {target && target.type === type && (
        <Card>
          <CardHeader>
            <CardTitle>
              关联到《
              <Link href={`/admin/titles/${target.id}`} className="underline">
                {target.name}
              </Link>
              》
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ActionForm action={linkMetadata.bind(null, provider.id, refKey(ref))} className="space-y-4">
              <input type="hidden" name="titleId" value={target.id} />
              <p className="text-sm text-muted-foreground">
                勾选的字段使用元数据的值；未勾选且与现有内容不同的字段会被锁定为“手动覆盖”，以后同步时保持现有内容。
              </p>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">应用</TableHead>
                    <TableHead>字段</TableHead>
                    <TableHead>当前内容</TableHead>
                    <TableHead>元数据</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {TITLE_FIELDS.filter((f) => !isEmptyValue(source[f])).map((f) => {
                    const current = (target as Record<string, unknown>)[f];
                    const same = sameValue(current, source[f]);
                    const image = IMAGE_FIELDS.includes(f);
                    return (
                      <TableRow key={f}>
                        <TableCell>
                          {same ? (
                            <span className="text-xs text-muted-foreground">相同</span>
                          ) : (
                            <input
                              type="checkbox"
                              name="apply"
                              value={f}
                              defaultChecked={isEmptyValue(current) && !image}
                              aria-label={`应用${FIELD_LABELS[f]}`}
                              className="size-4 accent-primary"
                            />
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{FIELD_LABELS[f]}</TableCell>
                        <TableCell className="max-w-xs text-xs break-words text-muted-foreground">
                          {show(current)}
                        </TableCell>
                        <TableCell className="max-w-xs text-xs break-words">{show(source[f])}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {provider.providesImages && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="images" className="size-4 accent-primary" />
                  允许使用该提供方的图片（已确认图片授权）
                </label>
              )}
              {ref.kind === "tv" && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="seasons" defaultChecked className="size-4 accent-primary" />
                  同步季与剧集（只新增与更新，不删除）
                </label>
              )}
              <div className="flex gap-2">
                <SubmitButton>关联并应用所选字段</SubmitButton>
                <Button asChild variant="outline">
                  <Link href="?">取消</Link>
                </Button>
              </div>
            </ActionForm>
          </CardContent>
        </Card>
      )}

      {!target && (
        <Card>
          <CardHeader>
            <CardTitle>关联现有作品</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <form method="get" className="flex flex-wrap gap-2">
              <Input name="linkQ" defaultValue={linkQ} placeholder="按名称查找现有作品" className="w-64" />
              <Button type="submit" variant="secondary">
                查找
              </Button>
            </form>
            {linkQ && linkResults.length === 0 && <p className="text-sm text-muted-foreground">没有同类型的作品。</p>}
            {linkResults.map((t) => (
              <div key={t.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span>
                  {t.name} {t.year ? `(${t.year})` : ""}
                </span>
                <StatusBadge status={t.status} />
                {t.metadataProvider && <Badge variant="outline">已关联 {t.metadataProvider}</Badge>}
                <Link href={`?titleId=${t.id}`} className="text-xs underline">
                  对比并关联
                </Link>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
