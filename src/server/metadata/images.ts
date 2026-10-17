// TMDB image URLs: https://image.tmdb.org/t/p/<size>/<file_path>
// Base URL and sizes come from the Configuration API. Stored URLs use a
// sensible default size; pages rewrite the size per scenario so lists never
// load "original" artwork.

export type ImageKind = "poster" | "backdrop" | "profile" | "still";

export type ImageConfig = {
  secureBaseUrl: string;
  posterSizes: string[];
  backdropSizes: string[];
  profileSizes: string[];
  stillSizes: string[];
};

/** Used when the Configuration API has not been read (tests, outages). */
export const DEFAULT_IMAGE_CONFIG: ImageConfig = {
  secureBaseUrl: "https://image.tmdb.org/t/p/",
  posterSizes: ["w92", "w154", "w185", "w342", "w500", "w780", "original"],
  backdropSizes: ["w300", "w780", "w1280", "original"],
  profileSizes: ["w45", "w185", "h632", "original"],
  stillSizes: ["w92", "w185", "w300", "original"],
};

/** Size stored in the database per image kind. */
export const STORED_SIZE: Record<ImageKind, string> = {
  poster: "w500",
  backdrop: "w1280",
  profile: "w185",
  still: "w300",
};

/** Picks `wanted` if offered, else the largest offered width below it, else the smallest larger one. */
export function pickSize(sizes: string[], wanted: string): string {
  if (sizes.includes(wanted)) return wanted;
  const width = (s: string) => (/^w(\d+)$/.exec(s) ? Number(s.slice(1)) : Infinity);
  const target = width(wanted);
  const widths = sizes.filter((s) => /^w\d+$/.test(s)).sort((a, b) => width(a) - width(b));
  const below = widths.filter((s) => width(s) <= target).pop();
  return below ?? widths[0] ?? "original";
}

export function buildImageUrl(
  config: ImageConfig,
  kind: ImageKind,
  filePath: string | null | undefined,
  size = STORED_SIZE[kind],
): string | null {
  if (!filePath || !filePath.startsWith("/")) return null;
  const sizes = {
    poster: config.posterSizes,
    backdrop: config.backdropSizes,
    profile: config.profileSizes,
    still: config.stillSizes,
  }[kind];
  const base = config.secureBaseUrl.endsWith("/") ? config.secureBaseUrl : `${config.secureBaseUrl}/`;
  if (!base.startsWith("https://")) return null;
  return `${base}${pickSize(sizes, size)}${filePath}`;
}

/** Display variants used by the site. */
export const VARIANT_SIZE = {
  "poster-list": "w342",
  "poster-detail": "w500",
  "poster-thumb": "w92",
  backdrop: "w1280",
  profile: "w185",
} as const;
export type ImageVariant = keyof typeof VARIANT_SIZE;

const TMDB_IMAGE = /^(https:\/\/image\.tmdb\.org\/t\/p\/)([a-z]\d+|original)(\/[^/?#]+)$/;

/** Rewrites a TMDB image URL to the size for `variant`; other URLs are returned unchanged. */
export function sizedImage<T extends string | null | undefined>(url: T, variant: ImageVariant): T {
  if (!url) return url;
  const m = TMDB_IMAGE.exec(url);
  return (m ? `${m[1]}${VARIANT_SIZE[variant]}${m[3]}` : url) as T;
}

export const isTmdbImage = (url: string | null | undefined) => !!url && TMDB_IMAGE.test(url);
