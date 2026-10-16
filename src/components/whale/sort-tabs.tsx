"use client";

import { useRouter } from "next/navigation";

// .sort-tabs from the original frontend (its CSS styles <button>s).
export function SortTabs({ tabs }: { tabs: { label: string; href: string; active: boolean }[] }) {
  const router = useRouter();
  return (
    <div className="sort-tabs" id="sort-tabs" role="group" aria-label="排序方式">
      {tabs.map((t) => (
        <button
          key={t.label}
          type="button"
          className={t.active ? "active" : undefined}
          aria-pressed={t.active}
          onClick={() => router.replace(t.href, { scroll: false })}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
