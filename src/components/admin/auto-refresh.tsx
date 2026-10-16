"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Re-renders the current route every few seconds while `active` (e.g. a sync job is running). */
export function AutoRefresh({ active, intervalMs = 3000 }: { active: boolean; intervalMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(id);
  }, [active, intervalMs, router]);
  return null;
}
