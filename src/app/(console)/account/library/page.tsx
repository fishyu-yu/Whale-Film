import Link from "next/link";
import { PageHeader } from "@/components/admin/page-header";
import { MediaReview } from "@/components/cloud/media-review";
import { PrivateTitles } from "@/components/cloud/private-titles";
import { Button } from "@/components/ui/button";
import { db } from "@/lib/db";
import { listOwnMedia } from "@/server/cloud/media-review";
import { listOwnPrivateTitles } from "@/server/cloud/private-titles";
import { ownPrivateTitleWhere } from "@/server/title-access";
import { requireUser } from "@/server/session";

export const metadata = { title: "我的影视库" };

export default async function MyLibraryPage() {
  const user = await requireUser("/account/library");
  const [review, matched, titles, privateTitles] = await Promise.all([
    listOwnMedia(db, user, { status: "NEEDS_REVIEW", take: 50 }),
    listOwnMedia(db, user, { take: 1 }),
    db.title.count({
      where: {
        OR: [
          { status: "PUBLISHED", files: { some: { source: { scope: "PRIVATE", ownerUserId: user.id } } } },
          ownPrivateTitleWhere(user.id),
        ],
      },
    }),
    listOwnPrivateTitles(db, user),
  ]);

  return (
    <div className="space-y-8">
      <PageHeader
        title="我的影视库"
        description="你的云盘里识别到的影视。同一部作品只显示一张卡片；你的文件只用于你自己的播放。"
        actions={
          <Button asChild>
            <Link href="/library?lib=mine">在片库中查看（{titles} 部）</Link>
          </Button>
        }
      />

      <section aria-label="待审核" className="space-y-3">
        <h2 className="text-lg font-semibold">
          待审核 <span className="text-sm font-normal text-muted-foreground">（共 {matched.total} 个已索引文件）</span>
        </h2>
        <p className="text-sm text-muted-foreground">
          可以关联到站内已有的作品；站内没有的影片可以创建只有你自己能看到的私人作品。
        </p>
        <MediaReview items={review.items} />
      </section>

      <section aria-label="私人作品" className="space-y-3">
        <h2 className="text-lg font-semibold">
          私人作品 <span className="text-sm font-normal text-muted-foreground">（共 {privateTitles.length} 部）</span>
        </h2>
        <p className="text-sm text-muted-foreground">这些作品只有你能看到，不会出现在站内片库、搜索或管理后台。</p>
        <PrivateTitles titles={privateTitles} />
      </section>
    </div>
  );
}
