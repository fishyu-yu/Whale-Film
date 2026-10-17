"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

export type SpotlightItem = {
  slug: string;
  name: string;
  originalName: string | null;
  year: number | null;
  genres: string[];
  runtimeMin: number | null;
  overview: string | null;
  backdropUrl: string | null;
  logoUrl: string | null;
};

const FALLBACK_BACKDROP = "/media/hero-interstellar.jpg";

// Port of renderHero()/scheduleHero() from frontend/prototype/app.js.
export function Spotlight({ items }: { items: SpotlightItem[] }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const current = items[index] ?? items[0];

  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    // Reduced-motion users start paused, as in the original.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReduced(mq.matches);
  }, []);

  useEffect(() => {
    if (paused || reduced || items.length < 2) return;
    const timer = setInterval(() => {
      if (document.hidden || document.querySelector("dialog[open]")) return;
      setIndex((i) => (i + 1) % items.length);
    }, 8000);
    return () => clearInterval(timer);
  }, [paused, reduced, items.length]);

  if (!current) return null;
  const isPaused = paused || reduced;
  const meta = [
    current.year,
    ...current.genres.slice(0, 2),
    current.runtimeMin ? `${current.runtimeMin} 分钟` : null,
  ].filter(Boolean);

  return (
    <section className="spotlight" aria-label="精选电影" id="spotlight">
      <div id="backdrop" className="loaded">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          id="backdrop-img"
          src={current.backdropUrl || FALLBACK_BACKDROP}
          alt=""
          fetchPriority="high"
          onError={(e) => {
            if (!e.currentTarget.src.endsWith(FALLBACK_BACKDROP)) e.currentTarget.src = FALLBACK_BACKDROP;
          }}
        />
      </div>
      <div className="hero-shade" />
      <div id="content" className="visible">
        {current.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            id="hero-logo"
            src={current.logoUrl}
            alt={current.originalName || current.name}
            width={800}
            height={310}
          />
        ) : (
          <p className="hero-english">{(current.originalName || current.name).toUpperCase()}</p>
        )}
        <h1 id="title" className="sr-only">
          {current.name}
        </h1>
        <div id="meta">
          {meta.map((m) => (
            <span key={String(m)} className="meta-pill">
              {m}
            </span>
          ))}
        </div>
        {current.overview && <p id="plot">{current.overview}</p>}
        <div id="buttons">
          <Link className="btn btn-play" id="hero-detail" href={`/title/${current.slug}`} prefetch={false}>
            <span className="material-icons-round" aria-hidden="true">
              info_outline
            </span>
            查看详情
          </Link>
          {items.length > 1 && (
            <button
              className="round-btn"
              id="hero-next"
              aria-label="下一部精选电影"
              onClick={() => setIndex((index + 1) % items.length)}
            >
              →
            </button>
          )}
        </div>
      </div>
      {items.length > 1 && (
        <div className="hero-controls">
          <div id="carousel-dots" aria-label="切换精选电影">
            {items.map((item, i) => (
              <button
                key={item.slug}
                className={`hero-dot${i === index ? " active" : ""}`}
                aria-label={`精选电影：${item.name}`}
                aria-pressed={i === index}
                onClick={() => setIndex(i)}
              />
            ))}
          </div>
          <span id="slide-number" className="sr-only">
            {index + 1} / {items.length}
          </span>
          <button
            id="hero-pause"
            className="carousel-pause"
            aria-label={isPaused ? "播放精选轮播" : "暂停精选轮播"}
            aria-pressed={isPaused}
            onClick={() => {
              setReduced(false);
              setPaused(!isPaused);
            }}
          >
            <span className="material-icons-round" aria-hidden="true">
              {isPaused ? "play_arrow" : "pause"}
            </span>
          </button>
        </div>
      )}
    </section>
  );
}
