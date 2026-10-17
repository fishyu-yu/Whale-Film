import { db } from "@/lib/db";
import { getUser } from "@/server/session";
import { ownPrivateTitleWhere } from "@/server/title-access";

// Generated poster for titles without licensed artwork (2:3 SVG with the
// title), so every card in the 映集 frontend has an image.
function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function wrap(text: string, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const ch of [...text]) {
    if ((line + ch).length > max) {
      lines.push(line);
      line = ch.trimStart();
    } else line += ch;
  }
  if (line) lines.push(line);
  return lines.slice(0, 4);
}

export async function GET(_req: Request, ctx: RouteContext<"/api/poster/[slug]">) {
  const { slug } = await ctx.params;
  const select = { name: true, originalName: true, year: true } as const;
  let title = await db.title.findFirst({ where: { slug, status: "PUBLISHED" }, select });
  // A private title's poster is only generated for its owner and is never cached by shared caches.
  let isPrivate = false;
  if (!title) {
    const user = await getUser();
    if (user) {
      title = await db.title.findFirst({ where: { AND: [{ slug }, ownPrivateTitleWhere(user.id)] }, select });
      isPrivate = !!title;
    }
  }
  if (!title) return new Response("Not found", { status: 404 });

  const h = hash(slug);
  const a = h % 360;
  const b = (a + 40 + ((h >> 9) % 80)) % 360;
  const lines = wrap(title.name, 7);
  const sub = [title.originalName !== title.name ? title.originalName : null, title.year].filter(Boolean).join(" · ");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="hsl(${a} 45% 38%)"/><stop offset=".7" stop-color="hsl(${b} 40% 16%)"/><stop offset="1" stop-color="hsl(${b} 25% 9%)"/>
</linearGradient></defs>
<rect width="400" height="600" fill="url(#g)"/>
<g font-family="system-ui, 'PingFang SC', 'Microsoft YaHei', sans-serif" fill="#f5f5f7">
${lines.map((l, i) => `<text x="32" y="${470 - (lines.length - 1 - i) * 52}" font-size="44" font-weight="700">${escape(l)}</text>`).join("")}
<text x="32" y="530" font-size="20" fill-opacity=".7">${escape(String(sub).slice(0, 40))}</text>
</g></svg>`;
  return new Response(svg, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": isPrivate ? "private, no-store" : "public, max-age=3600",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}
