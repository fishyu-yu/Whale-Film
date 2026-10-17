"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FILTERS_EVENT } from "./filter-events";

const SearchIcon = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    aria-hidden="true"
  >
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="m16 16 5 5" />
  </svg>
);

// Live search as in the original frontend: typing filters the library.
// Outside the library, focusing the search box opens it (like the original
// switch to the "categories" view).
export function SearchBox() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const onLibrary = pathname === "/library";
  const urlQ = onLibrary ? (params.get("q") ?? "") : "";
  const [value, setValue] = useState(urlQ);
  const [prevUrlQ, setPrevUrlQ] = useState(urlQ);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const input = useRef<HTMLInputElement>(null);

  // Keep the box in sync when the URL changes elsewhere (reset, back button).
  if (urlQ !== prevUrlQ) {
    setPrevUrlQ(urlQ);
    setValue(urlQ);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (document.activeElement?.tagName ?? "").toUpperCase();
      if (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(tag) && !document.querySelector("dialog[open]")) {
        e.preventDefault();
        input.current?.focus();
      }
      if (e.key === "Escape" && document.activeElement === input.current) input.current?.blur();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const navigate = (q: string) => {
    const next = new URLSearchParams(onLibrary ? params.toString() : "");
    if (q.trim()) next.set("q", q.trim().slice(0, 100));
    else next.delete("q");
    const qs = next.toString();
    const url = `/library${qs ? `?${qs}` : ""}`;
    if (onLibrary) router.replace(url, { scroll: false });
    else router.push(url);
  };

  return (
    <form
      className="search-box"
      role="search"
      id="search-form"
      onSubmit={(e) => {
        e.preventDefault();
        clearTimeout(timer.current);
        navigate(value);
        input.current?.blur();
      }}
    >
      <SearchIcon />
      <input
        ref={input}
        id="search"
        aria-label="搜索电影、英文名或导演"
        placeholder="搜索电影、英文名、导演"
        autoComplete="off"
        maxLength={100}
        value={value}
        onFocus={() => {
          if (!onLibrary) router.push("/library");
        }}
        onChange={(e) => {
          const q = e.target.value;
          setValue(q);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => navigate(q), 250);
        }}
      />
      <button
        type="button"
        id="clear-search"
        aria-label="清空搜索"
        hidden={!value}
        onClick={() => {
          setValue("");
          navigate("");
          input.current?.focus();
        }}
      >
        ×
      </button>
      <button
        type="button"
        id="filter-toggle"
        className="filter-toggle"
        aria-label="展开或收起筛选"
        onClick={() => {
          if (!onLibrary) router.push("/library");
          else window.dispatchEvent(new Event(FILTERS_EVENT));
        }}
      >
        <span className="material-icons-round" aria-hidden="true">
          expand_more
        </span>
      </button>
    </form>
  );
}

/** Static-shell placeholder; no ids, so it never duplicates the live search box. */
export function SearchBoxFallback() {
  return (
    <form className="search-box" role="search" action="/library">
      <SearchIcon />
      <input name="q" aria-label="搜索电影、英文名或导演" placeholder="搜索电影、英文名、导演" maxLength={100} />
    </form>
  );
}
