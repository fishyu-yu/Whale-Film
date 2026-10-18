import Link from "next/link";
import { createSource } from "@/app/(console)/admin/actions";
import { ActionForm } from "@/components/admin/action-form";
import { PageHeader } from "@/components/admin/page-header";
import { ProviderFields } from "@/components/admin/provider-fields";
import { SubmitButton } from "@/components/admin/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { PROVIDERS } from "@/server/providers/registry";

export const metadata = { title: "新增来源" };

export default async function NewSourcePage({ searchParams }: PageProps<"/admin/sources/new">) {
  const sp = await searchParams;
  const def = PROVIDERS.find((p) => p.id === sp.provider);

  return (
    <div className="space-y-6">
      <PageHeader title="新增媒体来源" />
      <div className="grid gap-3 md:grid-cols-3">
        {PROVIDERS.filter((p) => p.id !== "tvbox").map((p) => (
          <Link key={p.id} href={`/admin/sources/new?provider=${p.id}`}>
            <Card
              className={cn("h-full transition-colors hover:bg-white/5", def?.id === p.id && "ring-2 ring-primary")}
            >
              <CardHeader>
                <CardTitle className="text-base">{p.displayName}</CardTitle>
                <CardDescription>{p.description}</CardDescription>
              </CardHeader>
            </Card>
          </Link>
        ))}
      </div>
      {def && !def.capabilities.supported && (
        <Alert variant="destructive">
          <AlertTitle>当前不可用</AlertTitle>
          <AlertDescription>{def.capabilities.note}</AlertDescription>
        </Alert>
      )}
      {def && (
        <Card>
          <CardContent className="pt-6">
            <ActionForm action={createSource} className="space-y-4">
              <input type="hidden" name="provider" value={def.id} />
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="name">名称 *</Label>
                  <Input id="name" name="name" required defaultValue={def.displayName} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="rootPath">根目录 / 前缀</Label>
                  <Input id="rootPath" name="rootPath" placeholder="例如 Movies 或 media/library" />
                </div>
              </div>
              <ProviderFields fields={def.fields} />
              {def.capabilities.note && def.capabilities.supported && (
                <p className="text-xs text-muted-foreground">{def.capabilities.note}</p>
              )}
              <SubmitButton>创建</SubmitButton>
            </ActionForm>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
