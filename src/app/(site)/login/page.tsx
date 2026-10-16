import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthForm } from "@/components/whale/auth-form";

export const metadata: Metadata = { title: "登录" };

export default function Page() {
  return (
    <>
      <Suspense>
        <AuthForm mode="login" />
      </Suspense>
    </>
  );
}
