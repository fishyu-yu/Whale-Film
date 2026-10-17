import type { Metadata } from "next";
import { Suspense } from "react";
import { DetailBody } from "@/components/whale/detail";
import { DetailDialog } from "@/components/whale/detail-dialog";
import { getTitleBySlug } from "@/server/catalog";

export async function generateMetadata({ params }: PageProps<"/title/[slug]">): Promise<Metadata> {
  const title = await getTitleBySlug((await params).slug);
  return title
    ? { title: `${title.name}${title.year ? `（${title.year}）` : ""}`, description: title.overview ?? undefined }
    : { title: "未找到" };
}

// Direct load / refresh of a detail URL: the same content as a standalone card.
export default async function TitlePage({ params }: PageProps<"/title/[slug]">) {
  const { slug } = await params;
  return (
    <Suspense>
      <DetailDialog mode="page">
        <DetailBody slug={slug} />
      </DetailDialog>
    </Suspense>
  );
}
