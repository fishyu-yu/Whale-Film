import Form from "next/form";
import { format } from "date-fns";
import { setUserBanned, setUserRole } from "@/app/(console)/admin/actions";
import { PageHeader } from "@/components/admin/page-header";
import { SubmitButton } from "@/components/admin/submit-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { db } from "@/lib/db";
import { getUser, isAdmin } from "@/server/session";

export const metadata = { title: "用户" };

export default async function UsersPage({ searchParams }: PageProps<"/admin/users">) {
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const [me, users] = await Promise.all([
    getUser(),
    db.user.findMany({
      where: q
        ? { OR: [{ email: { contains: q, mode: "insensitive" } }, { name: { contains: q, mode: "insensitive" } }] }
        : {},
      orderBy: { createdAt: "desc" },
      take: 200,
      include: { _count: { select: { watchProgress: true, favorites: true } } },
    }),
  ]);

  return (
    <div>
      <PageHeader title="用户" description="角色与封禁由 Better Auth admin 插件管理。" />
      <Form action="/admin/users" className="mb-4 flex gap-2">
        <Input name="q" defaultValue={q} placeholder="邮箱或昵称" className="w-64" />
        <Button type="submit" variant="secondary">
          搜索
        </Button>
      </Form>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>用户</TableHead>
            <TableHead>角色</TableHead>
            <TableHead>注册时间</TableHead>
            <TableHead>观看 / 收藏</TableHead>
            <TableHead className="text-right">操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {users.map((u) => {
            const admin = isAdmin(u);
            const self = u.id === me?.id;
            return (
              <TableRow key={u.id}>
                <TableCell>
                  <div className="font-medium">{u.name}</div>
                  <div className="text-xs text-muted-foreground">{u.email}</div>
                </TableCell>
                <TableCell className="space-x-1">
                  <Badge variant={admin ? "default" : "secondary"}>{admin ? "管理员" : "用户"}</Badge>
                  {u.banned && <Badge variant="destructive">已封禁</Badge>}
                </TableCell>
                <TableCell>{format(u.createdAt, "yyyy-MM-dd")}</TableCell>
                <TableCell className="tabular-nums">
                  {u._count.watchProgress} / {u._count.favorites}
                </TableCell>
                <TableCell className="text-right">
                  {self ? (
                    <span className="text-xs text-muted-foreground">当前账户</span>
                  ) : (
                    <div className="flex justify-end gap-2">
                      <form action={setUserRole.bind(null, u.id, admin ? "user" : "admin")}>
                        <SubmitButton
                          size="sm"
                          variant="outline"
                          confirm={admin ? "撤销管理员权限？" : "授予管理员权限？"}
                        >
                          {admin ? "设为用户" : "设为管理员"}
                        </SubmitButton>
                      </form>
                      <form action={setUserBanned.bind(null, u.id, !u.banned)}>
                        <SubmitButton
                          size="sm"
                          variant={u.banned ? "secondary" : "destructive"}
                          confirm={u.banned ? undefined : "封禁该用户？"}
                        >
                          {u.banned ? "解除封禁" : "封禁"}
                        </SubmitButton>
                      </form>
                    </div>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
