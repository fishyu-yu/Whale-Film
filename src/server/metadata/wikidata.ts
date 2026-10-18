import { asArray, asRecord, getJson, num, str, yearOf, type FetchLike } from "./http";
import {
  MetadataError,
  type MetadataKind,
  type MetadataProvider,
  type MetadataRef,
  type MetadataTitle,
  type SearchResult,
} from "./types";

// Wikidata + Wikipedia: free, no key, data is CC0 (Wikipedia summaries are
// CC BY-SA). Covers films and TV series with Chinese labels and descriptions;
// has no season / episode data. Used as a backup for movies and series.

const API = "https://www.wikidata.org/w/api.php";
const LANGS = ["zh-cn", "zh", "zh-hans", "zh-hant", "en"];
const LANG = "zh-CN";
const MIN_GAP_MS = 700;

const MOVIE_CLASSES = new Set(["Q11424", "Q24862", "Q506240", "Q202866", "Q93204", "Q226730", "Q20650540"]);
const SERIES_CLASSES = new Set(["Q5398426", "Q1259759", "Q581714", "Q117467246", "Q63952888"]);

export type WikidataConfig = { enabled: boolean; fetch?: FetchLike; sleep?: (ms: number) => Promise<void> };

type Claims = Record<string, { mainsnak?: { datavalue?: { value?: unknown } } }[]>;
type Entity = {
  id: string;
  labels?: Record<string, { value?: string }>;
  descriptions?: Record<string, { value?: string }>;
  claims?: Claims;
  sitelinks?: Record<string, { title?: string }>;
};

const pickText = (m: Entity["labels"]): string | null => {
  for (const l of LANGS) {
    const v = str(m?.[l]?.value);
    if (v) return v;
  }
  return null;
};

const claimValues = (e: Entity, prop: string): unknown[] =>
  (e.claims?.[prop] ?? []).map((c) => c.mainsnak?.datavalue?.value).filter((v) => v != null);
const claimStr = (e: Entity, prop: string) => str(claimValues(e, prop)[0]);
const claimIds = (e: Entity, prop: string) =>
  claimValues(e, prop)
    .map((v) => str(asRecord(v).id))
    .filter((v): v is string => !!v);

function kindOf(e: Entity): MetadataKind | null {
  const classes = claimIds(e, "P31");
  if (classes.some((c) => SERIES_CLASSES.has(c))) return "tv";
  if (classes.some((c) => MOVIE_CLASSES.has(c))) return "movie";
  return null;
}

const commons = (file: string | null, width: number) =>
  file ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=${width}` : null;

// Publication date, else the start time of a series.
const dateOf = (e: Entity) => {
  const t = str(asRecord(claimValues(e, "P577")[0] ?? claimValues(e, "P580")[0]).time);
  return t ? t.replace(/^\+/, "").slice(0, 10) : null;
};

export function createWikidataProvider(config: WikidataConfig): MetadataProvider {
  // Wikidata answers 429 to bursts: serialise requests with a minimum gap.
  const sleep = config.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let gate: Promise<unknown> = Promise.resolve();
  let lastAt = 0;
  const throttled = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = gate.then(async () => {
      const wait = lastAt + MIN_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastAt = Date.now();
      return fn();
    });
    gate = run.catch(() => {});
    return run;
  };
  const api = (params: Record<string, string>) =>
    throttled(() =>
      getJson(config.fetch, `${API}?${new URLSearchParams({ format: "json", origin: "*", ...params })}`, {
        sleep: config.sleep,
      }),
    );

  async function entities(ids: string[], props: string): Promise<Entity[]> {
    if (ids.length === 0) return [];
    const body = asRecord(
      await api({ action: "wbgetentities", ids: ids.join("|"), props, languages: LANGS.join("|") }),
    );
    return Object.values(asRecord(body.entities)).map((e) => asRecord(e) as unknown as Entity);
  }

  async function labelsOf(ids: string[]): Promise<string[]> {
    const unique = [...new Set(ids)].slice(0, 40);
    const map = new Map((await entities(unique, "labels")).map((e) => [e.id, pickText(e.labels)]));
    return ids.map((id) => map.get(id)).filter((v): v is string => !!v);
  }

  async function searchIds(query: string, language: string): Promise<string[]> {
    const body = asRecord(
      await api({ action: "wbsearchentities", search: query, language, uselang: language, type: "item", limit: "20" }),
    );
    return asArray(body.search)
      .map((r) => str(asRecord(r).id))
      .filter((v): v is string => !!v);
  }

  const toResult = (e: Entity, kind: MetadataKind): SearchResult => ({
    ref: { kind, id: e.id },
    name: pickText(e.labels) ?? e.id,
    originalName: str(asRecord(claimValues(e, "P1476")[0]).text),
    year: yearOf(dateOf(e)),
    overview: pickText(e.descriptions),
    posterUrl: commons(claimStr(e, "P3383") ?? claimStr(e, "P18"), 342),
    rating: null,
    voteCount: null,
    genres: [],
  });

  async function summary(e: Entity): Promise<string | null> {
    for (const [site, host] of [
      ["zhwiki", "zh.wikipedia.org"],
      ["enwiki", "en.wikipedia.org"],
    ] as const) {
      const title = e.sitelinks?.[site]?.title;
      if (!title) continue;
      try {
        const body = asRecord(
          await getJson(config.fetch, `https://${host}/api/rest_v1/page/summary/${encodeURIComponent(title)}`, {
            sleep: config.sleep,
          }),
        );
        const extract = str(body.extract);
        if (extract) return extract;
      } catch {
        // Summary is optional; fall back to the Wikidata description.
      }
    }
    return null;
  }

  return {
    id: "wikidata",
    displayName: "Wikidata / 维基百科（备用）",
    providesImages: true,
    attribution: {
      name: "Wikidata / Wikipedia",
      url: "https://www.wikidata.org/",
      notice: "部分资料来自 Wikidata（CC0）与维基百科（CC BY-SA）。",
    },
    status: () =>
      config.enabled
        ? { state: "READY", message: "免费，无需密钥，电影与剧集，有中文标签；没有季集信息。" }
        : { state: "NOT_CONFIGURED", message: "已在设置中停用。" },

    async search(q) {
      const empty = { results: [], page: 1, totalPages: 0, totalResults: 0 };
      let ids: string[];
      if (q.id) ids = [q.id];
      else {
        const query = q.query?.trim();
        if (!query) return empty;
        const [zh, en] = await Promise.all([searchIds(query, "zh"), searchIds(query, "en").catch(() => [])]);
        ids = [...new Set([...zh, ...en])].slice(0, 30);
      }
      const found = await entities(ids, "claims|labels|descriptions");
      let results: SearchResult[] = [];
      for (const id of ids) {
        const e = found.find((x) => x.id === id);
        const kind = e ? kindOf(e) : null;
        if (!e || !kind) continue;
        if (q.kind && q.kind !== "all" && q.kind !== kind) continue;
        results.push(toResult(e, kind));
      }
      if (q.year) results = results.filter((r) => r.year === q.year);
      return { results, page: 1, totalPages: 1, totalResults: results.length };
    },

    async getTitle(ref: MetadataRef): Promise<MetadataTitle> {
      const [e] = await entities([ref.id], "claims|labels|descriptions|sitelinks");
      if (!e || !kindOf(e)) throw new MetadataError(`Wikidata item ${ref.id} is not a film or series`, "NOT_FOUND");
      const [directors, genres, countries, languages, cast, extract] = await Promise.all([
        labelsOf(claimIds(e, "P57")),
        labelsOf(claimIds(e, "P136")),
        labelsOf(claimIds(e, "P495")),
        labelsOf(claimIds(e, "P364")),
        labelsOf(claimIds(e, "P161").slice(0, 12)),
        summary(e),
      ]);
      const duration = asRecord(claimValues(e, "P2047")[0]);
      const amount = num(str(duration.amount)?.replace("+", ""));
      const unit = str(duration.unit) ?? "";
      const runtimeMin = amount == null ? null : unit.endsWith("Q11574") ? Math.round(amount / 60) : Math.round(amount);
      const label = pickText(e.labels);
      const description = pickText(e.descriptions);
      const imdb = claimStr(e, "P345");
      const tmdb = claimStr(e, "P4947") ?? claimStr(e, "P4983");
      const poster = commons(claimStr(e, "P3383") ?? claimStr(e, "P18"), 500);
      const date = dateOf(e);
      return {
        provider: "wikidata",
        ref,
        requestedLanguage: LANG,
        name: { value: label, language: label ? LANG : null },
        originalName: str(asRecord(claimValues(e, "P1476")[0]).text) ?? label,
        overview: { value: extract ?? description, language: extract || description ? LANG : null },
        originalOverview: null,
        year: yearOf(date),
        releaseDate: date,
        genres,
        countries,
        originalLanguage: languages[0] ?? null,
        originalLanguageCode: null,
        runtimeMin,
        rating: null,
        voteCount: null,
        director: directors.length ? directors.join(" / ") : null,
        cast: cast.map((name) => ({ name, character: null, profileUrl: null })),
        posterUrl: poster,
        backdropUrl: null,
        externalIds: { wikidata: e.id, ...(imdb ? { imdb } : {}), ...(tmdb ? { tmdb } : {}) },
        sourceName: "Wikidata",
        sourceUrl: `https://www.wikidata.org/wiki/${e.id}`,
        seasons: [],
      };
    },

    async getSeason(ref, number) {
      throw new MetadataError(`Wikidata has no season data (${ref.id} S${number})`, "NOT_FOUND");
    },
  };
}
