"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";

// Only allow same-site relative redirects after sign-in.
export function safeNext(next: string | null) {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setPending(true);
    const form = new FormData(e.currentTarget);
    const email = String(form.get("email"));
    const password = String(form.get("password"));
    const res =
      mode === "login"
        ? await authClient.signIn.email({ email, password })
        : await authClient.signUp.email({ email, password, name: String(form.get("name")) });
    setPending(false);
    if (res.error) {
      setError(res.error.message ?? (mode === "login" ? "邮箱或密码错误" : "注册失败"));
      return;
    }
    // The console (/admin) has its own root layout and needs a full page load.
    if (next.startsWith("/admin")) window.location.assign(next);
    else {
      router.push(next);
      router.refresh();
    }
  }

  const other = mode === "login" ? "/register" : "/login";
  const otherHref = next !== "/" ? `${other}?next=${encodeURIComponent(next)}` : other;
  return (
    <section className="auth-page" aria-labelledby="auth-title">
      <form className="auth-card" onSubmit={onSubmit}>
        <div className="overline">{mode === "login" ? "WELCOME BACK" : "JOIN YINGJI"}</div>
        <h1 id="auth-title">
          {mode === "login" ? "登录映集" : "创建账户"}
          <span className="heading-dot">.</span>
        </h1>
        <p className="auth-lead">{mode === "login" ? "登录后即可观看、收藏和续播。" : "免费注册，无需绑定任何网盘。"}</p>
        {mode === "register" && (
          <label className="auth-field">
            <span>昵称</span>
            <input name="name" required maxLength={50} autoComplete="nickname" />
          </label>
        )}
        <label className="auth-field">
          <span>邮箱</span>
          <input name="email" type="email" required autoComplete="email" />
        </label>
        <label className="auth-field">
          <span>密码</span>
          <input
            name="password"
            type="password"
            required
            minLength={8}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
          />
        </label>
        {error && (
          <p role="alert" className="auth-error">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn-play auth-submit" disabled={pending}>
          {pending ? "请稍候…" : mode === "login" ? "登录" : "注册"}
        </button>
        <p className="auth-switch">
          {mode === "login" ? "还没有账户？" : "已有账户？"}
          <Link href={otherHref}>{mode === "login" ? "注册" : "登录"}</Link>
        </p>
      </form>
    </section>
  );
}
