import type { Metadata } from "next";
import { COMPONENTS } from "@/lib/open-source";

export const metadata: Metadata = { title: "开源组件" };

export default function OpenSourcePage() {
  return (
    <div className="mx-auto max-w-4xl space-y-8 px-4 py-12 md:px-8">
      <div className="space-y-3">
        <h1 className="text-3xl font-bold tracking-tight">开源组件</h1>
        <p className="text-muted-foreground">
          CineFlow
          优先复用成熟的开源项目，并只自行实现影视业务所需的部分。下表列出主要组件及其作者和许可证；全部依赖、许可证全文与合规说明见代码仓库中的
          <code className="mx-1 rounded bg-muted px-1 text-sm">docs/THIRD_PARTY_LICENSES.md</code>与
          <code className="mx-1 rounded bg-muted px-1 text-sm">THIRD_PARTY_NOTICES</code>。所有版权归各自的权利人所有。
        </p>
      </div>
      <div className="overflow-x-auto rounded-lg border border-white/5">
        <table className="w-full text-sm">
          <thead className="bg-white/5 text-left">
            <tr>
              <th className="p-3 font-medium">项目</th>
              <th className="p-3 font-medium">作者 / 版权人</th>
              <th className="p-3 font-medium">许可证</th>
              <th className="p-3 font-medium">用途</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {COMPONENTS.map((c) => (
              <tr key={c.name}>
                <td className="p-3">
                  <a
                    href={c.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {c.name}
                  </a>
                </td>
                <td className="p-3 text-muted-foreground">{c.author}</td>
                <td className="p-3 font-mono text-xs">{c.license}</td>
                <td className="p-3 text-muted-foreground">{c.use}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
