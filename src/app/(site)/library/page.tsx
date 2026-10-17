import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { CustomYear, FilterPanel } from "@/components/whale/filter-panel";
import { MovieCard } from "@/components/whale/movie-card";
import { ScrollRow } from "@/components/whale/scroll-row";
import { SortTabs } from "@/components/whale/sort-tabs";
import { countPublished, getFacets, getWatchedIds, listTitles } from "@/server/catalog";
import {
  CHANNEL_NAMES,
  filtersToQuery,
  parseFilters,
  YEAR_PRESETS,
  type CatalogFilters,
  type Channel,
} from "@/server/catalog-filters";
import { LIBRARY_NAMES, LIBRARY_VIEWS } from "@/server/cloud/catalog-resolver";
import { getUser } from "@/server/session";

export const metadata: Metadata = { title: "片库" };

const SORT_TABS = [
  { key: "curated", label: "精选" },
  { key: "newest", label: "按最新" },
  { key: "title", label: "按片名" },
] as const;

function Chip({
  f,
  patch,
  selected,
  label,
}: {
  f: CatalogFilters;
  patch: Partial<CatalogFilters>;
  selected: boolean;
  label: string;
}) {
  return (
    <Link
      className={`filter-chip${selected ? " selected" : ""}`}
      href={`/library${filtersToQuery(f, patch)}`}
      aria-current={selected ? "true" : undefined}
      scroll={false}
      prefetch={false}
      replace
    >
      {label}
    </Link>
  );
}

export default async function LibraryPage({ searchParams }: PageProps<"/library">) {
  const f = parseFilters(await searchParams);
  const user = await getUser();
  // "我的影视库" needs a signed-in viewer; anonymous visitors only get the shared views.
  if (!user && f.lib === "mine") f.lib = "all";
  const [titles, total, facets] = await Promise.all([
    listTitles(f, user?.id),
    countPublished(user?.id),
    getFacets(user?.id),
  ]);
  const searching = !!f.q;
  const filtered = titles.length !== total;

  return (
    <section className="library" id="library" aria-labelledby="library-title">
      <div className="section-heading">
        <div>
          <div className="overline" id="section-kicker">
            {searching ? "SEARCH THE COLLECTION" : "A WORLD OF CINEMA"}
          </div>
          <h2 id="library-title">
            {searching ? "搜索结果" : "找到你的那一部"}
            <span className="heading-dot">.</span>
          </h2>
          <p id="section-description">
            {searching
              ? `与“${f.q}”有关的电影、电视剧与动漫。`
              : "电影、动漫、电视剧，从一张海报开始，走进另一个世界。"}
          </p>
        </div>
        <span className="collection-note" id="collection-note">
          精挑细选，每一部都值得
        </span>
      </div>

      <FilterPanel>
        <div className="filter-row">
          <span className="filter-label">片库</span>
          <ScrollRow id="library-options" className="filter-options" role="group" aria-label="按片库来源筛选">
            {(user ? LIBRARY_VIEWS : LIBRARY_VIEWS.filter((v) => v !== "mine")).map((v) => (
              <Chip key={v} f={f} patch={{ lib: v }} selected={(f.lib ?? "all") === v} label={LIBRARY_NAMES[v]} />
            ))}
          </ScrollRow>
        </div>
        <div className="filter-row">
          <span className="filter-label">频道</span>
          <ScrollRow id="channel-options" className="filter-options" role="group" aria-label="按频道筛选">
            <Chip f={f} patch={{ channel: undefined }} selected={!f.channel} label="全部" />
            {(Object.keys(CHANNEL_NAMES) as Channel[]).map((c) => (
              <Chip key={c} f={f} patch={{ channel: c }} selected={f.channel === c} label={CHANNEL_NAMES[c]} />
            ))}
          </ScrollRow>
        </div>
        <div className="filter-row">
          <span className="filter-label">国家</span>
          <ScrollRow id="region-options" className="filter-options" role="group" aria-label="按国家筛选">
            <Chip f={f} patch={{ region: undefined }} selected={!f.region} label="全部" />
            {facets.regions.map((r) => (
              <Chip key={r} f={f} patch={{ region: r }} selected={f.region === r} label={r} />
            ))}
          </ScrollRow>
        </div>
        <div className="filter-row genre-row">
          <span className="filter-label">类型</span>
          <ScrollRow id="genre-options" className="filter-options" role="group" aria-label="按类型筛选">
            <Chip f={f} patch={{ genre: undefined }} selected={!f.genre} label="全部" />
            {facets.genres.map((g) => (
              <Chip key={g} f={f} patch={{ genre: g }} selected={f.genre === g} label={g} />
            ))}
          </ScrollRow>
        </div>
        <div className="filter-row">
          <span className="filter-label">年份</span>
          <ScrollRow id="year-options" className="filter-options" role="group" aria-label="按年份筛选">
            <span id="year-presets">
              <Chip f={f} patch={{ yearBefore: undefined }} selected={!f.yearBefore} label="全部" />
              {YEAR_PRESETS.map((y) => (
                <Chip key={y} f={f} patch={{ yearBefore: Number(y) }} selected={f.yearBefore === Number(y)} label={y} />
              ))}
            </span>
            <Suspense>
              <CustomYear value={f.yearBefore} />
            </Suspense>
          </ScrollRow>
        </div>
        <div className="filter-row">
          <span className="filter-label">语言</span>
          <ScrollRow id="language-options" className="filter-options" role="group" aria-label="按原始语言筛选">
            <Chip f={f} patch={{ language: undefined }} selected={!f.language} label="全部" />
            {facets.languages.map((l) => (
              <Chip key={l} f={f} patch={{ language: l }} selected={f.language === l} label={l} />
            ))}
          </ScrollRow>
        </div>
      </FilterPanel>

      <div className="results-bar">
        <SortTabs
          tabs={SORT_TABS.map((s) => ({
            label: s.label,
            href: `/library${filtersToQuery(f, { sort: s.key })}`,
            active: (f.sort ?? "curated") === s.key,
          }))}
        />
        <p id="results-count" aria-live="polite">
          共 <strong>{titles.length}</strong> 部作品{filtered && <span> / 片库 {total} 部</span>}
        </p>
        <Link className="text-button" id="reset-filters" href="/library" scroll={false} prefetch={false}>
          重置筛选 ↺
        </Link>
      </div>

      {titles.length > 0 ? (
        <Suspense fallback={<Grid titles={titles} />}>
          <WatchedGrid titles={titles} />
        </Suspense>
      ) : (
        <div className="empty-state" id="empty-state">
          <span className="material-icons-round" aria-hidden="true">
            search_off
          </span>
          <h3>暂时没有找到匹配的作品</h3>
          <p>试试更短的关键词，或放宽频道、国家、类型、年份和语言条件。每项都可以选择“全部”。</p>
          <Link className="btn btn-info" href="/library">
            重置搜索与筛选 ↺
          </Link>
        </div>
      )}
    </section>
  );
}

type Titles = Awaited<ReturnType<typeof listTitles>>;

function Grid({ titles, watched }: { titles: Titles; watched?: Set<string> }) {
  return (
    <div className="movie-grid" id="movie-grid">
      {titles.map((t, i) => (
        <MovieCard key={t.id} title={t} index={i} watched={watched?.has(t.id)} />
      ))}
    </div>
  );
}

async function WatchedGrid({ titles }: { titles: Titles }) {
  const user = await getUser();
  return <Grid titles={titles} watched={user ? await getWatchedIds(user.id) : undefined} />;
}
