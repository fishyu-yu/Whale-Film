import type { MetadataEpisode, MetadataSeason, MetadataTitle } from "./types";

// Field-level override policy.
//
//   source value   – Title.metadataSnapshot (last values fetched from the provider)
//   override       – Title.metadataOverrides (fields an administrator edited)
//   display value  – the Title columns the site reads
//
// A sync writes a source value into a display column only when the field is
// not overridden and the source value is not empty, so a sync can never blank
// out existing data or undo an administrator's edit.

export const TITLE_FIELDS = [
  "name",
  "originalName",
  "overview",
  "year",
  "genres",
  "countries",
  "language",
  "director",
  "runtimeMin",
  "rating",
  "ratingSource",
  "voteCount",
  "posterUrl",
  "backdropUrl",
  "cast",
  "externalIds",
  "sourceName",
  "sourceUrl",
] as const;
export type TitleField = (typeof TITLE_FIELDS)[number];

export const IMAGE_FIELDS: TitleField[] = ["posterUrl", "backdropUrl"];

export const FIELD_LABELS: Record<TitleField, string> = {
  name: "名称",
  originalName: "原名",
  overview: "简介",
  year: "年份",
  genres: "类型",
  countries: "国家 / 地区",
  language: "原始语言",
  director: "导演 / 主创",
  runtimeMin: "时长",
  rating: "评分",
  ratingSource: "评分来源",
  voteCount: "投票数",
  posterUrl: "海报",
  backdropUrl: "背景图",
  cast: "演员",
  externalIds: "外部 ID",
  sourceName: "资料来源",
  sourceUrl: "资料来源链接",
};

export type FieldValues = Partial<Record<TitleField, unknown>>;

/** Snapshot stored in Title.metadataSnapshot. `_images` records the admin's artwork choice. */
export type MetadataSnapshot = FieldValues & {
  _provider: string;
  _ref: string;
  _language: string;
  _fetchedAt: string;
  _images: boolean;
  /** Language each localized field came from, e.g. { name: "zh-CN", overview: "en-US" }. */
  _languages: Record<string, string | null>;
};

export function isEmptyValue(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === "string") return v.trim() === "";
  if (v instanceof Date) return Number.isNaN(v.getTime());
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v as object).length === 0;
  return false;
}

function normalize(v: unknown): unknown {
  if (typeof v === "string") return v.trim();
  if (v instanceof Date) return v.toISOString();
  return v ?? null;
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (isEmptyValue(a) && isEmptyValue(b)) return true;
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

/** Source values for every title field, from a provider record. */
export function sourceValues(meta: MetadataTitle): FieldValues {
  return {
    name: meta.name.value,
    originalName: meta.originalName,
    overview: meta.overview.value,
    year: meta.year,
    genres: meta.genres,
    countries: meta.countries,
    language: meta.originalLanguage,
    director: meta.director,
    runtimeMin: meta.runtimeMin,
    rating: meta.rating,
    ratingSource: meta.rating != null ? meta.sourceName : null,
    voteCount: meta.voteCount,
    posterUrl: meta.posterUrl,
    backdropUrl: meta.backdropUrl,
    cast: meta.cast.length ? meta.cast : null,
    externalIds: Object.keys(meta.externalIds).length ? meta.externalIds : null,
    sourceName: meta.sourceName,
    sourceUrl: meta.sourceUrl,
  };
}

export function buildSnapshot(meta: MetadataTitle, images: boolean, now = new Date()): MetadataSnapshot {
  return {
    ...sourceValues(meta),
    _provider: meta.provider,
    _ref: `${meta.ref.kind}:${meta.ref.id}`,
    _language: meta.requestedLanguage,
    _fetchedAt: now.toISOString(),
    _images: images,
    _languages: { name: meta.name.language, overview: meta.overview.language },
  };
}

export type MergeResult = { data: FieldValues; changed: TitleField[]; skippedOverrides: TitleField[] };

/**
 * Computes the display-column updates for a sync.
 * - overridden fields are left alone;
 * - empty source values never replace anything;
 * - artwork is only applied when the administrator allowed provider images.
 */
export function mergeTitle(
  current: FieldValues,
  source: FieldValues,
  overrides: readonly string[],
  opts: { images: boolean },
): MergeResult {
  const data: FieldValues = {};
  const changed: TitleField[] = [];
  const skippedOverrides: TitleField[] = [];
  for (const f of TITLE_FIELDS) {
    if (!opts.images && IMAGE_FIELDS.includes(f)) continue;
    const src = source[f];
    if (isEmptyValue(src)) continue;
    if (overrides.includes(f)) {
      if (!sameValue(current[f], src)) skippedOverrides.push(f);
      continue;
    }
    if (sameValue(current[f], src)) continue;
    data[f] = src;
    changed.push(f);
  }
  return { data, changed, skippedOverrides };
}

/**
 * Fields an administrator changed in a form submit. For metadata-linked titles
 * these become overrides so the next sync keeps the edit.
 */
export function editedFields(before: FieldValues, after: FieldValues): TitleField[] {
  return TITLE_FIELDS.filter((f) => f in after && !sameValue(before[f], after[f]));
}

export function addOverrides(existing: readonly string[], fields: readonly string[]): string[] {
  return [...new Set([...existing, ...fields])].sort();
}

// ---------------------------------------------------------------- seasons / episodes

export const EPISODE_FIELDS = ["name", "overview", "airDate", "runtimeMin", "stillUrl"] as const;
export const SEASON_FIELDS = ["name", "overview", "airDate", "posterUrl"] as const;

type Row = Record<string, unknown>;

function mergeRow(current: Row, source: Row, fields: readonly string[], overrides: readonly string[]) {
  const data: Row = {};
  for (const f of fields) {
    const src = source[f];
    if (isEmptyValue(src) || overrides.includes(f) || sameValue(current[f], src)) continue;
    data[f] = src;
  }
  return data;
}

const toDate = (d: string | null) => (d && !Number.isNaN(Date.parse(d)) ? new Date(d) : null);

export function seasonSource(s: MetadataSeason, images: boolean): Row {
  return {
    name: s.name.value,
    overview: s.overview.value,
    airDate: toDate(s.airDate),
    posterUrl: images ? s.posterUrl : null,
  };
}

export function episodeSource(e: MetadataEpisode, images: boolean): Row {
  return {
    name: e.name.value,
    overview: e.overview.value,
    airDate: toDate(e.airDate),
    runtimeMin: e.runtimeMin,
    stillUrl: images ? e.stillUrl : null,
  };
}

export const mergeSeason = (current: Row, source: Row, overrides: readonly string[]) =>
  mergeRow(current, source, SEASON_FIELDS, overrides);
export const mergeEpisode = (current: Row, source: Row, overrides: readonly string[]) =>
  mergeRow(current, source, EPISODE_FIELDS, overrides);
