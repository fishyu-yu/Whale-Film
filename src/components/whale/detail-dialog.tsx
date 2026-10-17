"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";

/**
 * The original #detail-dialog. In "modal" mode (intercepted route) it opens
 * over the current page and closing goes back; in "page" mode (direct load of
 * /title/[slug]) it is rendered as a standalone card and closing goes home.
 */
export function DetailDialog({ mode, children }: { mode: "modal" | "page"; children: React.ReactNode }) {
  const pathname = usePathname();
  // A parallel-route slot keeps its last page on unrelated soft navigations
  // (e.g. detail -> /watch); only show the modal on detail URLs.
  if (mode === "modal" && !pathname?.startsWith("/title/")) return null;
  return <DialogInner mode={mode}>{children}</DialogInner>;
}

function DialogInner({ mode, children }: { mode: "modal" | "page"; children: React.ReactNode }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const close = () => (mode === "modal" ? router.back() : router.push("/"));

  useEffect(() => {
    if (mode !== "modal") return;
    const d = dialog.current;
    const previous = document.activeElement as HTMLElement | null;
    if (d && !d.open) d.showModal();
    d?.scrollTo({ top: 0 });
    document.body.style.overflow = "hidden";
    return () => {
      // Cache Components keeps the previous route alive in a hidden
      // <Activity>; a modal <dialog> would stay in the top layer unless closed.
      if (d?.open) d.close();
      document.body.style.overflow = "";
      previous?.focus?.({ preventScroll: true });
    };
  }, [mode]);

  const closeButton = (
    <button className="dialog-close round-btn" id="close-detail" aria-label="关闭作品详情" onClick={close}>
      ×
    </button>
  );

  if (mode === "page") {
    return (
      <div className="detail-page">
        <div id="detail-dialog" className="detail-standalone" role="region" aria-labelledby="detail-title">
          {closeButton}
          {children}
        </div>
      </div>
    );
  }

  return (
    <dialog
      id="detail-dialog"
      ref={dialog}
      aria-labelledby="detail-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        // Click on the backdrop (outside the dialog box) closes it.
        if (e.target !== dialog.current) return;
        const r = dialog.current.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
      }}
    >
      {closeButton}
      {children}
    </dialog>
  );
}
