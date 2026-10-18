// Whale-Film's internal TVBox model. Nothing outside src/server/tvbox sees raw TVBox JSON/XML.

/** TVBox site types. 0 = XML (MacCMS), 1/4 = JSON, 3 = Java Spider (JAR), others unsupported here. */
export type SiteType = 0 | 1 | 3 | 4 | number;

export type TvboxSiteDef = {
  key: string;
  name: string;
  type: SiteType;
  /** Absolute http(s) URL for HTTP sites; class name or `csp_*` for spiders. */
  api: string;
  /** Stringified `ext` (objects are JSON-encoded). */
  ext: string;
  jar: string;
  logo: string;
  searchable: boolean;
  quickSearch: boolean;
  hidden: boolean;
  /** Original site object, kept so unknown fields are not lost. */
  raw: Record<string, unknown>;
};

export type TvboxParseDef = {
  name: string;
  /** 0 = sniff in a browser, 1 = JSON endpoint, 2/3 = aggregate / other. */
  type: number;
  url: string;
  ext?: Record<string, unknown>;
};

export type ParsedConfig = {
  format: "json" | "xml";
  spider: string | null;
  sites: TvboxSiteDef[];
  parses: TvboxParseDef[];
  flags: string[];
  lives: unknown[];
  rules: unknown[];
  doh: unknown[];
  /** Top-level fields Whale-Film does not interpret (wallpaper, ads, ...), preserved verbatim. */
  extra: Record<string, unknown>;
  warnings: string[];
  /** Set when the file is an index of other configs (`urls`) rather than a config. */
  repository?: { name: string; url: string }[];
};

export type VodCategory = { id: string; name: string };

export type VodItem = {
  vodId: string;
  name: string;
  pic: string;
  remarks: string;
  year: string;
  typeName: string;
  siteKey: string;
  siteName: string;
};

export type PageInfo = { page: number; pageCount: number; limit: number; total: number };

export type PlayEpisode = {
  /** 0-based position within the line. */
  index: number;
  name: string;
  /** Opaque play id handed to the resolver (often a page URL or media URL). */
  url: string;
};

export type PlayLine = { name: string; episodes: PlayEpisode[] };

export type VodDetail = VodItem & {
  area: string;
  actor: string;
  director: string;
  lang: string;
  description: string;
  lines: PlayLine[];
};

export type ListResult = { items: VodItem[]; page: PageInfo };

export type PlaybackKind = "direct" | "hls" | "needs-parser" | "needs-auth" | "unsupported";

export type PlaybackAnalysis = { kind: PlaybackKind; reason?: string };

export type ResolvedPlayback = {
  url: string;
  kind: "direct" | "hls";
  mimeType: string;
  /** Only Referer / User-Agent / Origin are ever carried. */
  headers?: Record<string, string>;
};

export type TvboxErrorCode =
  "CONFIG" | "UNSUPPORTED" | "UPSTREAM" | "TIMEOUT" | "BLOCKED" | "NOT_FOUND" | "FORMAT" | "SPIDER";

export class TvboxError extends Error {
  constructor(
    message: string,
    readonly code: TvboxErrorCode,
  ) {
    super(message);
    this.name = "TvboxError";
  }
}
