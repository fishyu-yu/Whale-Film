import Link from "next/link";
import { Button } from "@/components/ui/button";
import { getUser, isAdmin } from "@/server/session";
import { UserMenuClient } from "./user-menu-client";

export async function UserMenu() {
  const user = await getUser();
  if (!user) {
    return (
      <Button asChild size="sm">
        <Link href="/login">登录</Link>
      </Button>
    );
  }
  return <UserMenuClient name={user.name} email={user.email} admin={isAdmin(user)} />;
}
