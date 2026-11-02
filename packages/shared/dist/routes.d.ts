/** Route table and URL <-> state mapping. Mirrors frontend/page-router.js of the legacy site. */
import { type Media, type Sort, type View } from './types.js';
export declare const PAGE_KEYS: readonly ["media", "view", "q", "channel", "genre", "region", "year", "language", "sort", "source"];
export type PageKey = (typeof PAGE_KEYS)[number];
export interface PageState {
    media: Media;
    view: View;
    q: string;
    channel: string;
    genre: string;
    region: string;
    year: string;
    language: string;
    sort: Sort;
    source: string;
}
export declare const EMPTY_STATE: PageState;
export declare function isPagePath(pathname: string): boolean;
export interface ParsedRoute {
    state: PageState;
    detailId: string;
}
export declare function readPageRoute(input: string | URL): ParsedRoute;
export interface PageURLOptions {
    detailId?: string;
}
export declare function pageURL(state: PageState, { detailId }?: PageURLOptions): string;
export declare function detailURL(work: {
    id: string;
    channel?: string;
}, background: PageState): string;
/** Library query for `/api/movies` (mirrors frontend/query-cache.js `libraryQuery`). */
export declare function libraryQuery(state: PageState): URLSearchParams;
/** The URL routes the requirement says must keep working. */
export declare const PUBLIC_URLS: readonly ["/movie", "/movie/categories", "/movie/history", "/movie/favorites", "/movie/search", "/comic", "/comic/categories", "/comic/history", "/comic/favorites", "/comic/search", "/novel", "/novel/categories", "/novel/history", "/novel/favorites", "/novel/search", "/admin", "/admin.html"];
