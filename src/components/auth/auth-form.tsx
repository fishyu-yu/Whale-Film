"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
    router.push(next);
    router.refresh();
  }

  const other = mode === "login" ? "/register" : "/login";
  const otherHref = next !== "/" ? `${other}?next=${encodeURIComponent(next)}` : other;
  return (
    <Card className="w-full max-w-sm">
      <CardHeader>
        <CardTitle className="text-xl">{mode === "login" ? "登录 CineFlow" : "创建账户"}</CardTitle>
        <CardDescription>
          {mode === "login" ? "登录后即可观看、收藏和续播。" : "免费注册，无需绑定任何网盘。"}
        </CardDescription>
      </CardHeader>
      <form onSubmit={onSubmit}>
        <CardContent className="space-y-4">
          {mode === "register" && (
            <div className="space-y-2">
              <Label htmlFor="name">昵称</Label>
              <Input id="name" name="name" required maxLength={50} autoComplete="nickname" />
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="email">邮箱</Label>
            <Input id="email" name="email" type="email" required autoComplete="email" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">密码</Label>
            <Input
              id="password"
              name="password"
              type="password"
              required
              minLength={8}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </CardContent>
        <CardFooter className="mt-6 flex flex-col gap-3">
          <Button type="submit" className="w-full" disabled={pending}>
            {pending ? "请稍候…" : mode === "login" ? "登录" : "注册"}
          </Button>
          <p className="text-sm text-muted-foreground">
            {mode === "login" ? "还没有账户？" : "已有账户？"}
            <Link href={otherHref} className="ml-1 text-foreground underline-offset-4 hover:underline">
              {mode === "login" ? "注册" : "登录"}
            </Link>
          </p>
        </CardFooter>
      </form>
    </Card>
  );
}
