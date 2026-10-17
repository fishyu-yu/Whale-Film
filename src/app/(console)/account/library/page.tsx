import Link from "next/link";
import { PageHeader } from "@/components/admin/page-header";
import { MediaReview } from "@/components/cloud/media-review";
import { Button } from "@/components/ui/button";
import { db } from "@/lib/db";
import { listOwnMedia } from "@/server/cloud/media-review";
import { requireUser } from "@/server/session";

export const metadata = { title: "我的影视库" };

export default async function MyLibraryPage() {
  const user = await requireUser("/account/library");
  const [review, matched, titles] = await Promise.all([
    listOwnMedia(db, user, { status: "NEEDS_REVIEW", take: 50 }),
    listOwnMedia(db, user, { take: 1 }),
    db.title.count({
      where: { status: "PUBLISHED", files: { some: { source: { scope: "PRIVATE", ownerUserId: user.id } } } },
    }),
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
          只能关联到站内已有的作品。找不到对应作品时请换个名字搜索，或联系管理员收录。
        </p>
        <MediaReview items={review.items} />
      </section>
    </div>
  );
}
