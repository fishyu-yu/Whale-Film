"use client";

import { useRef, useTransition } from "react";
import { clearHistory, removeTitleHistory } from "@/app/actions/viewer";
import { useToast } from "./toast";

export function RemoveRecordButton({ titleId, name }: { titleId: string; name: string }) {
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <button
      type="button"
      className="text-button remove-record"
      aria-label={`移除${name}的观影记录`}
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await removeTitleHistory(titleId);
          if (res.ok) toast("已移除观影记录");
        })
      }
    >
      移除记录 ×
    </button>
  );
}

export function ClearHistoryButton() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <>
      <button type="button" className="text-button" id="clear-history" onClick={() => dialog.current?.showModal()}>
        清空记录
      </button>
      <dialog id="confirm-dialog" ref={dialog} aria-labelledby="confirm-title">
        <h2 id="confirm-title">清空观影历史？</h2>
        <p>将移除你账户中的所有观影记录和播放进度。</p>
        <div className="confirm-actions">
          <button className="btn btn-info" onClick={() => dialog.current?.close()}>
            保留记录
          </button>
          <button
            className="btn btn-play"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const res = await clearHistory();
                dialog.current?.close();
                if (res.ok) toast("观影历史已清空");
              })
            }
          >
            确认清空
          </button>
        </div>
      </dialog>
    </>
  );
}
