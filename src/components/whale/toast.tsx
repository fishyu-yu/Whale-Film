"use client";

import { createContext, useCallback, useContext, useRef, useState } from "react";

// The 映集 toast (`.toast` / `.toast.visible` in app.css), shared across the site.
const ToastContext = createContext<(message: string) => void>(() => {});

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [message, setMessage] = useState("");
  const [visible, setVisible] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const toast = useCallback((text: string) => {
    setMessage(text);
    setVisible(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setVisible(false), 3000);
  }, []);

  return (
    <ToastContext value={toast}>
      {children}
      <div className={`toast${visible ? " visible" : ""}`} role="status" aria-live="polite">
        {message}
      </div>
    </ToastContext>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
