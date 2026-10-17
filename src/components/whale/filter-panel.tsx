"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useToast } from "./toast";
import { FILTERS_EVENT } from "./filter-events";

// The library filter panel. Open by default; the header's filter button
// toggles it and a click outside closes it, as in the original frontend.
export function FilterPanel({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const toggle = () => setOpen((v) => !v);
    window.addEventListener(FILTERS_EVENT, toggle);
    return () => window.removeEventListener(FILTERS_EVENT, toggle);
  }, []);

  useEffect(() => {
    document.getElementById("filter-toggle")?.setAttribute("aria-expanded", String(open));
    document.getElementById("filter-toggle")?.classList.toggle("open", open);
    if (!open) return;
    const outside = (e: MouseEvent) => {
      const path = e.composedPath();
      if (panel.current && path.includes(panel.current)) return;
      const target = e.target as Element;
      if (target.closest?.("#filter-toggle, #search-form")) return;
      setOpen(false);
    };
    document.addEventListener("click", outside);
    return () => document.removeEventListener("click", outside);
  }, [open]);

  return (
    <div className="filter-panel" id="filters" ref={panel} hidden={!open}>
      {children}
    </div>
  );
}

/** "自定" year input: applies any four-digit year between 1889 and 2100. */
export function CustomYear({ value }: { value?: number }) {
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const [text, setText] = useState(value ? String(value) : "");
  // Follow the URL when a year preset or "重置筛选" changes the filter.
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    setText(value ? String(value) : "");
  }

  const apply = (year: string) => {
    const next = new URLSearchParams(params.toString());
    if (year) next.set("year", year);
    else next.delete("year");
    const qs = next.toString();
    router.replace(`/library${qs ? `?${qs}` : ""}`, { scroll: false });
  };

  return (
    <label className="custom-year-label">
      自定{" "}
      <input
        type="number"
        id="custom-year"
        min={1889}
        max={2100}
        step={1}
        placeholder="年份"
        aria-label="自填年份"
        value={text}
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          if (!v) apply("");
          else if (/^\d{4}$/.test(v) && Number(v) >= 1889 && Number(v) <= 2100) apply(v);
        }}
        onBlur={(e) => {
          const v = e.target.value;
          if (v && !(/^\d{4}$/.test(v) && Number(v) >= 1889 && Number(v) <= 2100)) {
            setText(value ? String(value) : "");
            toast("请输入 1889 至 2100 之间的四位年份");
          }
        }}
      />
    </label>
  );
}
