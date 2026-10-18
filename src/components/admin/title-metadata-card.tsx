import Link from "next/link";
import { differenceInDays, format, formatDistanceToNow } from "date-fns";
import { zhCN } from "date-fns/locale";
import type { Title } from "@/generated/prisma/client";
import {
  releaseTitleOverride,
  setTitleProviderImages,
  syncTitleMetadata,
  unlinkMetadata,
  updateRights,
} from "@/app/(console)/admin/actions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FIELD_LABELS, type MetadataSnapshot, type TitleField } from "@/server/metadata/merge";
import { metadataProviders } from "@/server/metadata/providers";
import { isUsable, parseRef } from "@/server/metadata/types";
import { ActionForm } from "./action-form";
import { StatusBadge } from "./status-badge";
import { SubmitButton } from "./submit-button";

const selectClass = "h-9 rounded-md border border-input bg-transparent px-3 text-sm [&>option]:bg-popover";
// TMDB's API terms limit caching of its data to six months.
const STALE_DAYS = 180;

export async function TitleMetadataCard({ title }: { title: Title }) {
  const providers = await metadataProviders();
  const provider = providers.find((p) => p.id === title.metadataProvider);
  const ref = title.metadataRef ? parseRef(title.metadataRef) : null;
  const snapshot = title.metadataSnapshot as Partial<MetadataSnapshot> | null;
  const kind = title.type === "MOVIE" ? "movie" : "tv";
  const search = (p: string) =>
    `/admin/metadata?provider=${p}&q=${encodeURIComponent(title.originalName || title.name)}&kind=${kind}${title.year ? `&year=${title.year}` : ""}&titleId=${title.id}`;

  if (!provider || !ref) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>元数据</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            该作品未关联元数据提供方（当前来源：{title.metadataSource}
            ）。关联后可从提供方更新资料，手动修改的字段会被保护。
          </p>
          <div className="flex flex-wrap gap-2">
            {providers.map((p) => (
              <Button key={p.id} asChild variant="outline" size="sm" disabled={!isUsable(p.status())}>
                <Link href={search(p.id)}>搜索 {p.displayName}</Link>
              </Button>
            ))}
          </div>
        </CardContent>
      </Card>
    );
  }

  const status = provider.status();
  const stale = title.metadataSyncedAt && differenceInDays(new Date(), title.metadataSyncedAt) > STALE_DAYS;
  const languages = snapshot?._languages ?? {};
  const fallback = Object.entries(languages).filter(([, l]) => l && l !== title.metadataLanguage);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          元数据
          <Badge variant="outline">{provider.displayName}</Badge>
          <StatusBadge status={status.state} />
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-muted-foreground">
          <span>
            {title.metadataProvider === "tmdb" ? "TMDB" : "资料"}：
            <Link href={`/admin/metadata/${provider.id}/${ref.kind}/${ref.id}`} className="underline">
              {ref.kind}:{ref.id}
            </Link>
          </span>
          <span>语言：{title.metadataLanguage ?? "—"}</span>
          <span>
            最近同步：
            {title.metadataSyncedAt
              ? `${format(title.metadataSyncedAt, "yyyy-MM-dd HH:mm")}（${formatDistanceToNow(title.metadataSyncedAt, { addSuffix: true, locale: zhCN })}）`
              : "从未"}
          </span>
          <span>使用提供方图片：{snapshot?._images ? "是" : "否"}</span>
        </div>
        {fallback.length > 0 && (
          <p className="text-xs text-muted-foreground">
            回退语言：
            {fallback.map(([f, l]) => `${FIELD_LABELS[f as TitleField] ?? f} 来自 ${l}`).join("，")}
          </p>
        )}
        {title.metadataSyncError && (
          <Alert variant="destructive">
            <AlertDescription>上次同步失败：{title.metadataSyncError}</AlertDescription>
          </Alert>
        )}
        {stale && (
          <Alert>
            <AlertDescription>资料已超过 6 个月未更新。TMDB 条款要求缓存不超过 6 个月，请更新或移除。</AlertDescription>
          </Alert>
        )}

        <div className="flex flex-wrap gap-2">
          <ActionForm action={syncTitleMetadata.bind(null, title.id)}>
            <SubmitButton size="sm" disabled={!isUsable(status)} title={isUsable(status) ? undefined : status.message}>
              从元数据更新
            </SubmitButton>
          </ActionForm>
          {provider.providesImages && (
            <form action={setTitleProviderImages.bind(null, title.id, !snapshot?._images)}>
              <SubmitButton
                size="sm"
                variant="outline"
                confirm={snapshot?._images ? undefined : "确认已获得在本站（含商业用途）使用这些图片的授权？"}
              >
                {snapshot?._images ? "停用提供方图片" : "启用提供方图片"}
              </SubmitButton>
            </form>
          )}
          <form action={unlinkMetadata.bind(null, title.id)}>
            <SubmitButton size="sm" variant="ghost" confirm="取消关联后保留现有资料与文件关联，不再从提供方更新。">
              取消关联
            </SubmitButton>
          </form>
        </div>

        <div className="space-y-2">
          <h4 className="font-medium">手动覆盖的字段</h4>
          {title.metadataOverrides.length === 0 && (
            <p className="text-xs text-muted-foreground">无。在上方表单修改字段后会自动加入，以后同步时保持不变。</p>
          )}
          <div className="flex flex-wrap gap-2">
            {title.metadataOverrides.map((f) => (
              <form key={f} action={releaseTitleOverride.bind(null, title.id, f)} className="flex items-center gap-1">
                <Badge variant="secondary">{FIELD_LABELS[f as TitleField] ?? f}</Badge>
                <SubmitButton size="sm" variant="ghost" confirm="恢复为元数据的值，并在以后同步时自动更新？">
                  恢复同步
                </SubmitButton>
              </form>
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export function TitleRightsCard({ title }: { title: Title }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          播放权利 <StatusBadge status={title.rightsStatus} />
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ActionForm action={updateRights.bind(null, title.id)} className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="rightsStatus">状态</Label>
            <select id="rightsStatus" name="rightsStatus" defaultValue={title.rightsStatus} className={selectClass}>
              <option value="UNSPECIFIED">未声明</option>
              <option value="CLEARED">已确认播放授权</option>
              <option value="RESTRICTED">受限（禁止播放）</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rightsExpiresAt">授权截止日期</Label>
            <Input
              id="rightsExpiresAt"
              name="rightsExpiresAt"
              type="date"
              defaultValue={title.rightsExpiresAt ? format(title.rightsExpiresAt, "yyyy-MM-dd") : ""}
              className="w-44"
            />
          </div>
          <SubmitButton variant="secondary">保存</SubmitButton>
          <p className="basis-full text-xs text-muted-foreground">
            影视作品的播放版权独立于元数据许可与网盘接入许可。“受限”或过期后，播放接口返回 CONTENT_RIGHTS_RESTRICTED。
          </p>
        </ActionForm>
      </CardContent>
    </Card>
  );
}
