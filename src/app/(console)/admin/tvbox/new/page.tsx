import { ActionForm } from "@/components/admin/action-form";
import { PageHeader } from "@/components/admin/page-header";
import { SubmitButton } from "@/components/admin/submit-button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { importConfigAction } from "../actions";

export const metadata = { title: "添加 TVBox 配置" };

export default function NewTvboxConfigPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="添加 TVBox 配置"
        description="支持远程 JSON / XML 地址、本地文件，或直接粘贴内容。远程地址会经过内网地址、重定向、大小和超时检查。"
      />
      <Card>
        <CardContent className="pt-6">
          <ActionForm action={importConfigAction} className="space-y-5">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="name">名称</Label>
                <Input id="name" name="name" placeholder="例如：我的影视源" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mode">导入方式</Label>
                <select
                  id="mode"
                  name="mode"
                  defaultValue="url"
                  className="h-9 w-full rounded-md border bg-transparent px-3 text-sm"
                >
                  <option value="url">远程 URL（JSON / XML）</option>
                  <option value="file">本地文件</option>
                  <option value="paste">粘贴内容</option>
                </select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="url">配置地址（选择“远程 URL”时填写）</Label>
              <Input id="url" name="url" placeholder="https://example.com/tvbox.json" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="file">配置文件（选择“本地文件”时）</Label>
              <Input id="file" name="file" type="file" accept=".json,.xml,.txt,application/json,text/xml" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="text">配置内容（选择“粘贴内容”时）</Label>
              <Textarea
                id="text"
                name="text"
                rows={8}
                className="font-mono text-xs"
                placeholder='{"sites":[{"key":"demo","name":"示例","type":1,"api":"https://example.com/api.php"}]}'
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="previewOnly" />
              仅预览解析结果，不保存
            </label>
            <SubmitButton>导入</SubmitButton>
          </ActionForm>
        </CardContent>
      </Card>
    </div>
  );
}
