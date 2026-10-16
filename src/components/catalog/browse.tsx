import Form from "next/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { listGenres, listTitles, type Browse } from "@/server/catalog";
import { TitleCard } from "./title-card";
import { TitleGrid } from "./title-rail";

type Search = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;

const selectClass =
  "h-9 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring [&>option]:bg-popover";

export async function BrowseView({
  heading,
  action,
  base,
  searchParams,
  showQuery = false,
}: {
  heading: string;
  action: string;
  base: Browse;
  searchParams: Promise<Search>;
  showQuery?: boolean;
}) {
  const sp = await searchParams;
  const q = one(sp.q)?.trim().slice(0, 100);
  const genre = one(sp.genre);
  const year = Number(one(sp.year)) || undefined;
  const sort = (["new", "year", "name"] as const).find((s) => s === one(sp.sort)) ?? "new";
  const [titles, genres] = await Promise.all([listTitles({ ...base, q, genre, year, sort }), listGenres()]);

  return (
    <div className="mx-auto max-w-screen-2xl space-y-6 px-4 py-8 md:px-8">
      <h1 className="text-2xl font-bold tracking-tight md:text-3xl">{heading}</h1>
      <Form action={action} className="flex flex-wrap items-center gap-2">
        {(showQuery || q) && (
          <Input
            name="q"
            defaultValue={q}
            placeholder="搜索片名或简介"
            className="w-full sm:w-72"
            autoFocus={showQuery}
          />
        )}
        <select name="genre" defaultValue={genre ?? ""} className={selectClass} aria-label="类型">
          <option value="">全部类型</option>
          {genres.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>
        <Input
          name="year"
          type="number"
          min={1880}
          max={2200}
          defaultValue={year}
          placeholder="年份"
          className="w-24"
        />
        <select name="sort" defaultValue={sort} className={selectClass} aria-label="排序">
          <option value="new">最新上线</option>
          <option value="year">年份</option>
          <option value="name">名称</option>
        </select>
        <Button type="submit" variant="secondary">
          筛选
        </Button>
      </Form>
      {titles.length === 0 ? (
        <p className="py-16 text-center text-muted-foreground">{q ? `没有找到与“${q}”相关的作品。` : "暂无作品。"}</p>
      ) : (
        <TitleGrid>
          {titles.map((t) => (
            <TitleCard key={t.id} title={t} />
          ))}
        </TitleGrid>
      )}
    </div>
  );
}
