"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { authClient } from "@/lib/auth-client";

export function UserMenu({ name, admin }: { name: string; admin: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("click", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div className="user-menu" ref={ref}>
      <button
        type="button"
        className="login-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="账户菜单"
        onClick={() => setOpen((v) => !v)}
      >
        {name}
      </button>
      {open && (
        <div className="user-menu-panel" role="menu">
          <Link role="menuitem" href="/favorites" onClick={() => setOpen(false)}>
            我的收藏
          </Link>
          <Link role="menuitem" href="/history" onClick={() => setOpen(false)}>
            观影历史
          </Link>
          {/* The console uses a different root layout, so a full page load is expected. */}
          {admin && (
            <a role="menuitem" href="/admin">
              管理后台
            </a>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={async () => {
              await authClient.signOut();
              window.location.assign("/");
            }}
          >
            退出登录
          </button>
        </div>
      )}
    </div>
  );
}
