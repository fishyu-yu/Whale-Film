import { PageHeader } from "@/components/admin/page-header";
import { ConnectionManager } from "@/components/cloud/connection-manager";
import { db } from "@/lib/db";
import { listAuthProviders } from "@/server/cloud/auth-provider";
import { listConnections } from "@/server/cloud/connections";
import { isAdmin, requireUser } from "@/server/session";

export const metadata = { title: "我的云盘" };

export default async function MyCloudPage() {
  const user = await requireUser("/account/cloud");
  const [connections] = await Promise.all([listConnections(db, user, "PRIVATE")]);
  return (
    <div>
      <PageHeader
        title="我的云盘"
        description="连接你自己的云盘账户，选择要同步的文件夹。账户、文件索引和播放地址只属于你，其他用户（包括管理员）无法访问。"
      />
      <ConnectionManager
        scope="PRIVATE"
        connections={connections}
        providers={listAuthProviders()}
        admin={isAdmin(user)}
      />
    </div>
  );
}
