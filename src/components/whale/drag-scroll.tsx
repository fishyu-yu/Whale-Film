"use client";

import { useEffect } from "react";

// Port of frontend/prototype/drag-scroll.js: native touch scrolling, mouse
// drag only after a horizontal gesture, arrow-key scrolling, and no
// accidental click after a drag. Rows are discovered as routes render.
const ROW_SELECTOR = ".filter-options, [data-drag-scroll]";

export function DragScroll() {
  useEffect(() => {
    let gesture: {
      row: HTMLElement;
      pointerId: number;
      x: number;
      y: number;
      scrollLeft: number;
      dragging: boolean;
    } | null = null;
    let suppressClickOn: HTMLElement | null = null;

    const updateOverflow = (row: Element) =>
      row.classList.toggle("is-scrollable", row.scrollWidth > row.clientWidth + 1);
    const resizeObserver = new ResizeObserver((entries) => entries.forEach((e) => updateOverflow(e.target)));
    const known = new WeakSet<Element>();
    const register = () => {
      document.querySelectorAll<HTMLElement>(ROW_SELECTOR).forEach((row) => {
        if (known.has(row)) {
          updateOverflow(row);
          return;
        }
        known.add(row);
        row.tabIndex = 0;
        resizeObserver.observe(row);
        updateOverflow(row);
      });
    };
    const domObserver = new MutationObserver(register);
    domObserver.observe(document.body, { childList: true, subtree: true });
    register();

    const finish = () => {
      if (!gesture) return;
      const current = gesture;
      gesture = null;
      current.row.classList.remove("is-dragging");
      if (current.dragging) suppressClickOn = current.row;
      if (current.row.hasPointerCapture(current.pointerId)) current.row.releasePointerCapture(current.pointerId);
    };
    const onPointerDown = (event: PointerEvent) => {
      suppressClickOn = null;
      if (event.pointerType !== "mouse" || event.button !== 0 || !event.isPrimary) return;
      const target = event.target as Element;
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const row = target.closest<HTMLElement>(ROW_SELECTOR);
      if (!row || row.scrollWidth <= row.clientWidth + 1) return;
      gesture = {
        row,
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        scrollLeft: row.scrollLeft,
        dragging: false,
      };
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      if (!(event.buttons & 1)) return finish();
      const dx = event.clientX - gesture.x;
      const dy = event.clientY - gesture.y;
      if (!gesture.dragging) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
        if (Math.abs(dy) > Math.abs(dx)) return finish();
        gesture.dragging = true;
        gesture.row.classList.add("is-dragging");
        gesture.row.setPointerCapture(event.pointerId);
      }
      event.preventDefault();
      gesture.row.scrollLeft = gesture.scrollLeft - dx;
    };
    const onPointerEnd = (event: PointerEvent) => {
      if (gesture && event.pointerId === gesture.pointerId) finish();
    };
    const onDragStart = (event: DragEvent) => {
      if ((event.target as Element).closest?.(ROW_SELECTOR)) event.preventDefault();
    };
    const onClick = (event: MouseEvent) => {
      // A drag release must not open the card under the mouse.
      if (!suppressClickOn || event.detail === 0 || !suppressClickOn.contains(event.target as Node)) return;
      suppressClickOn = null;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const row = event.target as HTMLElement;
      if (!row.matches?.(ROW_SELECTOR) || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      if (row.scrollWidth <= row.clientWidth + 1) return;
      event.preventDefault();
      row.scrollLeft += event.key === "ArrowRight" ? 120 : -120;
    };

    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove, { passive: false });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const)
      window.addEventListener(type, onPointerEnd);
    window.addEventListener("blur", finish);
    document.addEventListener("dragstart", onDragStart);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      domObserver.disconnect();
      resizeObserver.disconnect();
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const)
        window.removeEventListener(type, onPointerEnd);
      window.removeEventListener("blur", finish);
      document.removeEventListener("dragstart", onDragStart);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);
  return null;
}
