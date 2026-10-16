import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";

// Data Access Layer for the current viewer. Every authorisation decision goes
// through these helpers; never trust client-side role checks.

export async function getSession() {
  return auth.api.getSession({ headers: await headers() });
}

export async function getUser() {
  return (await getSession())?.user ?? null;
}

export async function requireUser(next?: string) {
  const user = await getUser();
  if (!user) redirect(next ? `/login?next=${encodeURIComponent(next)}` : "/login");
  return user;
}

export function isAdmin(user: { role?: string | null } | null | undefined) {
  return !!user?.role?.split(",").includes("admin");
}

export async function requireAdmin() {
  const user = await requireUser("/admin");
  if (!isAdmin(user)) redirect("/");
  return user;
}
