"use client";

import { useState, type ImgHTMLAttributes } from "react";

/** <img> that swaps to `fallback` once if the artwork fails to load (expired or removed remote images). */
export function FallbackImg({
  src,
  fallback,
  alt,
  ...props
}: ImgHTMLAttributes<HTMLImageElement> & { src: string; fallback: string; alt: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const current = failed === src ? fallback : src;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img {...props} alt={alt} src={current} onError={() => current !== fallback && setFailed(src)} />
  );
}
