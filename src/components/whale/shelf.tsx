"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollRow } from "./scroll-row";

// A home-page shelf: heading, scroll arrows and a horizontally scrolling
// .poster-row (drag-scroll enabled), as in the original frontend.
export function Shelf({
  id,
  title,
  href,
  viewAll = false,
  children,
}: {
  id: string;
  title: string;
  href: string;
  /** History style heading: the whole heading links to the full list. */
  viewAll?: boolean;
  children: React.ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });

  const update = useCallback(() => {
    const r = row.current;
    if (!r) return;
    setEdges({ start: r.scrollLeft <= 1, end: r.scrollLeft >= r.scrollWidth - r.clientWidth - 2 });
  }, []);

  useEffect(() => {
    const r = row.current;
    if (!r) return;
    const observer = new ResizeObserver(update);
    observer.observe(r);
    // Measure once the row has laid out.
    const frame = requestAnimationFrame(update);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [update]);

  const scroll = (direction: number) => {
    const r = row.current;
    if (!r) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    r.scrollBy({ left: direction * r.clientWidth * 0.8, behavior: reduce ? "instant" : "smooth" });
  };

  const headingId = `${id}-title`;
  return (
    <section className="shelf-section" aria-labelledby={headingId}>
      {viewAll ? (
        <Link className="shelf-heading shelf-heading-link" href={href} aria-label={`进入${title}`}>
          <h2 id={headingId}>{title}</h2>
          <span className="shelf-view-all">
            查看全部 <span aria-hidden="true">›</span>
          </span>
        </Link>
      ) : (
        <div className="shelf-heading">
          <Link className="shelf-title-link" href={href} aria-label={`查看全部${title}`}>
            <h2 id={headingId}>{title}</h2>
          </Link>
          <div className="shelf-arrows">
            <button
              className="round-btn"
              disabled={edges.start}
              onClick={() => scroll(-1)}
              aria-label={`向左移动${title}列表`}
            >
              ‹
            </button>
            <button
              className="round-btn"
              disabled={edges.end}
              onClick={() => scroll(1)}
              aria-label={`向右移动${title}列表`}
            >
              ›
            </button>
          </div>
        </div>
      )}
      <ScrollRow
        className="poster-row"
        id={id}
        ref={row}
        onScroll={update}
        data-drag-scroll
        role="group"
        aria-label={`${title}海报列表`}
      >
        {children}
      </ScrollRow>
    </section>
  );
}
