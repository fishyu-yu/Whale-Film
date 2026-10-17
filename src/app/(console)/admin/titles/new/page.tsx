import { createTitle } from "@/app/(console)/admin/actions";
import { ActionForm } from "@/components/admin/action-form";
import { PageHeader } from "@/components/admin/page-header";
import { TitleFields } from "@/components/admin/title-form";

export const metadata = { title: "新建作品" };

export default function NewTitlePage() {
  return (
    <div>
      <PageHeader title="新建作品" description="新作品默认为草稿状态。" />
      <ActionForm action={createTitle}>
        <TitleFields />
      </ActionForm>
    </div>
  );
}
