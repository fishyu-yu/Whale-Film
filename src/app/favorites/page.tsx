import type { Metadata } from "next";
import { TitleCard } from "@/components/catalog/title-card";
import { TitleGrid } from "@/components/catalog/title-rail";
import { getFavorites } from "@/server/catalog";
import { requireUser } from "@/server/session";

export const metadata: Metadata = { title: "我的收藏" };

export default async function FavoritesPage() {
  const user = await requireUser("/favorites");
  const titles = await getFavorites(user.id);
  return (
    <div className="mx-auto max-w-screen-2xl space-y-6 px-4 py-8 md:px-8">
      <h1 className="text-2xl font-bold tracking-tight md:text-3xl">我的收藏</h1>
      {titles.length === 0 ? (
        <p className="py-16 text-center text-muted-foreground">还没有收藏任何作品。</p>
      ) : (
        <TitleGrid>
          {titles.map((t) => (
            <TitleCard key={t.id} title={t} />
          ))}
        </TitleGrid>
      )}
    </div>
  );
}
