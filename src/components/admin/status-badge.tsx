import { Badge } from "@/components/ui/badge";

const MAP: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  PUBLISHED: { label: "已发布", variant: "default" },
  DRAFT: { label: "草稿", variant: "secondary" },
  ARCHIVED: { label: "已下架", variant: "outline" },
  CONNECTED: { label: "已连接", variant: "default" },
  UNVERIFIED: { label: "未验证", variant: "secondary" },
  ERROR: { label: "错误", variant: "destructive" },
  UNSUPPORTED: { label: "不支持", variant: "outline" },
  UNKNOWN: { label: "未检测", variant: "outline" },
  HEALTHY: { label: "正常", variant: "default" },
  DEGRADED: { label: "部分异常", variant: "secondary" },
  DOWN: { label: "不可用", variant: "destructive" },
  DISCONNECTED: { label: "已断开", variant: "outline" },
  QUEUED: { label: "排队中", variant: "secondary" },
  RUNNING: { label: "运行中", variant: "secondary" },
  SUCCEEDED: { label: "成功", variant: "default" },
  FAILED: { label: "失败", variant: "destructive" },
  AUTHORIZATION_REQUIRED: { label: "需要官方授权", variant: "outline" },
  BLOCKED_BY_EXTERNAL_AUTHORIZATION: { label: "等待商业授权", variant: "outline" },
  NOT_CONFIGURED: { label: "未配置", variant: "outline" },
  READY: { label: "可用", variant: "default" },
  DEVELOPMENT: { label: "开发模式", variant: "secondary" },
  UNMATCHED: { label: "未匹配", variant: "outline" },
  NEEDS_REVIEW: { label: "待审核", variant: "secondary" },
  AUTO_MATCHED: { label: "自动匹配", variant: "secondary" },
  CONFIRMED: { label: "已确认", variant: "default" },
  IGNORED: { label: "已忽略", variant: "outline" },
  ACTIVE: { label: "有效", variant: "default" },
  REVOKED: { label: "已撤销", variant: "outline" },
  UNSPECIFIED: { label: "未声明", variant: "outline" },
  CLEARED: { label: "已确认授权", variant: "default" },
  RESTRICTED: { label: "受限", variant: "destructive" },
};

export function StatusBadge({ status }: { status: string }) {
  const s = MAP[status] ?? { label: status, variant: "outline" as const };
  return <Badge variant={s.variant}>{s.label}</Badge>;
}
