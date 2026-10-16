import { Badge } from "@/components/ui/badge";

const MAP: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  PUBLISHED: { label: "已发布", variant: "default" },
  DRAFT: { label: "草稿", variant: "secondary" },
  ARCHIVED: { label: "已下架", variant: "outline" },
  CONNECTED: { label: "已连接", variant: "default" },
  UNVERIFIED: { label: "未验证", variant: "secondary" },
  ERROR: { label: "错误", variant: "destructive" },
  UNSUPPORTED: { label: "不支持", variant: "outline" },
  DISCONNECTED: { label: "已断开", variant: "outline" },
  QUEUED: { label: "排队中", variant: "secondary" },
  RUNNING: { label: "运行中", variant: "secondary" },
  SUCCEEDED: { label: "成功", variant: "default" },
  FAILED: { label: "失败", variant: "destructive" },
};

export function StatusBadge({ status }: { status: string }) {
  const s = MAP[status] ?? { label: status, variant: "outline" as const };
  return <Badge variant={s.variant}>{s.label}</Badge>;
}
