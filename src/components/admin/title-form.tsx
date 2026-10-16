import type { Title } from "@/generated/prisma/client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SubmitButton } from "./submit-button";

const selectClass = "h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm [&>option]:bg-popover";

function Field({
  label,
  htmlFor,
  children,
  hint,
}: {
  label: string;
  htmlFor: string;
  children: React.ReactNode;
  hint?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Fields only; wrap in <ActionForm action={...}>. */
export function TitleFields({ title }: { title?: Title }) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Field label="名称 *" htmlFor="name">
        <Input id="name" name="name" required defaultValue={title?.name} />
      </Field>
      <Field label="原名" htmlFor="originalName">
        <Input id="originalName" name="originalName" defaultValue={title?.originalName ?? ""} />
      </Field>
      <Field label="类型" htmlFor="type">
        <select id="type" name="type" defaultValue={title?.type ?? "MOVIE"} className={selectClass} disabled={!!title}>
          <option value="MOVIE">电影</option>
          <option value="SERIES">剧集</option>
        </select>
        {title && <input type="hidden" name="type" value={title.type} />}
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="年份" htmlFor="year">
          <Input id="year" name="year" type="number" min={1880} max={2200} defaultValue={title?.year ?? ""} />
        </Field>
        <Field label="时长（分钟）" htmlFor="runtimeMin">
          <Input
            id="runtimeMin"
            name="runtimeMin"
            type="number"
            min={1}
            max={1000}
            defaultValue={title?.runtimeMin ?? ""}
          />
        </Field>
      </div>
      <Field label="类型标签" htmlFor="genres" hint="用逗号分隔，例如：动画, 奇幻">
        <Input id="genres" name="genres" defaultValue={title?.genres.join(", ")} />
      </Field>
      <div className="flex items-center gap-2 pt-6">
        <input
          id="isAnime"
          name="isAnime"
          type="checkbox"
          defaultChecked={title?.isAnime}
          className="size-4 accent-primary"
        />
        <Label htmlFor="isAnime">归入“动漫”分类</Label>
      </div>
      <div className="md:col-span-2">
        <Field label="简介" htmlFor="overview">
          <Textarea id="overview" name="overview" rows={4} defaultValue={title?.overview ?? ""} />
        </Field>
      </div>
      <Field label="海报 URL" htmlFor="posterUrl" hint="仅使用已获授权的图片；留空则显示生成的封面。">
        <Input id="posterUrl" name="posterUrl" type="url" defaultValue={title?.posterUrl ?? ""} />
      </Field>
      <Field label="背景图 URL" htmlFor="backdropUrl">
        <Input id="backdropUrl" name="backdropUrl" type="url" defaultValue={title?.backdropUrl ?? ""} />
      </Field>
      <div className="md:col-span-2">
        <Field label="版权与来源说明" htmlFor="credit" hint="例如作者、许可证及来源链接，会显示在详情页。">
          <Input id="credit" name="credit" defaultValue={title?.credit ?? ""} />
        </Field>
      </div>
      <div className="md:col-span-2">
        <SubmitButton>{title ? "保存" : "创建"}</SubmitButton>
      </div>
    </div>
  );
}
