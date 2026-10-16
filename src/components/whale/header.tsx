import Link from "next/link";
import { Suspense } from "react";
import { getUser, isAdmin } from "@/server/session";
import { SearchBox, SearchBoxFallback } from "./search-box";
import { TopNav, TopNavFallback } from "./top-nav";
import { UserMenu } from "./user-menu";

// Markup follows the original header in frontend/prototype/index.html.
export function SiteHeader() {
  return (
    <header className="site-header">
      <div className="header-spacer" aria-hidden="true" />
      <div className="header-center">
        <Suspense fallback={<TopNavFallback />}>
          <TopNav />
        </Suspense>
        <Suspense fallback={<SearchBoxFallback />}>
          <SearchBox />
        </Suspense>
        <Suspense
          fallback={
            <span className="login-btn" aria-hidden="true">
              登录
            </span>
          }
        >
          <UserArea />
        </Suspense>
      </div>
      <div className="header-spacer" aria-hidden="true" />
    </header>
  );
}

async function UserArea() {
  const user = await getUser();
  if (!user) {
    return (
      <Link className="login-btn" href="/login" prefetch={false}>
        登录
      </Link>
    );
  }
  return <UserMenu name={user.name} admin={isAdmin(user)} />;
}
