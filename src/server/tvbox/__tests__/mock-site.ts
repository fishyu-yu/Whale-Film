// A controllable fake TVBox site + media server for tests (loopback only; tests pass allowPrivate).
import http from "node:http";
import type { AddressInfo } from "node:net";

export const MOVIE = {
  vod_id: "101",
  vod_name: "测试电影",
  vod_pic: "https://img.example/p.jpg",
  vod_year: "2020",
  vod_remarks: "HD",
  type_name: "电影",
  vod_area: "中国",
  vod_actor: "甲,乙",
  vod_director: "丙",
  vod_content: "<p>剧情&nbsp;简介 &amp; 更多</p>",
};

export async function startMockSite(options: { port?: number; mp4?: string; hls?: string } = {}) {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const q = url.searchParams;
    hits.push(req.url ?? "");
    const send = (body: string, type = "application/json; charset=utf-8", status = 200) => {
      res.writeHead(status, { "content-type": type });
      res.end(body);
    };
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const mp4 = options.mp4 ?? `${base}/media/a.mp4`;
    const hls = options.hls ?? `${base}/media/b.m3u8`;
    const play = `HD$${mp4}#BD$${hls}$$$备用$${base}/page/1`;

    switch (url.pathname) {
      case "/json/api": {
        if (q.get("wd")) {
          const wd = q.get("wd")!;
          const list =
            wd === "none"
              ? []
              : [
                  { ...MOVIE, vod_name: `${wd}${q.get("pg") ?? ""}` },
                  { ...MOVIE, vod_id: "102", vod_name: "另一部", vod_year: "2021" },
                ];
          return send(
            JSON.stringify({ code: 1, page: Number(q.get("pg") ?? 1), pagecount: 3, limit: 20, total: 50, list }),
          );
        }
        if (q.get("ids")) {
          return send(
            JSON.stringify({
              code: 1,
              list: [{ ...MOVIE, vod_id: q.get("ids"), vod_play_from: "线路A$$$备用", vod_play_url: play }],
            }),
          );
        }
        if (q.get("t")) return send(JSON.stringify({ code: 1, page: 2, pagecount: 5, list: [MOVIE] }));
        return send(
          JSON.stringify({
            class: [
              { type_id: 1, type_name: "电影" },
              { type_id: "2", type_name: "电视剧" },
            ],
            list: [MOVIE],
          }),
        );
      }
      case "/xml/api": {
        const video = `<video><id>201</id><name><![CDATA[XML 电影]]></name><type>电影</type><pic>https://img.example/x.jpg</pic><year>2019</year><note>HD</note><des><![CDATA[简介]]></des><dl><dd flag="m3u8">第1集$${base}/media/b.m3u8#第2集$${base}/media/b.m3u8</dd><dd flag="mp4">全片$${base}/media/a.mp4</dd></dl></video>`;
        return send(
          `<?xml version="1.0" encoding="utf-8"?><rss version="5.1"><list page="1" pagecount="2" pagesize="20" recordcount="30">${video}</list><class><ty id="1">电影</ty><ty id="2">剧集</ty></class></rss>`,
          "text/xml; charset=utf-8",
        );
      }
      case "/xxe/api":
        return send(
          `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss><list><video><id>1</id><name>&x;</name></video></list></rss>`,
          "text/xml",
        );
      case "/err/api":
        return send(JSON.stringify({ code: 0, msg: "站点维护中" }));
      case "/garbage/api":
        return send("this is not json", "text/html");
      case "/500":
        return send("boom", "text/plain", 500);
      case "/slow":
        return void setTimeout(() => send(JSON.stringify({ code: 1, list: [MOVIE] })), 1500);
      case "/huge": {
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end("x".repeat(2 * 1024 * 1024));
      }
      case "/redirect-loop":
        res.writeHead(302, { location: "/redirect-loop" });
        return void res.end();
      case "/redirect-ok":
        res.writeHead(302, { location: "/json/api" });
        return void res.end();
      case "/parse": {
        const target = q.get("url") ?? "";
        if (target.includes("bad")) return send(JSON.stringify({ code: 0 }));
        return send(
          JSON.stringify({
            code: 1,
            url: `${base}/media/a.mp4`,
            header: { Referer: "https://ref.example/", Cookie: "secret=1", "User-Agent": "UA" },
          }),
        );
      }
      case "/media/a.mp4":
        res.writeHead(206, { "content-type": "video/mp4", "content-range": "bytes 0-9/100" });
        return void res.end("0123456789");
      case "/media/b.m3u8":
        return send(
          "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4,\nseg1.ts\n#EXT-X-ENDLIST\n",
          "application/vnd.apple.mpegurl",
        );
      case "/media/fake.m3u8":
        return send("<html>login</html>", "text/html");
      case "/media/gone.mp4":
        return send("nope", "text/plain", 404);
      case "/media/page.mp4":
        return send("<html>page</html>", "text/html");
      default:
        return send("<html>page</html>", "text/html");
    }
  });
  await new Promise<void>((r) => server.listen(options.port ?? 0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    hits,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
