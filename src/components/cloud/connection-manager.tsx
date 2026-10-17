"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ConnectionView } from "@/server/cloud/connections";
import { ConnectionCard } from "./connection-card";
import { QrAuthDialog, type AuthProviderInfo } from "./qr-auth-dialog";

type Props = {
  scope: "PRIVATE" | "GLOBAL";
  connections: ConnectionView[];
  providers: AuthProviderInfo[];
  admin: boolean;
};

/** Connected accounts plus the “add account” QR dialog. Used by the personal centre and the admin console. */
export function ConnectionManager({ scope, connections, providers, admin }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button onClick={() => setOpen(true)}>
          <PlusIcon /> {scope === "GLOBAL" ? "添加媒体账户" : "添加云盘账户"}
        </Button>
      </div>

      {connections.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/15 p-10 text-center text-sm text-muted-foreground">
          还没有连接任何账户。点击“{scope === "GLOBAL" ? "添加媒体账户" : "添加云盘账户"}”，用手机扫码授权。
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {connections.map((c) => (
            <ConnectionCard key={c.id} connection={c} admin={admin} />
          ))}
        </div>
      )}

      <QrAuthDialog
        open={open}
        onOpenChange={setOpen}
        scope={scope}
        providers={providers}
        onConnected={() => router.refresh()}
      />
    </div>
  );
}
