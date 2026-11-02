/** Route matching for the SPA. Keeps every legacy URL working. */

import { isPagePath, readPageRoute, type PageState } from '@yingji/shared';

export type RouteKind = 'movie' | 'comic' | 'novel' | 'admin' | 'notfound';

export interface Route {
  kind: RouteKind;
  state: PageState;
  detailId: string;
}

export function matchRoute(pathname: string, search: string): Route {
  if (pathname === '/admin' || pathname === '/admin.html') {
    return { kind: 'admin', state: readPageRoute('/movie').state, detailId: '' };
  }
  if (!isPagePath(pathname)) {
    return { kind: 'notfound', state: readPageRoute('/movie').state, detailId: '' };
  }
  const parsed = readPageRoute(pathname + search);
  return { kind: parsed.state.media, state: parsed.state, detailId: parsed.detailId };
}
