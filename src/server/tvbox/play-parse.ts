// vod_play_from / vod_play_url -> structured lines and episodes.
// Separators follow the MacCMS/TVBox convention (and FlyTV SiteService.flagsFrom):
//   lines   "$$$"      episodes  "#"      name/url  "$" (first one)
import type { PlayLine } from "./types";

const LINE_SEP = "$$$";
const looksLikeUrl = (s: string) =>
  /^[a-z][a-z0-9+.-]*:\/\//i.test(s.trim()) || /^(magnet|thunder|ed2k):/i.test(s.trim());

export function parsePlayLines(playFrom: string | null | undefined, playUrl: string | null | undefined): PlayLine[] {
  const urlGroups = (playUrl ?? "").split(LINE_SEP);
  if (!(playUrl ?? "").trim()) return [];
  const names = (playFrom ?? "").split(LINE_SEP).map((n) => n.trim());
  const lines: PlayLine[] = [];

  urlGroups.forEach((group, li) => {
    const lineName = names[li] || `线路${li + 1}`;
    const episodes: PlayLine["episodes"] = [];
    for (const rawEp of group.split("#")) {
      const ep = rawEp.trim();
      if (!ep) continue;
      const d = ep.indexOf("$");
      let name: string;
      let url: string;
      if (d < 0 || looksLikeUrl(ep.slice(0, d))) {
        // "http://x/1.m3u8" or "http://x/a$b" (a "$" inside the URL): no explicit name.
        name = "";
        url = ep;
      } else {
        name = ep.slice(0, d).trim();
        url = ep.slice(d + 1).trim();
      }
      if (!url) continue;
      episodes.push({ index: episodes.length, name: name || `第${episodes.length + 1}集`, url });
    }
    if (episodes.length) lines.push({ name: lineName, episodes });
  });
  return lines;
}
