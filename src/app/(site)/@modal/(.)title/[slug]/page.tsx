import { Suspense } from "react";
import { DetailBody } from "@/components/whale/detail";
import { DetailDialog } from "@/components/whale/detail-dialog";

// Soft navigation to /title/[slug] opens the detail as a dialog over the current page.
export default async function DetailModal({ params }: PageProps<"/title/[slug]">) {
  const { slug } = await params;
  return (
    <Suspense>
      <DetailDialog mode="modal">
        <Suspense fallback={<p className="detail-loading">正在加载…</p>}>
          <DetailBody slug={slug} />
        </Suspense>
      </DetailDialog>
    </Suspense>
  );
}
