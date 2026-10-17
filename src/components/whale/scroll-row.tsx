"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";

/**
 * A horizontally scrolling row (.filter-options / .poster-row). Owns the
 * `is-scrollable` class and keyboard focusability that drag-scroll.js used to
 * set on the DOM directly, so React's markup and the DOM never disagree.
 */
export const ScrollRow = forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & { "data-drag-scroll"?: boolean }
>(function ScrollRow({ className, onScroll, children, ...rest }, forwarded) {
  const ref = useRef<HTMLDivElement>(null);
  useImperativeHandle(forwarded, () => ref.current!);
  const [scrollable, setScrollable] = useState(false);

  const measure = useCallback(() => {
    const el = ref.current;
    if (el) setScrollable(el.scrollWidth > el.clientWidth + 1);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, [measure]);

  return (
    <div
      ref={ref}
      tabIndex={0}
      className={`${className ?? ""}${scrollable ? " is-scrollable" : ""}`}
      onScroll={onScroll}
      {...rest}
    >
      {children}
    </div>
  );
});
